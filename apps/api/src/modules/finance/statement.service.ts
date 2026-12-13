import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { commissionGuaranteeDays } from '../../common/commission';
import { centsToDecimal, csvHeaderLine, csvRowLine } from '../../common/csv/csv';
import { ListQueryDto } from '../../common/pagination';

/**
 * Extrato financeiro unificado (produtor e afiliado), escopado ao
 * usuário logado: admin vê apenas o próprio extrato (como produtor /
 * afiliado), nunca o de terceiros.
 *
 * Desenho das linhas (valor com sinal, em centavos; sem dupla contagem):
 * - Produtor: SALE = líquido da venda (total - taxa da plataforma -
 *   comissão de afiliado). A comissão e a taxa NÃO viram outras
 *   linhas para o produtor (já estão abatidas; os valores vão nos
 *   campos grossAmount/commissionAmount/platformFeeAmount). Status PENDING = ainda em garantia,
 *   AVAILABLE = garantia vencida (saldo liberado).
 * - Afiliado: COMMISSION = comissão da venda (+), com o status real
 *   (PENDING/AVAILABLE/PAID). "Liberada/paga" é o status da linha,
 *   não uma segunda linha de crédito.
 * - Reembolso/chargeback: a venda/comissão original permanece no
 *   histórico e entra uma linha de reversão (REFUND/CHARGEBACK para o
 *   produtor, no valor líquido proporcional ao reembolsado;
 *   COMMISSION_REVERSED para o afiliado quando a comissão foi
 *   cancelada). Comissão já PAID não é cancelada pelo reembolso, logo
 *   não há reversão para o afiliado nesse caso (reflete o saldo real).
 * - Saques: uma linha por PayoutRequest, pelo status atual. Só
 *   PAYOUT_PAID movimenta o saldo (-valor, na data do pagamento);
 *   solicitado/aprovado/recusado/cancelado entram com valor 0 e o
 *   valor pedido em requestedAmount (não há histórico de transições
 *   no schema, então não inventamos eventos passados).
 *
 * Período: ?from=&to= ISO (data ou datetime). Sem parâmetros, últimos
 * 90 dias. Só `from`: até agora. Só `to`: 90 dias antes de `to`.
 * Data sem hora em `to` é inclusiva (fim do dia, UTC).
 */

export type StatementLine = {
  id: string;
  date: Date;
  type: string;
  description: string;
  /** Valor com sinal em centavos (crédito +, débito -, informativo 0). */
  amount: number;
  status: string;
  referenceType: 'order' | 'payout' | 'commission' | 'refund';
  referenceId: string;
  orderId?: string;
  productName?: string;
  grossAmount?: number;
  commissionAmount?: number;
  platformFeeAmount?: number;
  requestedAmount?: number;
  availableAt?: Date | null;
};

export type StatementPeriod = { from: Date; to: Date };

const DAY_MS = 86400000;
const DEFAULT_DAYS = 90;

export function parseStatementPeriod(fromRaw?: string, toRaw?: string, now = new Date()): StatementPeriod {
  const parse = (raw: string | undefined, label: string, endOfDay: boolean): Date | undefined => {
    if (raw === undefined || raw === '') return undefined;
    const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const date = new Date(dateOnly && endOfDay ? `${raw}T23:59:59.999Z` : raw);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`Parâmetro ${label} inválido: use uma data ISO (ex.: 2026-12-01).`);
    }
    return date;
  };
  const to = parse(toRaw, 'to', true) ?? now;
  const from = parse(fromRaw, 'from', false) ?? new Date(to.getTime() - DEFAULT_DAYS * DAY_MS);
  if (from > to) {
    throw new BadRequestException('Período inválido: from deve ser anterior ou igual a to.');
  }
  return { from, to };
}

