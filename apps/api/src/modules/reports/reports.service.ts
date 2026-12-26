import { ForbiddenException, Injectable } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { centsToDecimal, csvHeaderLine, csvRowLine } from '../../common/csv/csv';
import { BillingService } from '../billing/billing.service';

/** Linhas por página nas exportações CSV (paginação por cursor + streaming,
 *  sem teto total: exporta quantas linhas existirem). */
export const CSV_PAGE_SIZE = 1000;

type PageFetcher<T extends { id: string }> = (cursorId?: string) => Promise<T[]>;

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  /** Gera o CSV em pedaços, buscando página a página por cursor. */
  private async *streamCsv<T extends { id: string }>(
    headers: string[],
    fetchPage: PageFetcher<T>,
    mapRow: (row: T) => unknown[],
  ): AsyncGenerator<string> {
    yield csvHeaderLine(headers);
    let cursorId: string | undefined;
    for (;;) {
      const page = await fetchPage(cursorId);
      if (page.length === 0) return;
      yield page.map((row) => csvRowLine(mapRow(row))).join('');
      if (page.length < CSV_PAGE_SIZE) return;
      cursorId = page[page.length - 1].id;
    }
  }

  private pageArgs(cursorId?: string) {
    return {
      orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
      take: CSV_PAGE_SIZE,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    };
  }

  /** Vendas do produtor e das organizações dele (admin exporta todas). */
  producerSalesCsv(userId: string, roles: UserRole[]): AsyncGenerator<string> {
    const isAdmin = roles.includes(UserRole.ADMIN);
    if (!isAdmin && !roles.includes(UserRole.PRODUCER)) throw new ForbiddenException('Apenas produtores.');
    // Escopo do tenant resolvido na primeira página: vendas próprias
    // + vendas das organizações das quais o usuário é membro.
    let organizationIds: string[] | null = null;
    const tenantWhere = async () => {
      if (isAdmin) return {};
      // Acesso a relatórios conforme o plano da organização.
      if (!organizationIds) await this.billing.assertReportsAccess(userId, roles);
      if (!organizationIds) {
        const rows = await this.prisma.membership.findMany({
          where: { userId },
          select: { organizationId: true },
        });
        organizationIds = rows.map((r) => r.organizationId);
      }
      return {
        OR: [{ producerId: userId }, { organizationId: { in: organizationIds } }],
      };
    };
    return this.streamCsv(
      ['venda_id', 'data', 'produto', 'slug', 'comprador', 'email_comprador', 'status_pedido', 'subtotal_brl', 'desconto_brl', 'cupom', 'total_brl', 'comissao_afiliado_brl', 'status_comissao'],
      async (cursorId) =>
        this.prisma.sale.findMany({
          where: await tenantWhere(),
          include: {
            product: { select: { name: true, slug: true } },
            order: {
              select: {
                status: true, subtotal: true, discount: true, total: true, couponCode: true,
                customer: { select: { name: true, email: true } },
              },
            },
            commission: { select: { amount: true, status: true } },
          },
          ...this.pageArgs(cursorId),
        }),
      (s) => [
        s.id, s.createdAt, s.product.name, s.product.slug,
        s.order.customer.name, s.order.customer.email, s.order.status,
        centsToDecimal(s.order.subtotal), centsToDecimal(s.order.discount), s.order.couponCode ?? '',
        centsToDecimal(s.order.total),
        s.commission ? centsToDecimal(s.commission.amount) : '',
        s.commission?.status ?? '',
      ],
    );
  }

  /** Comissões do afiliado (admin exporta todas). */
  affiliateCommissionsCsv(userId: string, roles: UserRole[]): AsyncGenerator<string> {
    const isAdmin = roles.includes(UserRole.ADMIN);
    if (!isAdmin && !roles.includes(UserRole.AFFILIATE)) throw new ForbiddenException('Apenas afiliados.');
    return this.streamCsv(
      ['comissao_id', 'data', 'produto', 'slug', 'status_pedido', 'total_pedido_brl', 'desconto_brl', 'cupom', 'comissao_brl', 'status_comissao'],
      (cursorId) =>
        this.prisma.commission.findMany({
          where: isAdmin ? {} : { affiliate: { userId } },
          include: {
            sale: { include: { product: { select: { name: true, slug: true } } } },
            order: { select: { total: true, discount: true, couponCode: true, status: true } },
          },
          ...this.pageArgs(cursorId),
        }),
      (c) => [
        c.id, c.createdAt, c.sale.product.name, c.sale.product.slug, c.order.status,
        centsToDecimal(c.order.total), centsToDecimal(c.order.discount), c.order.couponCode ?? '',
        centsToDecimal(c.amount), c.status,
      ],
    );
  }

  /** Pedidos (somente admin). */
  adminOrdersCsv(roles: UserRole[]): AsyncGenerator<string> {
    if (!roles.includes(UserRole.ADMIN)) throw new ForbiddenException('Admin somente.');
    return this.streamCsv(
      ['pedido_id', 'data', 'status', 'produto', 'slug', 'produtor_email', 'comprador', 'email_comprador', 'subtotal_brl', 'desconto_brl', 'cupom', 'total_brl', 'pagamento_status', 'pagamento_metodo', 'pagamento_provedor'],
      (cursorId) =>
        this.prisma.order.findMany({
          include: {
            customer: { select: { name: true, email: true } },
            product: { select: { name: true, slug: true, producer: { select: { email: true } } } },
            payment: { select: { status: true, method: true, provider: true } },
          },
          ...this.pageArgs(cursorId),
        }),
      (o) => [
        o.id, o.createdAt, o.status, o.product.name, o.product.slug, o.product.producer.email,
        o.customer.name, o.customer.email,
        centsToDecimal(o.subtotal), centsToDecimal(o.discount), o.couponCode ?? '',
        centsToDecimal(o.total),
        o.payment?.status ?? '', o.payment?.method ?? '', o.payment?.provider ?? '',
      ],
    );
  }
}
