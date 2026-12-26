import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { BillingService } from '../billing/billing.service';
import { ADMIN_METRICS_TIMEZONE, metricsPeriod } from '../admin/admin-metrics';

/**
 * Agregados dos dashboards premium (produtor, afiliado, admin).
 *
 * Definições (as mesmas de GET /admin/metrics, para não divergir):
 * - período = últimos `days` dias civis em America/Sao_Paulo, hoje
 *   incluso; comparação = janela imediatamente anterior, mesmo tamanho;
 * - receita/vendas = Sale.amount / contagem de Sale no período;
 * - conversão do produtor = pedidos PAID / pedidos criados no período
 *   (null sem pedido, para não fingir 0%);
 * - conversão de afiliado = vendas atribuídas / cliques no período;
 * - MRR = soma mensal equivalente das assinaturas ACTIVE (anual / 12);
 *   PAST_DUE entra separado, trial não conta como MRR.
 *
 * Isolamento: produtor só enxerga organizações das quais é membro
 * (organização fora do tenant responde 404, sem confirmar existência);
 * afiliado só os próprios números; admin é papel de plataforma.
 * Nenhum dado pessoal além de nome de produto/afiliado nos rankings e
 * nenhum valor de key sai daqui.
 */

type Window = { start: Date; end: Date };

function previousWindow(days: number, now = new Date()): Window {
  const current = metricsPeriod(days, now);
  const end = current.start;
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  return { start, end };
}

function delta(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return (current - previous) / previous;
}

@Injectable()
export class DashboardsService {
  constructor(
    private prisma: PrismaService,
    private billing: BillingService,
  ) {}