function payoutLine(payout: any): StatementLine {
  const labels: Record<string, string> = {
    REQUESTED: 'Saque solicitado',
    APPROVED: 'Saque aprovado (aguardando pagamento)',
    PAID: 'Saque pago',
    REJECTED: 'Saque recusado',
    CANCELED: 'Saque cancelado',
  };
  const date =
    payout.status === 'PAID'
      ? (payout.paidAt ?? payout.updatedAt)
      : payout.status === 'REJECTED' || payout.status === 'APPROVED'
        ? (payout.reviewedAt ?? payout.updatedAt)
        : payout.createdAt;
  return {
    id: `payout:${payout.id}`,
    date,
    type: `PAYOUT_${payout.status}`,
    description:
      (labels[payout.status] ?? `Saque ${payout.status}`) +
      (payout.status === 'REJECTED' && payout.rejectionReason ? `: ${payout.rejectionReason}` : ''),
    amount: payout.status === 'PAID' ? -payout.amount : 0,
    status: payout.status,
    referenceType: 'payout',
    referenceId: payout.id,
    requestedAmount: payout.amount,
  };
}

@Injectable()
export class StatementService {
  constructor(private readonly prisma: PrismaService) {}

  private summarize(lines: StatementLine[]) {
    const byType: Record<string, { count: number; amount: number }> = {};
    let credits = 0;
    let debits = 0;
    for (const line of lines) {
      byType[line.type] ??= { count: 0, amount: 0 };
      byType[line.type].count += 1;
      byType[line.type].amount += line.amount;
      if (line.amount > 0) credits += line.amount;
      if (line.amount < 0) debits += line.amount;
    }
    return { byType, credits, debits, netMovement: credits + debits, lines: lines.length };
  }

