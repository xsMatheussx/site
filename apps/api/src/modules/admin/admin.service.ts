import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { SettingsService, ToggleKey } from '../settings/settings.service';
import { AffiliatesService } from '../affiliates/affiliates.service';
import { ProducerPayoutsService } from '../producer-payouts/producer-payouts.service';
import { maskDocument } from '../../common/document';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { ADMIN_METRICS_TIMEZONE, metricsPeriod } from './admin-metrics';

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private settings: SettingsService,
    private affiliates: AffiliatesService,
    private producerPayouts: ProducerPayoutsService,
    private notifications: NotificationsService,
    private mail: MailService,
  ) {}

  private ok(r: UserRole[]) {
    if (!r.includes(UserRole.ADMIN)) throw new ForbiddenException('Admin somente.');
  }

  /** Avisa o dono do saque (produtor ou afiliado) na mesma transação. */
  private async notifyPayoutOwner(tx: any, payout: any, type: string, title: string, message: string) {
    const ownerId = payout.producerId
      ?? (payout.affiliateId
        ? (await tx.affiliate.findUnique({ where: { id: payout.affiliateId }, select: { userId: true } }))?.userId
        : null);
    if (!ownerId) return null;
    await this.notifications.notify(tx, {
      userId: ownerId,
      type,
      title,
      message,
      link: payout.kind === 'PRODUCER' ? '/producer/payouts' : '/affiliate/payouts',
      metadata: { payoutRequestId: payout.id, amount: payout.amount, kind: payout.kind },
    });
    return ownerId as string;
  }

  async dashboard(r: UserRole[]) {
    this.ok(r);
    const [users, products, orders, sales, commissions] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.product.count(),
      this.prisma.order.count(),
      this.prisma.sale.count(),
      this.prisma.commission.aggregate({ _sum: { amount: true } }),
    ]);
    return { users, products, orders, sales, commissionTotal: commissions._sum.amount || 0 };
  }

  /**
   * Métricas reais do período (últimos `days` dias civis em
   * America/Sao_Paulo, incluindo hoje; ver admin-metrics.ts).
   * Só agregados — nenhum dado pessoal sai daqui.
   *
   * Definições:
   * - receita/vendas: Sale.amount (centavos) e contagem de Sale no período;
   * - pedidos pagos: Order com status PAID criado no período (Order não
   *   tem paidAt; a data de criação é a referência disponível);
   * - ticket médio: receita / vendas do período, em centavos
   *   (arredondado); null quando não houve venda;
   * - conversão de afiliado: vendas com affiliateId no período /
   *   cliques de afiliado no período (mesma janela, sem coorte de
   *   atribuição); null quando não houve clique, para não fingir 0%;
   * - produtos novos: Product criado no período, qualquer status;
   * - usuários novos: User criado no período e não excluído
   *   (deletedAt nulo).
   */
  async metrics(r: UserRole[], days: number) {
    this.ok(r);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new BadRequestException('O período deve ser um número inteiro de dias entre 1 e 365.');
    }
    const period = metricsPeriod(days);
    const inPeriod = { gte: period.start, lt: period.end };

    const [dailyRows, salesTotals, affiliateSales, affiliateClicks, paidOrders, newProducts, newUsers] =
      await Promise.all([
        // Série diária agregada no banco, já no dia civil brasileiro;
        // dias sem venda são preenchidos com zero abaixo. createdAt é
        // timestamp sem fuso com o instante em UTC: primeiro ancora em
        // UTC, depois converte para a hora de parede de São Paulo
        // (AT TIME ZONE direto interpretaria o valor como hora SP).
        this.prisma.$queryRaw<Array<{ date: string; sales: number; revenue: number }>>`
          SELECT to_char(date_trunc('day', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ADMIN_METRICS_TIMEZONE}), 'YYYY-MM-DD') AS date,
                 COUNT(*)::int AS sales,
                 COALESCE(SUM(amount), 0)::int AS revenue
          FROM "Sale"
          WHERE "createdAt" >= ${period.start} AND "createdAt" < ${period.end}
          GROUP BY 1
          ORDER BY 1`,
        this.prisma.sale.aggregate({
          where: { createdAt: inPeriod },
          _count: { _all: true },
          _sum: { amount: true, platformFee: true, producerNet: true },
        }),
        this.prisma.sale.count({ where: { createdAt: inPeriod, affiliateId: { not: null } } }),
        this.prisma.affiliateClick.count({ where: { createdAt: inPeriod } }),
        this.prisma.order.count({ where: { createdAt: inPeriod, status: 'PAID' } }),
        this.prisma.product.count({ where: { createdAt: inPeriod } }),
        this.prisma.user.count({ where: { createdAt: inPeriod, deletedAt: null } }),
      ]);

    const byDate = new Map(dailyRows.map((row) => [row.date, row]));
    const dailySales = period.dates.map((date) => ({
      date,
      sales: byDate.get(date)?.sales ?? 0,
      revenue: byDate.get(date)?.revenue ?? 0,
    }));

    const sales = salesTotals._count._all;
    const revenue = salesTotals._sum.amount ?? 0;
    return {
      timezone: ADMIN_METRICS_TIMEZONE,
      days,
      period: { from: period.from, to: period.to },
      dailySales,
      totals: {
        sales,
        revenue,
        // Receita da plataforma no período: taxa retida nas vendas.
        platformFees: salesTotals._sum.platformFee ?? 0,
        producerNet: salesTotals._sum.producerNet ?? 0,
        paidOrders,
        averageTicket: sales > 0 ? Math.round(revenue / sales) : null,
        newProducts,
        newUsers,
      },
      affiliate: {
        clicks: affiliateClicks,
        affiliateSales,
        conversionRate: affiliateClicks > 0 ? affiliateSales / affiliateClicks : null,
      },
    };
  }

  async products(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    const term = query.q?.trim();
    return paginate(this.prisma.product as never, {
      where: term
        ? {
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              { slug: { contains: term, mode: 'insensitive' } },
              { category: { contains: term, mode: 'insensitive' } },
              { producer: { email: { contains: term, mode: 'insensitive' } } },
            ],
          }
        : undefined,
      include: { producer: { select: { id: true, name: true, email: true, profile: { select: { name: true, avatarUrl: true } } } }, _count: { select: { orders: true } } },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async users(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    const term = query.q?.trim();
    return paginate(this.prisma.user as never, {
      where: term
        ? {
            OR: [
              { name: { contains: term, mode: 'insensitive' } },
              { email: { contains: term, mode: 'insensitive' } },
            ],
          }
        : undefined,
      select: { id: true, name: true, email: true, status: true, roles: true, createdAt: true, profile: { select: { name: true, bio: true, avatarUrl: true } } },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async orders(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    const term = query.q?.trim();
    return paginate(this.prisma.order as never, {
      where: term
        ? {
            OR: [
              { id: { contains: term, mode: 'insensitive' } },
              { couponCode: { contains: term, mode: 'insensitive' } },
              { customer: { email: { contains: term, mode: 'insensitive' } } },
              { customer: { name: { contains: term, mode: 'insensitive' } } },
              { product: { name: { contains: term, mode: 'insensitive' } } },
              { product: { slug: { contains: term, mode: 'insensitive' } } },
            ],
          }
        : undefined,
      include: {
        customer: { select: { id: true, name: true, email: true } },
        product: { select: { id: true, name: true, slug: true } },
        offer: { select: { id: true, name: true, price: true } },
        // Nunca expor rawResponse do gateway.
        payment: { select: { id: true, status: true, method: true, provider: true, amount: true, paidAt: true } },
        items: {
          select: {
            id: true, productId: true, producerId: true, organizationId: true,
            quantity: true, unitPrice: true, subtotal: true, discount: true,
            total: true, isBump: true, status: true, refundedAmount: true,
            product: { select: { id: true, name: true, slug: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        sales: { select: { id: true, orderItemId: true, producerId: true, affiliateId: true, amount: true, platformFee: true, producerNet: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async orderBumps(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    return paginate(this.prisma.orderBump as never, {
      include: {
        product: { select: { id: true, name: true, slug: true, producerId: true, organizationId: true } },
        bumpProduct: { select: { id: true, name: true, slug: true, status: true } },
      },
      orderBy: { updatedAt: 'desc' },
    }, query);
  }

  async payments(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    return paginate(this.prisma.payment as never, {
      select: {
        id: true, orderId: true, provider: true, status: true, method: true,
        amount: true, currency: true, paidAt: true, createdAt: true,
        order: {
          select: {
            id: true, status: true, total: true,
            customer: { select: { id: true, name: true, email: true } },
            product: { select: { id: true, name: true, slug: true } },
          },
        },
        refunds: { select: { id: true, amount: true, status: true, reason: true, createdAt: true } },
        disputes: { select: { id: true, status: true, reason: true, amount: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async refunds(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    return paginate(this.prisma.refund as never, {
      select: {
        id: true, paymentId: true, orderItemId: true, amount: true, status: true, reason: true, createdAt: true,
        payment: { select: { id: true, status: true, method: true, order: { select: { id: true, status: true, total: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async webhooks(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    // Resumo sem payload cru do gateway (documento/e-mail do cliente).
    return paginate(this.prisma.webhookEvent as never, {
      select: { id: true, provider: true, externalEventId: true, eventType: true, status: true, createdAt: true, processedAt: true },
      orderBy: { createdAt: 'desc' },
    }, query);
  }

  async logs(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    return paginate(this.prisma.auditLog as never, { orderBy: { createdAt: 'desc' } }, query);
  }

  /** Configurações: ambiente (somente leitura) + toggles persistidos. */
  async getSettings(r: UserRole[]) {
    this.ok(r);
    return { environment: this.settings.environment(), toggles: await this.settings.toggles() };
  }

  async updateSettings(adminUserId: string, r: UserRole[], patch: Partial<Record<ToggleKey, boolean>>) {
    this.ok(r);
    const toggles = await this.settings.updateToggles(adminUserId, patch);
    return { environment: this.settings.environment(), toggles };
  }

  /** Força a liberação de comissões vencidas (o job também roda sozinho). */
  async releaseCommissions(r: UserRole[], adminUserId?: string) {
    this.ok(r);
    const result = await this.affiliates.releaseDueCommissions();
    if (adminUserId) {
      await this.prisma.auditLog.create({
        data: {
          userId: adminUserId,
          action: 'admin.commissions_released',
          entity: 'Commission',
          metadata: { released: result.released, guaranteeDays: result.guaranteeDays },
        },
      });
    }
    return result;
  }

  async payouts(r: UserRole[], query: ListQueryDto) {
    this.ok(r);
    const term = query.q?.trim();
    const page = await paginate(this.prisma.payoutRequest as never, {
      where: term
        ? {
            OR: [
              { status: { in: (['REQUESTED', 'APPROVED', 'REJECTED', 'PAID', 'CANCELED'] as const).filter((st) => st.includes(term.toUpperCase())) } },
              { affiliate: { user: { email: { contains: term, mode: 'insensitive' } } } },
              { affiliate: { user: { name: { contains: term, mode: 'insensitive' } } } },
              { producer: { email: { contains: term, mode: 'insensitive' } } },
              { producer: { name: { contains: term, mode: 'insensitive' } } },
            ],
          }
        : undefined,
      include: {
        affiliate: {
          select: {
            id: true,
            user: {
              select: {
                id: true, name: true, email: true,
                profile: { select: { legalName: true, document: true } },
              },
            },
          },
        },
        producer: {
          select: {
            id: true, name: true, email: true,
            profile: { select: { legalName: true, document: true } },
          },
        },
        _count: { select: { commissions: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
    // Admin paga pela chave Pix; documento sai só mascarado e o
    // endereço/nascimento nem são selecionados.
    return {
      ...page,
      data: (page.data as any[]).map((payout) => {
        const owner = payout.producer ?? payout.affiliate?.user;
        const profile = owner?.profile;
        const strip = (user: any) =>
          user ? { id: user.id, name: user.name, email: user.email } : user;
        return {
          ...payout,
          producer: payout.producer ? strip(payout.producer) : payout.producer,
          affiliate: payout.affiliate
            ? { ...payout.affiliate, user: strip(payout.affiliate.user) }
            : payout.affiliate,
          payeeLegalName: profile?.legalName ?? owner?.name ?? null,
          payeeDocumentMasked: maskDocument(profile?.document),
        };
      }),
    };
  }

  /**
   * Transições do saque, sempre por ação do admin:
   * REQUESTED -> APPROVED -> PAID (pagamento manual fora da plataforma)
   * REQUESTED|APPROVED -> REJECTED (comissões voltam ao saldo)
   */
  async reviewPayout(adminUserId: string, r: UserRole[], id: string, action: 'approve' | 'reject' | 'mark-paid', note?: string) {
    this.ok(r);
    const payoutEmailRef: { current: { payoutId: string; ownerId: string; status: 'approved' | 'paid'; amount: number; kind: string } | null } = { current: null };
    const result = await this.prisma.$transaction(async (tx) => {
      const payout = await tx.payoutRequest.findUnique({ where: { id } });
      if (!payout) throw new NotFoundException('Solicitação de saque não encontrada.');

      if (action === 'approve') {
        if (payout.status !== 'REQUESTED') throw new ConflictException(`Saque em estado ${payout.status} não pode ser aprovado.`);
        await this.assertProducerCoverage(tx, payout);
        const updated = await tx.payoutRequest.update({
          where: { id },
          data: { status: 'APPROVED', reviewedById: adminUserId, reviewedAt: new Date(), adminNote: note?.trim() || payout.adminNote },
        });
        await tx.auditLog.create({ data: { userId: adminUserId, action: 'payout.approved', entity: 'PayoutRequest', entityId: id, metadata: { amount: payout.amount, kind: payout.kind } } });
        const ownerId = await this.notifyPayoutOwner(tx, payout, 'payout.approved', 'Saque aprovado', `Seu saque de ${brl(payout.amount)} foi aprovado e aguarda o pagamento.`);
        if (ownerId) payoutEmailRef.current = { payoutId: id, ownerId, status: 'approved', amount: payout.amount, kind: payout.kind };
        return updated;
      }

      if (action === 'reject') {
        if (payout.status !== 'REQUESTED' && payout.status !== 'APPROVED') {
          throw new ConflictException(`Saque em estado ${payout.status} não pode ser recusado.`);
        }
        await tx.commission.updateMany({
          where: { payoutRequestId: id, status: 'AVAILABLE' },
          data: { payoutRequestId: null, reservedAmount: null },
        });
        const updated = await tx.payoutRequest.update({
          where: { id },
          data: {
            status: 'REJECTED',
            reviewedById: adminUserId,
            reviewedAt: new Date(),
            rejectionReason: note?.trim() || null,
          },
        });
        await tx.auditLog.create({ data: { userId: adminUserId, action: 'payout.rejected', entity: 'PayoutRequest', entityId: id, metadata: { amount: payout.amount, reason: note?.trim() || null } } });
        await this.notifyPayoutOwner(tx, payout, 'payout.rejected', 'Saque recusado', `Seu saque de ${brl(payout.amount)} foi recusado${note?.trim() ? `: ${note.trim()}` : ''}. O saldo voltou para a sua conta.`);
        return updated;
      }

      // mark-paid: só depois de aprovado; quem confirma é o admin,
      // após pagar manualmente (Pix/transferência fora da plataforma).
      if (payout.status !== 'APPROVED') {
        throw new ConflictException('Só é possível marcar como pago um saque aprovado.');
      }
      await this.assertProducerCoverage(tx, payout);
      if (payout.kind === 'AFFILIATE') {
        const reserved = await tx.commission.findMany({
          where: { payoutRequestId: id, status: 'AVAILABLE' },
          select: { id: true, amount: true, reservedAmount: true },
        });
        if (reserved.length === 0) throw new BadRequestException('Saque sem comissões reservadas.');
        for (const commission of reserved) {
          const held = commission.reservedAmount ?? commission.amount;
          if (held >= commission.amount) {
            await tx.commission.update({ where: { id: commission.id }, data: { status: 'PAID', reservedAmount: null } });
          } else {
            // Saque parcial: baixa só o valor pago e o restante da
            // comissão volta a ficar disponível.
            await tx.commission.update({
              where: { id: commission.id },
              data: { amount: commission.amount - held, payoutRequestId: null, reservedAmount: null },
            });
          }
        }
      }
      const updated = await tx.payoutRequest.update({
        where: { id },
        data: { status: 'PAID', paidAt: new Date(), adminNote: note?.trim() || payout.adminNote },
      });
      await tx.financialEntry.create({
        data: { type: payout.kind === 'PRODUCER' ? 'ADJUSTMENT' : 'COMMISSION', amount: -payout.amount, description: `Payout de ${payout.kind === 'PRODUCER' ? 'produtor' : 'afiliado'} ${id} pago manualmente` },
      });
      await tx.auditLog.create({ data: { userId: adminUserId, action: 'payout.paid', entity: 'PayoutRequest', entityId: id, metadata: { amount: payout.amount } } });
      const ownerId = await this.notifyPayoutOwner(tx, payout, 'payout.paid', 'Saque pago', `Seu saque de ${brl(payout.amount)} foi pago.`);
      if (ownerId) payoutEmailRef.current = { payoutId: id, ownerId, status: 'paid', amount: payout.amount, kind: payout.kind };
      return updated;
    });
    const payoutEmail = payoutEmailRef.current;
    if (payoutEmail) {
      // E-mail fora da transação; SMTP ausente não quebra a revisão.
      const owner = await this.prisma.user.findUnique({
        where: { id: payoutEmail.ownerId },
        select: { email: true, deletedAt: true, status: true },
      });
      if (owner && !owner.deletedAt && owner.status === 'ACTIVE') {
        await this.mail.sendPayoutStatus(
          owner.email,
          payoutEmail.status,
          brl(payoutEmail.amount),
          payoutEmail.kind === 'PRODUCER' ? '/producer/payouts' : '/affiliate/payouts',
          `payout:${payoutEmail.payoutId}:${payoutEmail.status}`,
        );
      }
    }
    return result;
  }

  /**
   * Saque de produtor não reserva vendas individuais: antes de aprovar
   * ou pagar, confirma que o saldo liberado ainda cobre o valor
   * (reembolso/chargeback após a solicitação pode ter reduzido o saldo).
   */
  private async assertProducerCoverage(tx: any, payout: any) {
    if (payout.kind !== 'PRODUCER' || !payout.producerId) return;
    const totals = await this.producerPayouts.totals(payout.producerId, tx);
    // `available` já desconta este saque como reservado; soma de volta
    // para comparar com o valor solicitado.
    if (totals.available + payout.amount < payout.amount || totals.released - totals.paid < payout.amount) {
      throw new ConflictException('Saldo liberado do produtor não cobre mais este saque (possível reembolso). Recuse e peça nova solicitação.');
    }
  }

  /**
   * Suspensão pelo admin: bloqueia login, refresh e qualquer ação com
   * token já emitido (o guard exige status ACTIVE), preservando todos
   * os dados. Sessões de refresh são revogadas na hora.
   */
  async suspendUser(adminUserId: string, r: UserRole[], userId: string, reason?: string) {
    this.ok(r);
    if (userId === adminUserId) throw new BadRequestException('Você não pode suspender a própria conta.');
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw new NotFoundException('Usuário não encontrado.');
      if (user.status === 'DELETED') throw new ConflictException('Conta excluída não pode ser suspensa.');
      if (user.status === 'SUSPENDED') throw new ConflictException('Usuário já está suspenso.');
      if (user.roles.includes(UserRole.ADMIN)) throw new ForbiddenException('Administradores não podem ser suspensos por aqui.');
      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: reason?.trim() || null },
        select: { id: true, name: true, email: true, status: true, roles: true, suspendedAt: true, suspensionReason: true },
      });
      await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.auditLog.create({
        data: { userId: adminUserId, action: 'user.suspended', entity: 'User', entityId: userId, metadata: { reason: reason?.trim() || null } },
      });
      await this.notifications.notify(tx, {
        userId,
        type: 'account.suspended',
        title: 'Conta suspensa',
        message: `Sua conta foi suspensa pela administração${reason?.trim() ? `: ${reason.trim()}` : ''}.`,
        link: '/account',
      });
      return updated;
    });
  }

  async reactivateUser(adminUserId: string, r: UserRole[], userId: string) {
    this.ok(r);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw new NotFoundException('Usuário não encontrado.');
      if (user.status !== 'SUSPENDED') throw new ConflictException('Usuário não está suspenso.');
      const updated = await tx.user.update({
        where: { id: userId },
        data: { status: 'ACTIVE', suspendedAt: null, suspensionReason: null },
        select: { id: true, name: true, email: true, status: true, roles: true, suspendedAt: true, suspensionReason: true },
      });
      await tx.auditLog.create({
        data: { userId: adminUserId, action: 'user.reactivated', entity: 'User', entityId: userId },
      });
      await this.notifications.notify(tx, {
        userId,
        type: 'account.reactivated',
        title: 'Conta reativada',
        message: 'Sua conta foi reativada e já pode ser usada normalmente.',
        link: '/account',
      });
      return updated;
    });
  }
}
