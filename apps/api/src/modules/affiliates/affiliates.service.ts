import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, emptyPage, paginate } from '../../common/pagination';
import { commissionGuaranteeDays } from '../../common/commission';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { missingPayoutData, missingPayoutDataMessage } from '../../common/payout-data';
import { OrganizationsService } from '../organizations/organizations.service';
import { BillingService } from '../billing/billing.service';
import { JobsService } from '../jobs/jobs.service';

export const RELEASE_COMMISSIONS_JOB = 'affiliates.release-due-commissions';

@Injectable()
export class AffiliatesService implements OnModuleInit {
  private readonly logger = new Logger(AffiliatesService.name);

  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
    private notifications: NotificationsService,
    private organizations: OrganizationsService,
    private billing: BillingService,
    @Optional() private jobs?: JobsService,
  ) {}

  /**
   * Job de liberação de comissões na fila Redis: roda na subida e
   * depois em intervalo (COMMISSION_RELEASE_INTERVAL_MS, padrão 1h;
   * 0 desliga a repetição, mantendo só a rodada da subida). O bucket
   * dedupado garante uma rodada por intervalo entre instâncias.
   * A liberação também acontece sob demanda ao consultar
   * saldo/comissões, então o job é só para manter o estado fresco
   * sem tráfego.
   */
  onModuleInit() {
    if (!this.jobs) {
      this.logger.error(
        'JobsService indisponível (JobsModule fora do AppModule?); liberação periódica de comissões desligada.',
      );
      return;
    }
    this.jobs.registerHandler(RELEASE_COMMISSIONS_JOB, async () => {
      await this.releaseDueCommissions();
    });
    const interval = Number(process.env.COMMISSION_RELEASE_INTERVAL_MS ?? 3600000);
    if (Number.isFinite(interval) && interval > 0) {
      this.jobs.scheduleRepeatable(RELEASE_COMMISSIONS_JOB, interval, {
        runImmediately: true,
      });
    } else {
      void this.jobs.enqueue(RELEASE_COMMISSIONS_JOB);
    }
  }

  /**
   * PENDING -> AVAILABLE para comissões cuja garantia venceu e cujo
   * pedido continua pago. Idempotente: só transiciona quem está PENDING,
   * então rodar duas vezes (ou em paralelo) não duplica nada.
   */
  async releaseDueCommissions(now: Date = new Date()): Promise<{ released: number; guaranteeDays: number }> {
    const guaranteeDays = commissionGuaranteeDays();
    const legacyCutoff = new Date(now.getTime() - guaranteeDays * 86400000);
    const due = await this.prisma.commission.findMany({
      where: {
        status: 'PENDING',
        order: { status: 'PAID' },
        OR: [
          { availableAt: { lte: now } },
          // Comissões antigas, criadas antes de availableAt existir.
          { availableAt: null, createdAt: { lte: legacyCutoff } },
        ],
      },
      select: { id: true, amount: true, affiliate: { select: { userId: true } } },
      orderBy: { createdAt: 'asc' },
      take: 1000,
    });
    let released = 0;
    for (const commission of due) {
      // Transição guardada por status: quem conseguir virar PENDING ->
      // AVAILABLE é quem notifica, então rodadas em paralelo não duplicam.
      const claimed = await this.prisma.$transaction(async (tx) => {
        const result = await tx.commission.updateMany({
          where: { id: commission.id, status: 'PENDING' },
          data: { status: 'AVAILABLE' },
        });
        if (result.count !== 1) return false;
        await this.notifications.notify(tx, {
          userId: commission.affiliate.userId,
          type: 'commission.available',
          title: 'Comissão liberada',
          message: `Uma comissão de ${brl(commission.amount)} foi liberada e já pode ser sacada.`,
          link: '/affiliate/commissions',
          metadata: { commissionId: commission.id, amount: commission.amount },
        });
        return true;
      });
      if (claimed) released += 1;
    }
    if (released > 0) {
      this.logger.log(`${released} comissão(ões) liberada(s) após a garantia de ${guaranteeDays} dia(s).`);
    }
    return { released, guaranteeDays };
  }

  private async affiliateFor(userId: string) {
    return this.prisma.affiliate.findUnique({ where: { userId } });
  }

  /** Saldo do afiliado por estado (valores em centavos). */
  async balance(userId: string, roles: UserRole[]) {
    this.assertAffiliate(roles);
    await this.releaseDueCommissions();
    const affiliate = await this.affiliateFor(userId);
    const profile = await this.prisma.profile.findUnique({ where: { userId } });
    const missing = missingPayoutData(profile);
    const payoutData = { payoutDataComplete: missing.length === 0, payoutDataMissing: missing };
    const zero = { pending: 0, available: 0, reserved: 0, paid: 0, guaranteeDays: commissionGuaranteeDays(), nextReleaseAt: null as Date | null, ...payoutData };
    if (!affiliate) return zero;
    const [pending, availableRows, paid, next] = await Promise.all([
      this.prisma.commission.aggregate({ where: { affiliateId: affiliate.id, status: 'PENDING' }, _sum: { amount: true } }),
      // AVAILABLE pode estar parcialmente reservada (saque parcial):
      // disponível = amount - reservedAmount; reservado = reservedAmount
      // (reserva legada sem reservedAmount conta o valor integral).
      this.prisma.commission.findMany({
        where: { affiliateId: affiliate.id, status: 'AVAILABLE' },
        select: { amount: true, payoutRequestId: true, reservedAmount: true },
      }),
      // Pago vem dos saques PAID (saque parcial baixa a comissão, então
      // somar comissões PAID perderia a parte paga parcialmente).
      this.prisma.payoutRequest.aggregate({
        where: { affiliateId: affiliate.id, kind: 'AFFILIATE', status: 'PAID' },
        _sum: { amount: true },
      }),
      this.prisma.commission.findFirst({
        where: { affiliateId: affiliate.id, status: 'PENDING' },
        orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }],
        select: { availableAt: true, createdAt: true },
      }),
    ]);
    let available = 0;
    let reserved = 0;
    for (const row of availableRows) {
      const held = row.payoutRequestId ? (row.reservedAmount ?? row.amount) : 0;
      reserved += held;
      available += Math.max(0, row.amount - held);
    }
    return {
      pending: pending._sum.amount ?? 0,
      available,
      reserved,
      paid: paid._sum.amount ?? 0,
      guaranteeDays: commissionGuaranteeDays(),
      nextReleaseAt: next
        ? (next.availableAt ?? new Date(next.createdAt.getTime() + commissionGuaranteeDays() * 86400000))
        : null,
      ...payoutData,
    };
  }

  /**
   * Solicita saque de todo o saldo AVAILABLE não reservado. As comissões
   * ficam reservadas (payoutRequestId) até o admin aprovar/recusar/pagar;
   * nada é marcado como pago aqui.
   */
  async requestPayout(userId: string, roles: UserRole[], pixKey?: string, amount?: number) {
    this.assertAffiliate(roles);
    if (amount !== undefined && (!Number.isInteger(amount) || amount <= 0)) {
      throw new BadRequestException('Valor de saque inválido.');
    }
    await this.releaseDueCommissions();
    const affiliate = await this.affiliateFor(userId);
    if (!affiliate) throw new BadRequestException('Ative seu perfil de afiliado.');
    // Sem dados de recebimento completos (CPF/CNPJ, endereço,
    // chave Pix) o saque é bloqueado dizendo o que falta.
    const profile = await this.prisma.profile.findUnique({ where: { userId } });
    const missing = missingPayoutData(profile, pixKey);
    if (missing.length > 0) {
      throw new BadRequestException(missingPayoutDataMessage(missing));
    }
    const effectivePixKey = pixKey?.trim() || profile?.pixKey || null;
    return this.prisma.$transaction(async (tx) => {
      const open = await tx.payoutRequest.findFirst({
        where: { affiliateId: affiliate.id, kind: 'AFFILIATE', status: { in: ['REQUESTED', 'APPROVED'] } },
      });
      if (open) {
        throw new ConflictException('Você já tem uma solicitação de saque em andamento.');
      }
      const commissions = await tx.commission.findMany({
        where: { affiliateId: affiliate.id, status: 'AVAILABLE', payoutRequestId: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, amount: true },
      });
      const totalAvailable = commissions.reduce((sum, c) => sum + c.amount, 0);
      const value = amount ?? totalAvailable;
      if (value <= 0) {
        throw new BadRequestException('Nenhum saldo disponível para saque no momento.');
      }
      if (value > totalAvailable) {
        throw new BadRequestException('Valor maior que o saldo disponível para saque.');
      }
      const payout = await tx.payoutRequest.create({
        data: { kind: 'AFFILIATE', affiliateId: affiliate.id, amount: value, pixKey: effectivePixKey },
      });
      // Reserva as comissões mais antigas até cobrir o valor; a última
      // pode ficar parcialmente reservada (reservedAmount), e o restante
      // continua disponível para um próximo saque.
      let remaining = value;
      for (const commission of commissions) {
        if (remaining <= 0) break;
        const held = Math.min(commission.amount, remaining);
        const reserved = await tx.commission.updateMany({
          where: { id: commission.id, status: 'AVAILABLE', payoutRequestId: null },
          data: { payoutRequestId: payout.id, reservedAmount: held },
        });
        if (reserved.count !== 1) {
          throw new ConflictException('Saldo alterado durante a solicitação. Tente novamente.');
        }
        remaining -= held;
      }
      await tx.auditLog.create({
        data: { userId, action: 'payout.requested', entity: 'PayoutRequest', entityId: payout.id, metadata: { amount: value, kind: 'AFFILIATE' } },
      });
      // Alerta interno para a fila de saques do admin, na mesma transação.
      const requester = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });
      const who = requester ? `${requester.name} (${requester.email})` : 'Um afiliado';
      await this.notifications.notifyAdmins(tx, {
        type: 'payout.requested',
        title: 'Saque de afiliado solicitado',
        message: `${who} solicitou saque de afiliado de ${brl(value)} e aguarda análise.`,
        link: '/admin/payouts',
        metadata: { payoutRequestId: payout.id, amount: value, kind: 'AFFILIATE', requesterId: userId },
      });
      const { adminNote: _n, reviewedById: _r, ...safePayout } = payout as any;
      return safePayout;
    });
  }

  async myPayouts(userId: string, roles: UserRole[], query: ListQueryDto) {
    this.assertAffiliate(roles);
    const affiliate = await this.affiliateFor(userId);
    if (!affiliate) return emptyPage(query);
    return paginate(this.prisma.payoutRequest as never, {
      where: { affiliateId: affiliate.id, kind: 'AFFILIATE' },
      select: {
        id: true, kind: true, amount: true, currency: true, pixKey: true,
        status: true, rejectionReason: true, reviewedAt: true, paidAt: true, createdAt: true,
        _count: { select: { commissions: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  private assertAffiliate(roles: UserRole[]) {
    if (
      !roles.includes(UserRole.AFFILIATE) &&
      !roles.includes(UserRole.ADMIN)
    ) {
      throw new ForbiddenException(
        'Apenas afiliados podem operar esta área.',
      );
    }
  }

  async enable(userId: string, roles: UserRole[]) {
    if (!roles.includes(UserRole.AFFILIATE)) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          roles: {
            push: UserRole.AFFILIATE,
          },
        },
      });
    }

    return this.prisma.affiliate.upsert({
      where: { userId },
      update: { status: 'ACTIVE' },
      create: {
        userId,
        status: 'ACTIVE',
      },
    });
  }

  async opportunities(query: ListQueryDto) {
    const term = query.q?.trim();
    return paginate(this.prisma.affiliateProgram as never, {
      where: {
        enabled: true,
        product: {
          status: 'PUBLISHED',
          ...(term
            ? {
                OR: [
                  { name: { contains: term, mode: 'insensitive' as const } },
                  { slug: { contains: term, mode: 'insensitive' as const } },
                  { category: { contains: term, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
      },
      // DTO público: nunca devolver o programa/produto cru (rules,
      // producerId, status internos etc. ficam fora da resposta).
      select: {
        id: true,
        commissionType: true,
        commissionValue: true,
        approvalMode: true,
        product: {
          select: {
            id: true,
            name: true,
            slug: true,
            category: true,
            coverUrl: true,
            offers: {
              where: { status: 'ACTIVE' },
              orderBy: { price: 'asc' },
              take: 1,
              select: { id: true, name: true, price: true },
            },
          },
        },
      },
      orderBy: { id: 'desc' },
    }, query);
  }

  async createProgram(
    productId: string,
    userId: string,
    roles: UserRole[],
    commissionType: string,
    commissionValue: number,
    approvalMode = 'AUTO',
    rules?: string,
  ) {
    if (
      !roles.includes(UserRole.PRODUCER) &&
      !roles.includes(UserRole.ADMIN)
    ) {
      throw new ForbiddenException('Apenas produtores.');
    }

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException('Produto não encontrado.');
    }

    await this.organizations.assertProductAccess(product, userId, roles, true);

    if (
      !['PERCENTAGE', 'FIXED'].includes(commissionType) ||
      commissionValue <= 0
    ) {
      throw new BadRequestException('Comissão inválida.');
    }

    return this.prisma.affiliateProgram.upsert({
      where: { productId },
      update: {
        enabled: true,
        commissionType,
        commissionValue,
        approvalMode,
        rules,
      },
      create: {
        productId,
        enabled: true,
        commissionType,
        commissionValue,
        approvalMode,
        rules,
      },
    });
  }

  async apply(
    programId: string,
    userId: string,
    roles: UserRole[],
  ) {
    this.assertAffiliate(roles);
    if (!(await this.settings.isEnabled('affiliateApplicationsOpen'))) {
      throw new ForbiddenException('As candidaturas de afiliados estão fechadas no momento.');
    }

    const affiliate = await this.prisma.affiliate.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        status: 'ACTIVE',
      },
    });
    if (affiliate.status !== 'ACTIVE') {
      throw new ForbiddenException('Perfil de afiliado inativo.');
    }

    const p = await this.prisma.affiliateProgram.findUnique({
      where: { id: programId },
      include: { product: { select: { status: true, producerId: true, organizationId: true } } },
    });

    if (!p || !p.enabled || !p.active || p.product.status !== 'PUBLISHED') {
      throw new NotFoundException('Programa não encontrado.');
    }
    if (p.product.producerId === userId) {
      throw new ForbiddenException('Você não pode se afiliar ao próprio produto.');
    }
    // Aprovação automática consome vaga de afiliado do plano da loja.
    if (p.approvalMode === 'AUTO') {
      const already = await this.prisma.affiliateApplication.findUnique({
        where: { affiliateId_affiliateProgramId: { affiliateId: affiliate.id, affiliateProgramId: programId } },
        select: { status: true },
      });
      if (already?.status !== 'APPROVED') {
        await this.billing.assertCanAddAffiliate(p.product.organizationId);
      }
    }

    const applicationData = {
      affiliateId: affiliate.id,
      affiliateProgramId: programId,
    };

    if (p.approvalMode === 'AUTO') {
      return this.prisma.affiliateApplication.upsert({
        where: {
          affiliateId_affiliateProgramId: {
            affiliateId: affiliate.id,
            affiliateProgramId: programId,
          },
        },
        update: {
          status: 'APPROVED',
        },
        create: {
          ...applicationData,
          status: 'APPROVED',
        },
      });
    }

    return this.prisma.affiliateApplication.upsert({
      where: {
        affiliateId_affiliateProgramId: {
          affiliateId: affiliate.id,
          affiliateProgramId: programId,
        },
      },
      update: {
        status: 'PENDING',
      },
      create: {
        ...applicationData,
        status: 'PENDING',
      },
    });
  }

  async createLink(
    programId: string,
    userId: string,
    roles: UserRole[],
  ) {
    this.assertAffiliate(roles);

    const affiliate = await this.prisma.affiliate.findUnique({
      where: { userId },
    });

    if (!affiliate || affiliate.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Ative seu perfil de afiliado.',
      );
    }

    const app = await this.prisma.affiliateApplication.findUnique({
      where: {
        affiliateId_affiliateProgramId: {
          affiliateId: affiliate.id,
          affiliateProgramId: programId,
        },
      },
    });

    if (!app || app.status !== 'APPROVED') {
      throw new ForbiddenException(
        'Afiliado não aprovado neste produto.',
      );
    }

    const p = await this.prisma.affiliateProgram.findUnique({
      where: { id: programId },
      include: { product: { select: { status: true, producerId: true } } },
    });

    if (!p || !p.enabled || !p.active || p.product.status !== 'PUBLISHED') {
      throw new NotFoundException('Programa não encontrado.');
    }
    if (p.product.producerId === userId) {
      throw new ForbiddenException('Você não pode se afiliar ao próprio produto.');
    }

    return this.prisma.affiliateLink.create({
      data: {
        affiliateId: affiliate.id,
        programId: p.id,
        productId: p.productId,
        code: randomBytes(6).toString('hex'),
      },
    });
  }

  async myLinks(
    userId: string,
    roles: UserRole[],
    query: ListQueryDto,
  ) {
    this.assertAffiliate(roles);

    const a = await this.prisma.affiliate.findUnique({
      where: { userId },
    });

    return a
      ? paginate(this.prisma.affiliateLink as never, {
          where: {
            affiliateId: a.id,
            ...(query.q?.trim()
              ? {
                  OR: [
                    { code: { contains: query.q!.trim(), mode: 'insensitive' as const } },
                    { product: { name: { contains: query.q!.trim(), mode: 'insensitive' as const } } },
                    { product: { slug: { contains: query.q!.trim(), mode: 'insensitive' as const } } },
                  ],
                }
              : {}),
          },
          include: { product: { select: { id: true, name: true, slug: true } } },
          orderBy: { id: 'desc' },
        }, query)
      : emptyPage(query);
  }
  async mySales(userId: string, roles: UserRole[], query: ListQueryDto) {
    this.assertAffiliate(roles);
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });
    if (!affiliate) return emptyPage(query);
    const term = query.q?.trim();
    return paginate(this.prisma.sale as never, {
      where: {
        affiliateId: affiliate.id,
        ...(term
          ? {
              OR: [
                { product: { name: { contains: term, mode: 'insensitive' as const } } },
                { product: { slug: { contains: term, mode: 'insensitive' as const } } },
                { order: { couponCode: { contains: term, mode: 'insensitive' as const } } },
              ],
            }
          : {}),
      },
      include: {
        product: { select: { id: true, name: true, slug: true } },
        order: { select: { id: true, status: true, total: true, discount: true, couponCode: true } },
        affiliateLink: { select: { id: true, code: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async myCommissions(userId: string, roles: UserRole[], query: ListQueryDto) {
    this.assertAffiliate(roles);
    await this.releaseDueCommissions();
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });
    if (!affiliate) return emptyPage(query);
    const term = query.q?.trim();
    return paginate(this.prisma.commission as never, {
      where: {
        affiliateId: affiliate.id,
        ...(term
          ? {
              OR: [
                { status: { in: (['PENDING', 'AVAILABLE', 'PAID', 'CANCELED'] as const).filter((s) => s.includes(term.toUpperCase())) } },
                { sale: { product: { name: { contains: term, mode: 'insensitive' as const } } } },
                { sale: { product: { slug: { contains: term, mode: 'insensitive' as const } } } },
                { order: { couponCode: { contains: term, mode: 'insensitive' as const } } },
              ],
            }
          : {}),
      },
      include: {
        sale: { select: { id: true, product: { select: { id: true, name: true, slug: true } } } },
        order: { select: { id: true, status: true, total: true, discount: true, couponCode: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }


  /**
   * Captura pública de clique (?ref=código na página do produto).
   * Antifraude: mesmo visitante (hash com sal de IP+User-Agent, sem
   * guardar IP cru) clicando no mesmo link dentro da janela
   * (AFFILIATE_CLICK_DEDUPE_MINUTES, padrão 30) conta uma vez só.
   */
  async registerClick(code: string, visitor?: { ip?: string; userAgent?: string }) {
    const link = await this.prisma.affiliateLink.findUnique({ where: { code: code?.trim() || '' } });
    if (!link || link.status !== 'ACTIVE') return { ok: false };
    const salt = process.env.AFFILIATE_CLICK_HASH_SECRET ?? process.env.JWT_ACCESS_SECRET ?? 'tz-store-dev-click-salt';
    const visitorHash = createHash('sha256')
      .update(`${salt}|${visitor?.ip ?? ''}|${(visitor?.userAgent ?? '').slice(0, 300)}`)
      .digest('hex');
    const windowMinutes = Math.max(0, Number(process.env.AFFILIATE_CLICK_DEDUPE_MINUTES ?? 30));
    if (windowMinutes > 0) {
      const recent = await this.prisma.affiliateClick.findFirst({
        where: {
          linkId: link.id,
          visitorHash,
          createdAt: { gte: new Date(Date.now() - windowMinutes * 60000) },
        },
        select: { id: true },
      });
      if (recent) return { ok: true, deduped: true };
    }
    await this.prisma.affiliateClick.create({
      data: { affiliateId: link.affiliateId, linkId: link.id, productId: link.productId, visitorHash },
    });
    return { ok: true };
  }

  async myClicks(userId: string, roles: UserRole[], query: ListQueryDto) {
    this.assertAffiliate(roles);
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });
    if (!affiliate) return emptyPage(query);
    const term = query.q?.trim();
    return paginate(this.prisma.affiliateClick as never, {
      where: {
        affiliateId: affiliate.id,
        ...(term
          ? {
              OR: [
                { link: { code: { contains: term, mode: 'insensitive' as const } } },
              ],
            }
          : {}),
      },
      omit: { visitorHash: true },
      include: {
        link: { select: { id: true, code: true, product: { select: { id: true, name: true, slug: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }
}