  private page(lines: StatementLine[], period: StatementPeriod, query: ListQueryDto) {
    const total = lines.length;
    const start = (query.page - 1) * query.limit;
    return {
      data: lines.slice(start, start + query.limit),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        pages: Math.max(1, Math.ceil(total / query.limit)),
      },
      period: { from: period.from, to: period.to },
      summary: this.summarize(lines),
    };
  }

  private inPeriod(date: Date, period: StatementPeriod) {
    return date >= period.from && date <= period.to;
  }

  private sortDesc(lines: StatementLine[]) {
    return lines.sort((a, b) => b.date.getTime() - a.date.getTime() || b.id.localeCompare(a.id));
  }

  async producerLines(userId: string, roles: UserRole[], period: StatementPeriod): Promise<StatementLine[]> {
    if (!roles.includes(UserRole.PRODUCER) && !roles.includes(UserRole.ADMIN)) {
      throw new ForbiddenException('Apenas produtores podem ver este extrato.');
    }
    const guaranteeCutoff = new Date(Date.now() - commissionGuaranteeDays() * DAY_MS);
    // Vendas que um dia foram pagas (PAID) ou estornadas (REFUNDED):
    // a linha de venda fica no histórico e o estorno entra como reversão.
    const sales = await this.prisma.sale.findMany({
      where: {
        producerId: userId,
        order: { status: { in: ['PAID', 'REFUNDED'] } },
        OR: [
          { createdAt: { gte: period.from, lte: period.to } },
          { order: { status: 'REFUNDED', updatedAt: { gte: period.from, lte: period.to } } },
        ],
      },
      include: {
        product: { select: { name: true } },
        commission: { select: { amount: true, status: true } },
        order: {
          select: {
            id: true, status: true, total: true, updatedAt: true,
            payment: {
              select: {
                id: true, status: true, updatedAt: true,
                refunds: {
                  where: { status: { in: ['SUCCEEDED', 'REFUNDED'] } },
                  select: { id: true, amount: true, reason: true, createdAt: true },
                  orderBy: { createdAt: 'asc' },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const lines: StatementLine[] = [];
    for (const sale of sales) {
      const commissionAmount = sale.commission?.amount ?? 0;
      const platformFeeAmount = sale.platformFee ?? 0;
      // Espelha producer-payouts.totals(): venda nova usa o
      // producerNet gravado (líquido após taxa e comissão);
      // comissão cancelada devolve a parte do afiliado ao produtor
      // em venda vigente. Venda antiga (taxa 0) recalcula.
      const hasSplit = platformFeeAmount > 0 || (sale.producerNet ?? 0) > 0;
      const net = hasSplit
        ? Math.max(
            0,
            sale.producerNet +
              (sale.order.status !== 'REFUNDED' && sale.commission?.status === 'CANCELED'
                ? commissionAmount
                : 0),
          )
        : sale.order.status === 'REFUNDED'
          ? Math.max(0, sale.amount - commissionAmount)
          : Math.max(0, sale.amount - (sale.commission && sale.commission.status !== 'CANCELED' ? commissionAmount : 0));

      if (this.inPeriod(sale.createdAt, period)) {
        lines.push({
          id: `sale:${sale.id}`,
          date: sale.createdAt,
          type: 'SALE',
          description:
            `Venda de ${sale.product.name}` +
            (platformFeeAmount > 0 || commissionAmount > 0
              ? ' (líquido, já abatidas a taxa da plataforma e a comissão do afiliado)'
              : ''),
          amount: net,
          status: sale.order.status === 'REFUNDED' ? 'REFUNDED' : sale.createdAt <= guaranteeCutoff ? 'AVAILABLE' : 'PENDING',
          referenceType: 'order',
          referenceId: sale.orderId,
          orderId: sale.orderId,
          productName: sale.product.name,
          grossAmount: sale.amount,
          commissionAmount,
          platformFeeAmount,
        });
      }

      if (sale.order.status === 'REFUNDED') {
        const refunds = sale.order.payment?.refunds ?? [];
        if (refunds.length > 0) {
          for (const refund of refunds) {
            if (!this.inPeriod(refund.createdAt, period)) continue;
            // Parte do produtor, proporcional ao valor reembolsado.
            const share = sale.order.total > 0 ? Math.round((refund.amount * net) / sale.order.total) : net;
            lines.push({
              id: `refund:${refund.id}`,
              date: refund.createdAt,
              type: 'REFUND',
              description: `Reembolso de ${sale.product.name}` + (refund.reason ? `: ${refund.reason}` : ''),
              amount: -share,
              status: 'REFUNDED',
              referenceType: 'refund',
              referenceId: refund.id,
              orderId: sale.orderId,
              productName: sale.product.name,
              grossAmount: refund.amount,
            });
          }
        } else {
          // Estorno via webhook (reembolso/chargeback) sem linha Refund:
          // sintetiza a reversão a partir do pedido/pagamento.
          const date = sale.order.payment?.updatedAt ?? sale.order.updatedAt;
          if (this.inPeriod(date, period)) {
            const chargeback = sale.order.payment?.status === 'CHARGEBACK';
            lines.push({
              id: `refund-order:${sale.orderId}`,
              date,
              type: chargeback ? 'CHARGEBACK' : 'REFUND',
              description: `${chargeback ? 'Chargeback' : 'Reembolso'} de ${sale.product.name}`,
              amount: -net,
              status: chargeback ? 'CHARGEBACK' : 'REFUNDED',
              referenceType: 'order',
              referenceId: sale.orderId,
              orderId: sale.orderId,
              productName: sale.product.name,
              grossAmount: sale.order.total,
            });
          }
        }
      }
    }

    const payouts = await this.prisma.payoutRequest.findMany({
      where: { producerId: userId, kind: 'PRODUCER' },
      orderBy: { createdAt: 'desc' },
    });
    for (const payout of payouts) {
      const line = payoutLine(payout);
      if (this.inPeriod(line.date, period)) lines.push(line);
    }
    return this.sortDesc(lines);
  }

  async affiliateLines(userId: string, roles: UserRole[], period: StatementPeriod): Promise<StatementLine[]> {
    if (!roles.includes(UserRole.AFFILIATE) && !roles.includes(UserRole.ADMIN)) {
      throw new ForbiddenException('Apenas afiliados podem ver este extrato.');
    }
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });
    // Admin sem conta de afiliado vê o próprio extrato vazio (sem
    // vazar comissões de terceiros).
    if (!affiliate) return [];

    const commissions = await this.prisma.commission.findMany({
      where: {
        affiliateId: affiliate.id,
        OR: [
          { createdAt: { gte: period.from, lte: period.to } },
          { status: 'CANCELED', updatedAt: { gte: period.from, lte: period.to } },
        ],
      },
      include: {
        sale: { include: { product: { select: { name: true } } } },
        order: { select: { id: true, status: true, total: true, payment: { select: { status: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const lines: StatementLine[] = [];
    for (const commission of commissions) {
      if (this.inPeriod(commission.createdAt, period)) {
        lines.push({
          id: `commission:${commission.id}`,
          date: commission.createdAt,
          type: 'COMMISSION',
          description: `Comissão de ${commission.sale.product.name}`,
          amount: commission.amount,
          status: commission.status,
          referenceType: 'commission',
          referenceId: commission.id,
          orderId: commission.orderId,
          productName: commission.sale.product.name,
          grossAmount: commission.order.total,
          availableAt: commission.availableAt,
        });
      }
      if (commission.status === 'CANCELED' && this.inPeriod(commission.updatedAt, period)) {
        const chargeback = commission.order.payment?.status === 'CHARGEBACK';
        lines.push({
          id: `commission-reversed:${commission.id}`,
          date: commission.updatedAt,
          type: 'COMMISSION_REVERSED',
          description: `Comissão cancelada (${chargeback ? 'chargeback' : 'reembolso'}) de ${commission.sale.product.name}`,
          amount: -commission.amount,
          status: 'CANCELED',
          referenceType: 'commission',
          referenceId: commission.id,
          orderId: commission.orderId,
          productName: commission.sale.product.name,
        });
      }
    }

    const payouts = await this.prisma.payoutRequest.findMany({
      where: { affiliateId: affiliate.id, kind: 'AFFILIATE' },
      orderBy: { createdAt: 'desc' },
    });
    for (const payout of payouts) {
      const line = payoutLine(payout);
      if (this.inPeriod(line.date, period)) lines.push(line);
    }
    return this.sortDesc(lines);
  }

  async producerStatement(userId: string, roles: UserRole[], period: StatementPeriod, query: ListQueryDto) {
    return this.page(await this.producerLines(userId, roles, period), period, query);
  }

  async affiliateStatement(userId: string, roles: UserRole[], period: StatementPeriod, query: ListQueryDto) {
    return this.page(await this.affiliateLines(userId, roles, period), period, query);
  }

  /** CSV do extrato no padrão de streaming existente (chunks). As
   *  linhas vêm de fontes heterogêneas já mescladas/ordenadas no
   *  período; a escrita é em blocos, sem montar o arquivo inteiro. */
  async *statementCsv(lines: StatementLine[]): AsyncGenerator<string> {
    yield csvHeaderLine([
      'data', 'tipo', 'descricao', 'valor_brl', 'status',
      'referencia_tipo', 'referencia_id', 'pedido_id', 'produto',
      'valor_bruto_brl', 'comissao_afiliado_brl', 'taxa_plataforma_brl', 'valor_solicitado_brl',
    ]);
    const CHUNK = 1000;
    for (let i = 0; i < lines.length; i += CHUNK) {
      yield lines
        .slice(i, i + CHUNK)
        .map((line) =>
          csvRowLine([
            line.date, line.type, line.description, centsToDecimal(line.amount), line.status,
            line.referenceType, line.referenceId, line.orderId ?? '', line.productName ?? '',
            line.grossAmount !== undefined ? centsToDecimal(line.grossAmount) : '',
            line.commissionAmount !== undefined ? centsToDecimal(line.commissionAmount) : '',
            line.platformFeeAmount !== undefined ? centsToDecimal(line.platformFeeAmount) : '',
            line.requestedAmount !== undefined ? centsToDecimal(line.requestedAmount) : '',
          ]),
        )
        .join('');
    }
  }
}
