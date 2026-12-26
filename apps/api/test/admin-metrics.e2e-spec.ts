import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import { AdminService } from '../src/modules/admin/admin.service';
import { metricsPeriod } from '../src/modules/admin/admin-metrics';

// Métricas do admin (GET /admin/metrics): permissão, série diária em
// America/Sao_Paulo com dias zerados, conversão de afiliado, produtos/
// usuários novos e validação do período. O banco é o de desenvolvimento
// (compartilhado), então as asserções HTTP são por diferença (baseline
// antes x depois de montar o cenário com suffix único).
describe('TZ métricas do admin (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let buyerToken: string;

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function metrics(days?: number) {
    const res = await req(`/admin/metrics${days === undefined ? '' : `?days=${days}`}`, { token: adminToken });
    expect(res.status).toBe(200);
    return res.json;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-metricas-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Métricas');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;
    buyerToken = await registerAndLogin(`comprador-metricas-${suffix}@tz.test`, 'Comprador Métricas');
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });

  it('permissão e validação: 401 sem login, 403 não-admin, days inválido 400', async () => {
    expect((await req('/admin/metrics')).status).toBe(401);
    expect((await req('/admin/metrics?days=7', { token: buyerToken })).status).toBe(403);
    for (const invalid of ['0', '366', '-1', 'abc', '1.5', '']) {
      expect((await req(`/admin/metrics?days=${invalid}`, { token: adminToken })).status).toBe(400);
    }
    expect((await req('/admin/metrics?days=7&foo=1', { token: adminToken })).status).toBe(400);

    // Padrão 30 dias e série completa; dashboard antigo continua igual.
    const fallback = await metrics();
    expect(fallback.days).toBe(30);
    expect(fallback.timezone).toBe('America/Sao_Paulo');
    expect(fallback.dailySales).toHaveLength(30);
    expect(fallback.period.from).toBe(fallback.dailySales[0].date);
    expect(fallback.period.to).toBe(fallback.dailySales[29].date);

    const dashboard = await req('/admin/dashboard', { token: adminToken });
    expect(dashboard.status).toBe(200);
    expect(Object.keys(dashboard.json).sort()).toEqual(
      ['commissionTotal', 'orders', 'products', 'sales', 'users'],
    );
  }, 60000);

  it('admin vê vendas/receita/conversão/novos do período (deltas do cenário)', async () => {
    // Cenário base (antes do baseline): produtor, afiliado+link, cliente, produto.
    const producer = await prisma.user.create({
      data: { email: `prod-metricas-${suffix}@tz.test`, name: 'Produtor Métricas', passwordHash: 'hash-de-teste', roles: ['PRODUCER'] },
    });
    const affiliateUser = await prisma.user.create({
      data: { email: `afil-metricas-${suffix}@tz.test`, name: 'Afiliado Métricas', passwordHash: 'hash-de-teste', roles: ['AFFILIATE'] },
    });
    const affiliate = await prisma.affiliate.create({ data: { userId: affiliateUser.id } });
    const organization = await prisma.organization.create({
      data: { name: 'Org Métricas', slug: `org-metricas-${suffix}`, createdById: producer.id },
    });
    await prisma.membership.create({
      data: { organizationId: organization.id, userId: producer.id, role: 'OWNER' },
    });
    const product = await prisma.product.create({
      data: { producerId: producer.id, organizationId: organization.id, name: 'Produto Métricas', slug: `metricas-${suffix}`, type: 'FILE', status: 'PUBLISHED' },
    });
    const program = await prisma.affiliateProgram.create({
      data: { productId: product.id, commissionType: 'PERCENTAGE', commissionValue: 30 },
    });
    const link = await prisma.affiliateLink.create({
      data: { affiliateId: affiliate.id, programId: program.id, productId: product.id, code: `metricas-${suffix}` },
    });
    const customer = await prisma.customer.create({
      data: { name: 'Cliente Métricas', email: `cliente-metricas-${suffix}@tz.test` },
    });

    async function makeSale(amount: number, createdAt: Date, withAffiliate: boolean) {
      const order = await prisma.order.create({
        data: {
          customerId: customer.id, productId: product.id, status: 'PAID',
          amount, total: amount, createdAt,
          affiliateLinkId: withAffiliate ? link.id : null,
        },
      });
      await prisma.sale.create({
        data: {
          orderId: order.id, productId: product.id, producerId: producer.id, organizationId: organization.id,
          affiliateId: withAffiliate ? affiliate.id : null,
          affiliateLinkId: withAffiliate ? link.id : null,
          amount, createdAt,
        },
      });
    }

    // O banco de desenvolvimento é compartilhado: outra frente pode
    // criar venda/usuário entre o baseline e a leitura e contaminar o
    // delta. Por isso o cenário roda em até 3 tentativas e as asserções
    // exatas precisam fechar em uma delas (em CI isolado, na primeira).
    let mismatches: string[] = ['cenário não executado'];
    for (let attempt = 0; attempt < 3 && mismatches.length > 0; attempt++) {
      const tag = `${suffix}-${attempt}`;
      const before = await metrics(7);
      expect(before.dailySales).toHaveLength(7);

      const now = new Date();
      const old = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      // Fronteira do fuso: 23h30 SP de ontem x 00h30 SP de hoje. Em UTC
      // os dois caem "hoje" de madrugada; a série tem que separá-los
      // pelo dia brasileiro (GROUP BY no Postgres, AT TIME ZONE).
      const midnightTodaySp = metricsPeriod(1, now).start;
      const yesterdayLateSp = new Date(midnightTodaySp.getTime() - 30 * 60 * 1000);
      const todayEarlySp = new Date(midnightTodaySp.getTime() + 30 * 60 * 1000);

      await makeSale(10000, yesterdayLateSp, true); // ontem (SP), afiliado
      await makeSale(5000, todayEarlySp, false); // hoje (SP), direto
      await makeSale(3000, now, true); // hoje, afiliado
      await makeSale(99900, old, true); // fora da janela de 7 dias
      // Pedido pendente de hoje não conta como pedido pago.
      await prisma.order.create({
        data: { customerId: customer.id, productId: product.id, status: 'PENDING', amount: 7000, total: 7000, createdAt: now },
      });

      for (let i = 0; i < 4; i++) {
        await prisma.affiliateClick.create({
          data: { affiliateId: affiliate.id, linkId: link.id, productId: product.id, createdAt: now },
        });
      }
      await prisma.affiliateClick.create({
        data: { affiliateId: affiliate.id, linkId: link.id, productId: product.id, createdAt: old },
      });

      // Produtos: 2 novos no período, 1 antigo fora.
      await prisma.product.create({
        data: { producerId: producer.id, organizationId: organization.id, name: 'Novo 1', slug: `metricas-novo1-${tag}`, type: 'FILE', createdAt: now },
      });
      await prisma.product.create({
        data: { producerId: producer.id, organizationId: organization.id, name: 'Novo 2', slug: `metricas-novo2-${tag}`, type: 'FILE', createdAt: now },
      });
      await prisma.product.create({
        data: { producerId: producer.id, organizationId: organization.id, name: 'Antigo', slug: `metricas-antigo-${tag}`, type: 'FILE', createdAt: old },
      });

      // Usuários: 2 novos, 1 novo mas excluído (não conta), 1 antigo.
      await prisma.user.create({
        data: { email: `novo1-metricas-${tag}@tz.test`, name: 'Novo 1', passwordHash: 'hash-de-teste', roles: ['BUYER'], createdAt: now },
      });
      await prisma.user.create({
        data: { email: `novo2-metricas-${tag}@tz.test`, name: 'Novo 2', passwordHash: 'hash-de-teste', roles: ['BUYER'], createdAt: now },
      });
      await prisma.user.create({
        data: { email: `excluido-metricas-${tag}@tz.test`, name: 'Excluído', passwordHash: 'hash-de-teste', roles: ['BUYER'], createdAt: now, deletedAt: now },
      });
      await prisma.user.create({
        data: { email: `antigo-metricas-${tag}@tz.test`, name: 'Antigo', passwordHash: 'hash-de-teste', roles: ['BUYER'], createdAt: old },
      });

      const after = await metrics(7);
      expect(after.dailySales).toHaveLength(7);
      // Série completa e coerente com os totais (vale mesmo com
      // escrita concorrente, pois é a mesma resposta).
      expect(after.dailySales.reduce((sum: number, day: any) => sum + day.sales, 0)).toBe(after.totals.sales);
      expect(after.dailySales.reduce((sum: number, day: any) => sum + day.revenue, 0)).toBe(after.totals.revenue);
      expect(after.dailySales[6].date).toBe(after.period.to);
      expect(after.totals.averageTicket).toBe(Math.round(after.totals.revenue / after.totals.sales));
      expect(after.affiliate.conversionRate).toBeCloseTo(
        after.affiliate.affiliateSales / after.affiliate.clicks,
      );
      // Só agregados: nada de e-mail/hash no payload.
      expect(JSON.stringify(after)).not.toContain('@tz.test');
      expect(JSON.stringify(after)).not.toContain('passwordHash');

      const deltas: Record<string, [number, number]> = {
        'vendas hoje': [after.dailySales[6].sales - before.dailySales[6].sales, 2],
        'receita hoje': [after.dailySales[6].revenue - before.dailySales[6].revenue, 8000],
        'vendas ontem': [after.dailySales[5].sales - before.dailySales[5].sales, 1],
        'receita ontem': [after.dailySales[5].revenue - before.dailySales[5].revenue, 10000],
        'vendas período': [after.totals.sales - before.totals.sales, 3],
        'receita período': [after.totals.revenue - before.totals.revenue, 18000],
        'pedidos pagos': [after.totals.paidOrders - before.totals.paidOrders, 3],
        'produtos novos': [after.totals.newProducts - before.totals.newProducts, 2],
        'usuários novos': [after.totals.newUsers - before.totals.newUsers, 2],
        cliques: [after.affiliate.clicks - before.affiliate.clicks, 4],
        'vendas de afiliado': [after.affiliate.affiliateSales - before.affiliate.affiliateSales, 2],
      };
      mismatches = Object.entries(deltas)
        .filter(([, [actual, expected]]) => actual !== expected)
        .map(([label, [actual, expected]]) => `${label}: delta ${actual}, esperado ${expected}`);
    }
    expect(mismatches).toEqual([]);
  }, 60000);
});

