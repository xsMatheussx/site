import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { commissionGuaranteeDays } from '../../common/commission';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { missingPayoutData, missingPayoutDataMessage } from '../../common/payout-data';

/**
 * Saldo e saque do produtor, no mesmo padrão honesto do afiliado:
 * a venda paga gera saldo líquido (total - taxa da plataforma -
 * comissão de afiliado; ver common/platform-fee.ts), que fica em
 * garantia pelo mesmo prazo
 * da comissão e depois vira sacável. O pagamento é manual: o admin
 * aprova, paga fora da plataforma e só então marca PAID.
 */
@Injectable()
export class ProducerPayoutsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  private assertProducer(roles: UserRole[]) {
    if (!roles.includes(UserRole.PRODUCER) && !roles.includes(UserRole.ADMIN)) {
      throw new ForbiddenException('Apenas produtores podem operar esta área.');
    }
  }

  /**
   * Totais do produtor a partir das vendas de pedidos PAID.
   * `released` = líquido cuja garantia já venceu;
   * `available` = released - já pago - reservado em saque aberto.
   */
  async totals(producerId: string, client: any = this.prisma) {
    const guaranteeDays = commissionGuaranteeDays();
    const cutoff = new Date(Date.now() - guaranteeDays * 86400000);
    const sales = await client.sale.findMany({
      where: { producerId, order: { status: 'PAID' } },
      select: {
        amount: true,
        platformFee: true,
        producerNet: true,
        createdAt: true,
        commission: { select: { amount: true, status: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    let pending = 0;
    let released = 0;
    let nextReleaseAt: Date | null = null;
    for (const sale of sales) {
      const commission = sale.commission && sale.commission.status !== 'CANCELED' ? sale.commission.amount : 0;
      // Venda nova já grava producerNet (líquido após taxa e
      // comissão); venda antiga (taxa 0) recalcula como antes.
      // Comissão cancelada depois devolve a parte do afiliado.
      const net =
        sale.platformFee > 0 || sale.producerNet > 0
          ? Math.max(0, sale.producerNet + (sale.commission?.status === 'CANCELED' ? sale.commission.amount : 0))
          : Math.max(0, sale.amount - commission);
      if (sale.createdAt <= cutoff) {
        released += net;
      } else {
        pending += net;
        const releaseAt = new Date(sale.createdAt.getTime() + guaranteeDays * 86400000);
        if (!nextReleaseAt || releaseAt < nextReleaseAt) nextReleaseAt = releaseAt;
      }
    }
    const [paidAgg, reservedAgg] = await Promise.all([
      client.payoutRequest.aggregate({
        where: { producerId, kind: 'PRODUCER', status: 'PAID' },
        _sum: { amount: true },
      }),
      client.payoutRequest.aggregate({
        where: { producerId, kind: 'PRODUCER', status: { in: ['REQUESTED', 'APPROVED'] } },
        _sum: { amount: true },
      }),
    ]);
    const paid = paidAgg._sum.amount ?? 0;
    const reserved = reservedAgg._sum.amount ?? 0;
    return {
      pending,
      released,
      reserved,
      paid,
      available: Math.max(0, released - paid - reserved),
      guaranteeDays,
      nextReleaseAt,
    };
  }

  async balance(userId: string, roles: UserRole[]) {
    this.assertProducer(roles);
    const [totals, profile] = await Promise.all([
      this.totals(userId),
      this.prisma.profile.findUnique({ where: { userId } }),
    ]);
    const missing = missingPayoutData(profile);
    return { ...totals, payoutDataComplete: missing.length === 0, payoutDataMissing: missing };
  }

  /**
   * Solicita saque total ou parcial (amount em centavos; omitido = tudo
   * que está disponível). Nada é marcado como pago aqui.
   */
  async requestPayout(userId: string, roles: UserRole[], pixKey?: string, amount?: number) {
    this.assertProducer(roles);
    if (amount !== undefined && (!Number.isInteger(amount) || amount <= 0)) {
      throw new BadRequestException('Valor de saque inválido.');
    }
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
        where: { producerId: userId, kind: 'PRODUCER', status: { in: ['REQUESTED', 'APPROVED'] } },
      });
      if (open) throw new ConflictException('Você já tem uma solicitação de saque em andamento.');
      const totals = await this.totals(userId, tx);
      const value = amount ?? totals.available;
      if (value <= 0) throw new BadRequestException('Nenhum saldo disponível para saque no momento.');
      if (value > totals.available) {
        throw new BadRequestException('Valor maior que o saldo disponível para saque.');
      }
      const payout = await tx.payoutRequest.create({
        data: { kind: 'PRODUCER', producerId: userId, amount: value, pixKey: effectivePixKey },
      });
      await tx.auditLog.create({
        data: { userId, action: 'payout.requested', entity: 'PayoutRequest', entityId: payout.id, metadata: { amount: value, kind: 'PRODUCER' } },
      });
      // Alerta interno para a fila de saques do admin, na mesma transação.
      const requester = await tx.user.findUnique({
        where: { id: userId },
        select: { name: true, email: true },
      });
      const who = requester ? `${requester.name} (${requester.email})` : 'Um produtor';
      await this.notifications.notifyAdmins(tx, {
        type: 'payout.requested',
        title: 'Saque de produtor solicitado',
        message: `${who} solicitou saque de produtor de ${brl(value)} e aguarda análise.`,
        link: '/admin/payouts',
        metadata: { payoutRequestId: payout.id, amount: value, kind: 'PRODUCER', requesterId: userId },
      });
      const { adminNote: _n, reviewedById: _r, ...safePayout } = payout as any;
      return safePayout;
    });
  }

  async myPayouts(userId: string, roles: UserRole[], query: ListQueryDto) {
    this.assertProducer(roles);
    return paginate(this.prisma.payoutRequest as never, {
      where: { producerId: userId, kind: 'PRODUCER' },
      select: {
        id: true, kind: true, amount: true, currency: true, pixKey: true,
        status: true, rejectionReason: true, reviewedAt: true, paidAt: true, createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }, query);
  }
}