  /**
   * Pedidos do produtor por item: só itens das organizações dele
   * (carrinho multi-produtor não vaza item de outro tenant), com
   * venda/comissão do item. Admin enxerga tudo.
   */
  async producerOrders(userId: string, roles: UserRole[], take = 50) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { organizationId: true },
    });
    const orgIds = memberships.map((m) => m.organizationId);
    const items = await this.prisma.orderItem.findMany({
      where: roles.includes(UserRole.ADMIN)
        ? {}
        : { OR: [{ producerId: userId }, { organizationId: { in: orgIds } }] },
      include: {
        product: { select: { id: true, name: true, slug: true, coverUrl: true } },
        order: {
          select: {
            id: true, status: true, total: true, createdAt: true,
            customer: { select: { name: true, email: true } },
          },
        },
        sale: {
          select: {
            id: true, amount: true, platformFee: true, producerNet: true,
            affiliateId: true, createdAt: true,
          },
        },
        commission: { select: { id: true, amount: true, status: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(200, Math.max(1, take)),
    });
    return {
      data: items.map((item) => ({
        id: item.id,
        orderId: item.orderId,
        orderStatus: item.order.status,
        orderTotal: item.order.total,
        customer: item.order.customer,
        product: item.product,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
        discount: item.discount,
        total: item.total,
        isBump: item.isBump,
        status: item.status,
        refundedAmount: item.refundedAmount,
        sale: item.sale,
        commission: item.commission,
        createdAt: item.createdAt,
      })),
    };
  }

  private async dailySales(where: Prisma.Sql, period: ReturnType<typeof metricsPeriod>) {
    const rows = await this.prisma.$queryRaw<
      Array<{ date: string; sales: number; revenue: number; net: number }>
    >(Prisma.sql`
      SELECT to_char(date_trunc('day', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ADMIN_METRICS_TIMEZONE}), 'YYYY-MM-DD') AS date,
             COUNT(*)::int AS sales,
             COALESCE(SUM(amount), 0)::int AS revenue,
             COALESCE(SUM("producerNet"), 0)::int AS net
      FROM "Sale"
      WHERE "createdAt" >= ${period.start} AND "createdAt" < ${period.end} ${where}
      GROUP BY 1 ORDER BY 1`);
    const byDate = new Map(rows.map((row) => [row.date, row]));
    return period.dates.map((date) => ({
      date,
      sales: byDate.get(date)?.sales ?? 0,
      revenue: byDate.get(date)?.revenue ?? 0,
      net: byDate.get(date)?.net ?? 0,
    }));
  }

  // ------------------------------------------------------------ produtor
  async producer(userId: string, roles: UserRole[], days: number, organizationId?: string) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      include: { organization: { select: { id: true, name: true, slug: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const organizations = memberships.map((m) => ({ ...m.organization, myRole: m.role }));

    let orgIds = organizations.map((o) => o.id);
    if (organizationId) {
      const isMember = orgIds.includes(organizationId);
      if (!isMember && !roles.includes(UserRole.ADMIN)) {
        throw new NotFoundException('Organização não encontrada.');
      }
      if (!isMember) {
        const org = await this.prisma.organization.findUnique({
          where: { id: organizationId },
          select: { id: true, name: true, slug: true },
        });
        if (!org) throw new NotFoundException('Organização não encontrada.');
        organizations.push({ ...org, myRole: null as never });
      }
      orgIds = [organizationId];
    }

    const period = metricsPeriod(days);
    const prev = previousWindow(days);
    const inPeriod = { gte: period.start, lt: period.end };
    const inPrev = { gte: prev.start, lt: prev.end };
    const saleWhere = { organizationId: { in: orgIds } };
    const productWhere = { organizationId: { in: orgIds } };

    const totalsFor = async (window: { gte: Date; lt: Date }) => {
      const [sales, commissions, orders, paidOrders, customers, refunds] = await Promise.all([
        this.prisma.sale.aggregate({
          where: { ...saleWhere, createdAt: window },
          _count: { _all: true },
          _sum: { amount: true, platformFee: true, producerNet: true },
        }),
        this.prisma.commission.aggregate({
          where: { sale: { ...saleWhere }, createdAt: window },
          _sum: { amount: true },
        }),
        this.prisma.order.count({ where: { product: productWhere, createdAt: window } }),
        this.prisma.order.count({ where: { product: productWhere, createdAt: window, status: 'PAID' } }),
        this.prisma.order.groupBy({
          by: ['customerId'],
          where: { product: productWhere, createdAt: window, status: 'PAID' },
        }),
        this.prisma.order.count({ where: { product: productWhere, createdAt: window, status: 'REFUNDED' } }),
      ]);
      const revenue = sales._sum.amount ?? 0;
      const count = sales._count._all;
      return {
        revenue,
        sales: count,
        producerNet: sales._sum.producerNet ?? 0,
        platformFees: sales._sum.platformFee ?? 0,
        commissions: commissions._sum.amount ?? 0,
        orders,
        paidOrders,
        customers: customers.length,
        refunds,
        averageTicket: count > 0 ? Math.round(revenue / count) : null,
        conversionRate: orders > 0 ? paidOrders / orders : null,
      };
    };

    const [totals, previous, daily, topProductRows, originRows, affiliateRows, recent, productCounts, slugs] =
      await Promise.all([
        totalsFor(inPeriod),
        totalsFor(inPrev),
        orgIds.length
          ? this.dailySales(Prisma.sql`AND "organizationId" IN (${Prisma.join(orgIds)})`, period)
          : Promise.resolve(period.dates.map((date) => ({ date, sales: 0, revenue: 0, net: 0 }))),
        this.prisma.sale.groupBy({
          by: ['productId'],
          where: { ...saleWhere, createdAt: inPeriod },
          _count: { _all: true },
          _sum: { amount: true, producerNet: true },
          orderBy: { _sum: { amount: 'desc' } },
          take: 8,
        }),
        this.prisma.sale.findMany({
          where: { ...saleWhere, createdAt: inPeriod },
          select: { amount: true, affiliateId: true, order: { select: { couponId: true } } },
        }),
        this.prisma.sale.groupBy({
          by: ['affiliateId'],
          where: { ...saleWhere, createdAt: inPeriod, affiliateId: { not: null } },
          _count: { _all: true },
          _sum: { amount: true },
          orderBy: { _sum: { amount: 'desc' } },
          take: 8,
        }),
        this.prisma.sale.findMany({
          where: saleWhere,
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true, amount: true, platformFee: true, producerNet: true, status: true, createdAt: true,
            product: { select: { name: true, slug: true } },
          },
        }),
        this.prisma.product.groupBy({ by: ['status'], where: productWhere, _count: { _all: true } }),
        this.prisma.product.findMany({ where: productWhere, select: { slug: true } }),
      ]);

    const productNames = await this.prisma.product.findMany({
      where: { id: { in: topProductRows.map((r) => r.productId) } },
      select: { id: true, name: true, slug: true, status: true },
    });
    const nameById = new Map(productNames.map((p) => [p.id, p]));

    const affiliateIds = affiliateRows.map((r) => r.affiliateId).filter(Boolean) as string[];
    const [affiliates, affiliateCommissions, affiliateClicks, productViews] = await Promise.all([
      this.prisma.affiliate.findMany({
        where: { id: { in: affiliateIds } },
        select: { id: true, user: { select: { name: true } } },
      }),
      this.prisma.commission.groupBy({
        by: ['affiliateId'],
        where: { affiliateId: { in: affiliateIds }, sale: { ...saleWhere }, createdAt: inPeriod },
        _sum: { amount: true },
      }),
      this.prisma.affiliateClick.groupBy({
        by: ['affiliateId'],
        where: { affiliateId: { in: affiliateIds }, productId: { in: (await this.prisma.product.findMany({ where: productWhere, select: { id: true } })).map((p) => p.id) }, createdAt: inPeriod },
        _count: { _all: true },
      }),
      slugs.length
        ? this.prisma.visitorEvent.count({
            where: { type: 'PRODUCT_VIEW', productSlug: { in: slugs.map((s) => s.slug) }, createdAt: inPeriod },
          })
        : Promise.resolve(0),
    ]);
    const affiliateName = new Map(affiliates.map((a) => [a.id, a.user.name]));
    const commissionByAffiliate = new Map(affiliateCommissions.map((c) => [c.affiliateId, c._sum.amount ?? 0]));
    const clicksByAffiliate = new Map(affiliateClicks.map((c) => [c.affiliateId, c._count._all]));

    const origin = [
      { key: 'affiliate', label: 'Afiliados', sales: 0, revenue: 0 },
      { key: 'coupon', label: 'Cupom', sales: 0, revenue: 0 },
      { key: 'direct', label: 'Direto', sales: 0, revenue: 0 },
    ];
    for (const sale of originRows) {
      const bucket = sale.affiliateId ? origin[0] : sale.order.couponId ? origin[1] : origin[2];
      bucket.sales += 1;
      bucket.revenue += sale.amount;
    }

    const selectedOrgId = organizationId ?? (organizations.length === 1 ? organizations[0].id : null);
    const subscription = selectedOrgId
      ? await this.billing.current(userId, selectedOrgId, roles).catch(() => null)
      : null;

    return {
      timezone: ADMIN_METRICS_TIMEZONE,
      days,
      period: { from: period.from, to: period.to },
      organizations,
      selectedOrganizationId: selectedOrgId,
      totals: {
        ...totals,
        products: productCounts.reduce((sum, r) => sum + r._count._all, 0),
        publishedProducts: productCounts.find((r) => r.status === 'PUBLISHED')?._count._all ?? 0,
        productViews,
        viewToSaleRate: productViews > 0 ? totals.sales / productViews : null,
      },
      previous,
      deltas: {
        revenue: delta(totals.revenue, previous.revenue),
        sales: delta(totals.sales, previous.sales),
        producerNet: delta(totals.producerNet, previous.producerNet),
        customers: delta(totals.customers, previous.customers),
      },
      daily,
      topProducts: topProductRows.map((r) => ({
        productId: r.productId,
        name: nameById.get(r.productId)?.name ?? 'Produto',
        slug: nameById.get(r.productId)?.slug ?? null,
        status: nameById.get(r.productId)?.status ?? null,
        sales: r._count._all,
        revenue: r._sum.amount ?? 0,
        producerNet: r._sum.producerNet ?? 0,
      })),
      origin,
      affiliatePerformance: affiliateRows.map((r) => {
        const clicks = clicksByAffiliate.get(r.affiliateId as string) ?? 0;
        return {
          affiliateId: r.affiliateId,
          name: affiliateName.get(r.affiliateId as string) ?? 'Afiliado',
          sales: r._count._all,
          revenue: r._sum.amount ?? 0,
          commission: commissionByAffiliate.get(r.affiliateId as string) ?? 0,
          clicks,
          conversionRate: clicks > 0 ? r._count._all / clicks : null,
        };
      }),
      recentTransactions: recent,
      subscription,
    };
  }

  // ------------------------------------------------------------ afiliado
  async affiliate(userId: string, days: number) {
    const period = metricsPeriod(days);
    const prev = previousWindow(days);
    const inPeriod = { gte: period.start, lt: period.end };
    const inPrev = { gte: prev.start, lt: prev.end };
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });

    const emptyDaily = period.dates.map((date) => ({ date, clicks: 0, sales: 0, commission: 0 }));
    if (!affiliate) {
      return {
        timezone: ADMIN_METRICS_TIMEZONE, days, period: { from: period.from, to: period.to },
        hasAffiliate: false, totals: null, previous: null, deltas: null, daily: emptyDaily,
        topLinks: [], applications: [], applicationCounts: {}, recentCommissions: [], payouts: [],
      };
    }

    const totalsFor = async (window: { gte: Date; lt: Date }) => {
      const [clicks, sales, commissions] = await Promise.all([
        this.prisma.affiliateClick.count({ where: { affiliateId: affiliate.id, createdAt: window } }),
        this.prisma.sale.aggregate({
          where: { affiliateId: affiliate.id, createdAt: window },
          _count: { _all: true }, _sum: { amount: true },
        }),
        this.prisma.commission.aggregate({
          where: { affiliateId: affiliate.id, createdAt: window, status: { not: 'CANCELED' } },
          _sum: { amount: true },
        }),
      ]);
      return {
        clicks,
        sales: sales._count._all,
        attributedRevenue: sales._sum.amount ?? 0,
        commission: commissions._sum.amount ?? 0,
        conversionRate: clicks > 0 ? sales._count._all / clicks : null,
      };
    };

    const [totals, previous, commissionByStatus, availableRows, paidOut, linkRows, applications, recentCommissions, payouts, dailyClickRows, dailySaleRows] =
      await Promise.all([
        totalsFor(inPeriod),
        totalsFor(inPrev),
        this.prisma.commission.groupBy({
          by: ['status'], where: { affiliateId: affiliate.id }, _sum: { amount: true }, _count: { _all: true },
        }),
        this.prisma.commission.findMany({
          where: { affiliateId: affiliate.id, status: 'AVAILABLE' },
          select: { amount: true, payoutRequestId: true, reservedAmount: true },
        }),
        this.prisma.payoutRequest.aggregate({
          where: { affiliateId: affiliate.id, kind: 'AFFILIATE', status: 'PAID' }, _sum: { amount: true },
        }),
        this.prisma.affiliateLink.findMany({
          where: { affiliateId: affiliate.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true, code: true, status: true, createdAt: true,
            product: { select: { name: true, slug: true } },
            _count: { select: { clicks: true, sales: true } },
          },
        }),
        this.prisma.affiliateApplication.findMany({
          where: { affiliateId: affiliate.id },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true, status: true, createdAt: true,
            affiliateProgram: {
              select: {
                commissionType: true, commissionValue: true,
                product: { select: { name: true, slug: true } },
              },
            },
          },
        }),
        this.prisma.commission.findMany({
          where: { affiliateId: affiliate.id },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true, amount: true, status: true, availableAt: true, createdAt: true,
            sale: { select: { amount: true, product: { select: { name: true } } } },
          },
        }),
        this.prisma.payoutRequest.findMany({
          where: { affiliateId: affiliate.id, kind: 'AFFILIATE' },
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: { id: true, amount: true, status: true, createdAt: true, paidAt: true },
        }),
        this.prisma.$queryRaw<Array<{ date: string; clicks: number }>>(Prisma.sql`
          SELECT to_char(date_trunc('day', ("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ADMIN_METRICS_TIMEZONE}), 'YYYY-MM-DD') AS date,
                 COUNT(*)::int AS clicks
          FROM "AffiliateClick"
          WHERE "affiliateId" = ${affiliate.id} AND "createdAt" >= ${period.start} AND "createdAt" < ${period.end}
          GROUP BY 1 ORDER BY 1`),
        this.prisma.$queryRaw<Array<{ date: string; sales: number; commission: number }>>(Prisma.sql`
          SELECT to_char(date_trunc('day', (s."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ADMIN_METRICS_TIMEZONE}), 'YYYY-MM-DD') AS date,
                 COUNT(*)::int AS sales,
                 COALESCE(SUM(c.amount), 0)::int AS commission
          FROM "Sale" s LEFT JOIN "Commission" c ON c."saleId" = s.id AND c.status <> 'CANCELED'
          WHERE s."affiliateId" = ${affiliate.id} AND s."createdAt" >= ${period.start} AND s."createdAt" < ${period.end}
          GROUP BY 1 ORDER BY 1`),
      ]);

    const clicksByDate = new Map(dailyClickRows.map((r) => [r.date, r.clicks]));
    const salesByDate = new Map(dailySaleRows.map((r) => [r.date, r]));
    const available = availableRows.reduce(
      (sum, row) => sum + row.amount - (row.payoutRequestId ? (row.reservedAmount ?? row.amount) : 0), 0);
    const reserved = availableRows.reduce(
      (sum, row) => sum + (row.payoutRequestId ? (row.reservedAmount ?? row.amount) : 0), 0);
    const byStatus = Object.fromEntries(
      commissionByStatus.map((r) => [r.status, { amount: r._sum.amount ?? 0, count: r._count._all }]));

    const applicationCounts: Record<string, number> = {};
    for (const application of applications) {
      applicationCounts[application.status] = (applicationCounts[application.status] ?? 0) + 1;
    }

    return {
      timezone: ADMIN_METRICS_TIMEZONE,
      days,
      period: { from: period.from, to: period.to },
      hasAffiliate: true,
      totals: {
        ...totals,
        balance: { available, reserved, pending: byStatus.PENDING?.amount ?? 0, paid: paidOut._sum.amount ?? 0 },
        commissionByStatus: byStatus,
        approvedProducts: applicationCounts.APPROVED ?? 0,
        activeLinks: linkRows.filter((l) => l.status === 'ACTIVE').length,
      },
      previous,
      deltas: {
        clicks: delta(totals.clicks, previous.clicks),
        sales: delta(totals.sales, previous.sales),
        commission: delta(totals.commission, previous.commission),
      },
      daily: period.dates.map((date) => ({
        date,
        clicks: clicksByDate.get(date) ?? 0,
        sales: salesByDate.get(date)?.sales ?? 0,
        commission: salesByDate.get(date)?.commission ?? 0,
      })),
      topLinks: linkRows
        .map((link) => ({
          id: link.id, code: link.code, status: link.status,
          product: link.product, clicks: link._count.clicks, sales: link._count.sales,
          conversionRate: link._count.clicks > 0 ? link._count.sales / link._count.clicks : null,
        }))
        .sort((a, b) => b.sales - a.sales || b.clicks - a.clicks),
      applications,
      applicationCounts,
      recentCommissions,
      payouts,
    };
  }

  // --------------------------------------------------------------- admin
  async admin(roles: UserRole[], days: number) {
    if (!roles.includes(UserRole.ADMIN)) throw new ForbiddenException('Admin somente.');
    const period = metricsPeriod(days);
    const prev = previousWindow(days);
    const inPeriod = { gte: period.start, lt: period.end };
    const inPrev = { gte: prev.start, lt: prev.end };

    const totalsFor = async (window: { gte: Date; lt: Date }) => {
      const [sales, commissions, orders, paidOrders, newUsers, paymentFailures, invoiceFailures, cancellations] =
        await Promise.all([
          this.prisma.sale.aggregate({
            where: { createdAt: window }, _count: { _all: true },
            _sum: { amount: true, platformFee: true, producerNet: true },
          }),
          this.prisma.commission.aggregate({
            where: { createdAt: window, status: { not: 'CANCELED' } }, _sum: { amount: true },
          }),
          this.prisma.order.count({ where: { createdAt: window } }),
          this.prisma.order.count({ where: { createdAt: window, status: 'PAID' } }),
          this.prisma.user.count({ where: { createdAt: window, deletedAt: null } }),
          this.prisma.payment.count({ where: { createdAt: window, status: 'FAILED' } }),
          this.prisma.subscriptionInvoice.count({ where: { createdAt: window, status: 'FAILED' } }),
          this.prisma.subscription.count({ where: { canceledAt: window } }),
        ]);
      return {
        revenue: sales._sum.amount ?? 0,
        sales: sales._count._all,
        platformFees: sales._sum.platformFee ?? 0,
        producerNet: sales._sum.producerNet ?? 0,
        commissions: commissions._sum.amount ?? 0,
        orders, paidOrders, newUsers, paymentFailures, invoiceFailures, cancellations,
        conversionRate: orders > 0 ? paidOrders / orders : null,
      };
    };

    const [totals, previous, daily, counts, subscriptions, plans, topProductRows, recentLogs, coupons] =
      await Promise.all([
        totalsFor(inPeriod),
        totalsFor(inPrev),
        this.dailySales(Prisma.empty, period),
        Promise.all([
          this.prisma.user.count({ where: { deletedAt: null } }),
          this.prisma.user.count({ where: { deletedAt: null, roles: { has: 'PRODUCER' } } }),
          this.prisma.affiliate.count(),
          this.prisma.customer.count(),
          this.prisma.product.count(),
          this.prisma.organization.count(),
          this.prisma.order.count(),
          this.prisma.payment.count({ where: { status: 'PAID' } }),
        ]),
        this.prisma.subscription.findMany({
          select: {
            status: true, billingInterval: true, cancelAtPeriodEnd: true,
            plan: { select: { id: true, name: true, priceMonthlyCents: true, priceYearlyCents: true, isFree: true } },
          },
        }),
        this.prisma.plan.findMany({
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true, name: true, slug: true, priceMonthlyCents: true, priceYearlyCents: true,
            isFree: true, active: true, isPublic: true, _count: { select: { subscriptions: true } },
          },
        }),
        this.prisma.sale.groupBy({
          by: ['productId'], where: { createdAt: inPeriod },
          _count: { _all: true }, _sum: { amount: true },
          orderBy: { _sum: { amount: 'desc' } }, take: 8,
        }),
        this.prisma.auditLog.findMany({
          orderBy: { createdAt: 'desc' }, take: 10,
          select: { id: true, action: true, userId: true, organizationId: true, entity: true, createdAt: true },
        }),
        this.prisma.coupon.count({ where: { active: true } }),
      ]);

    const productNames = await this.prisma.product.findMany({
      where: { id: { in: topProductRows.map((r) => r.productId) } },
      select: { id: true, name: true, slug: true },
    });
    const nameById = new Map(productNames.map((p) => [p.id, p]));

    const monthlyEquivalent = (s: (typeof subscriptions)[number]) =>
      s.billingInterval === 'YEARLY'
        ? Math.round((s.plan.priceYearlyCents ?? s.plan.priceMonthlyCents * 12) / 12)
        : s.plan.priceMonthlyCents;
    const byStatus: Record<string, number> = {};
    let mrr = 0;
    let pastDueMrr = 0;
    let trialing = 0;
    for (const subscription of subscriptions) {
      byStatus[subscription.status] = (byStatus[subscription.status] ?? 0) + 1;
      if (subscription.status === 'ACTIVE') mrr += monthlyEquivalent(subscription);
      if (subscription.status === 'PAST_DUE') pastDueMrr += monthlyEquivalent(subscription);
      if (subscription.status === 'TRIALING') trialing += 1;
    }
    const subscriptionBase = subscriptions.length;
    const [users, producers, affiliates, customers, products, organizations, orders, paidPayments] = counts;

    return {
      timezone: ADMIN_METRICS_TIMEZONE,
      days,
      period: { from: period.from, to: period.to },
      totals: {
        ...totals,
        users, producers, affiliates, customers, products, organizations, orders, paidPayments,
        activeCoupons: coupons,
        averageTicket: totals.sales > 0 ? Math.round(totals.revenue / totals.sales) : null,
      },
      previous,
      deltas: {
        revenue: delta(totals.revenue, previous.revenue),
        sales: delta(totals.sales, previous.sales),
        platformFees: delta(totals.platformFees, previous.platformFees),
        newUsers: delta(totals.newUsers, previous.newUsers),
      },
      daily,
      saas: {
        mrr,
        pastDueMrr,
        trialing,
        subscriptionsByStatus: byStatus,
        totalSubscriptions: subscriptionBase,
        cancellationsInPeriod: totals.cancellations,
        churnRate: subscriptionBase > 0 ? totals.cancellations / subscriptionBase : null,
        paymentFailuresInPeriod: totals.paymentFailures + totals.invoiceFailures,
      },
      plans: plans.map((plan) => ({ ...plan, subscriptions: plan._count.subscriptions, _count: undefined })),
      topProducts: topProductRows.map((r) => ({
        productId: r.productId,
        name: nameById.get(r.productId)?.name ?? 'Produto',
        slug: nameById.get(r.productId)?.slug ?? null,
        sales: r._count._all,
        revenue: r._sum.amount ?? 0,
      })),
      recentLogs,
    };
  }
}