// Parte determinística (sem banco): preenchimento de dias zerados,
// conversão/ticket nulos sem cliques/vendas e a fronteira do fuso.
describe('TZ métricas do admin (serviço, prisma fake)', () => {
  function fakeService(rows: Array<{ date: string; sales: number; revenue: number }>, counts: Record<string, number>) {
    const captured: Record<string, any> = {};
    const prisma: any = {
      $queryRaw: async () => rows,
      sale: {
        aggregate: async (args: any) => {
          captured.saleAggregate = args;
          return { _count: { _all: counts.sales }, _sum: { amount: counts.revenue } };
        },
        count: async (args: any) => {
          captured.affiliateSales = args;
          return counts.affiliateSales;
        },
      },
      affiliateClick: { count: async () => counts.clicks },
      order: {
        count: async (args: any) => {
          captured.paidOrders = args;
          return counts.paidOrders;
        },
      },
      product: { count: async () => counts.newProducts },
      user: {
        count: async (args: any) => {
          captured.newUsers = args;
          return counts.newUsers;
        },
      },
    };
    const service = new AdminService(prisma, null as any, null as any, null as any, null as any, null as any);
    return { service, captured };
  }

  it('série completa com dias zerados e conversão calculada', async () => {
    const period = metricsPeriod(7);
    const { service, captured } = fakeService(
      [{ date: period.to, sales: 2, revenue: 15000 }],
      { sales: 2, revenue: 15000, affiliateSales: 1, clicks: 4, paidOrders: 2, newProducts: 3, newUsers: 5 },
    );
    const result = await service.metrics([UserRole.ADMIN], 7);
    expect(result.dailySales).toHaveLength(7);
    expect(result.dailySales.slice(0, 6).every((day) => day.sales === 0 && day.revenue === 0)).toBe(true);
    expect(result.dailySales[6]).toEqual({ date: period.to, sales: 2, revenue: 15000 });
    expect(result.totals.averageTicket).toBe(7500);
    expect(result.affiliate.conversionRate).toBe(0.25);
    // Definições fixadas nas consultas: usuário excluído fora, pedido
    // pago por status, venda de afiliado por affiliateId presente.
    expect(captured.newUsers.where.deletedAt).toBeNull();
    expect(captured.paidOrders.where.status).toBe('PAID');
    expect(captured.affiliateSales.where.affiliateId).toEqual({ not: null });
  });

  it('sem cliques conversão é null; sem vendas ticket é null', async () => {
    const { service } = fakeService([], {
      sales: 0, revenue: 0, affiliateSales: 0, clicks: 0, paidOrders: 0, newProducts: 0, newUsers: 0,
    });
    const result = await service.metrics([UserRole.ADMIN], 30);
    expect(result.affiliate.conversionRate).toBeNull();
    expect(result.totals.averageTicket).toBeNull();
    expect(result.dailySales).toHaveLength(30);
    expect(result.dailySales.every((day) => day.sales === 0 && day.revenue === 0)).toBe(true);
  });

  it('não-admin e days inválido são barrados também no service', async () => {
    const { service } = fakeService([], {
      sales: 0, revenue: 0, affiliateSales: 0, clicks: 0, paidOrders: 0, newProducts: 0, newUsers: 0,
    });
    await expect(service.metrics([UserRole.BUYER], 30)).rejects.toMatchObject({ status: 403 });
    await expect(service.metrics([UserRole.ADMIN], 0)).rejects.toMatchObject({ status: 400 });
    await expect(service.metrics([UserRole.ADMIN], 366)).rejects.toMatchObject({ status: 400 });
    await expect(service.metrics([UserRole.ADMIN], 1.5)).rejects.toMatchObject({ status: 400 });
  });

  it('fronteira do fuso: 02h30 UTC ainda é ontem em São Paulo', () => {
    // 2026-12-12T02:30Z = 2026-12-11 23:30 em America/Sao_Paulo (UTC-3).
    const lateNight = metricsPeriod(1, new Date('2026-12-12T02:30:00.000Z'));
    expect(lateNight.from).toBe('2026-12-11');
    expect(lateNight.to).toBe('2026-12-11');
    expect(lateNight.start.toISOString()).toBe('2026-12-11T03:00:00.000Z');
    expect(lateNight.end.toISOString()).toBe('2026-12-12T03:00:00.000Z');

    // 2026-12-12T03:30Z = 2026-12-12 00:30 em São Paulo: já é o dia 12.
    const earlyMorning = metricsPeriod(7, new Date('2026-12-12T03:30:00.000Z'));
    expect(earlyMorning.to).toBe('2026-12-12');
    expect(earlyMorning.from).toBe('2026-12-06');
    expect(earlyMorning.dates).toHaveLength(7);
  });
});
