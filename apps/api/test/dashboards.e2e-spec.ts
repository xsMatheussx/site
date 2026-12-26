import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

// Dashboards premium: agregados reais por período com comparação,
// isolamento por organização (404 fora do tenant), afiliado só vê os
// próprios números e admin é papel de plataforma.
describe('Dashboards premium (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let producerToken: string;
  let outsiderToken: string;
  let affiliateToken: string;
  let adminToken: string;
  let organizationId: string;
  let otherOrganizationId: string;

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

  async function register(email: string, name: string) {
    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name, password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    await register(email, name);
    let token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    const become = await req('/users/me/producer', { method: 'POST', token, body: {} });
    expect([200, 201]).toContain(become.status);
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    const orgs = await req('/organizations', { token });
    expect(orgs.json.data).toHaveLength(1);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    return { token, organizationId: orgs.json.data[0].id as string, userId: user.id };
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();

    const producer = await makeProducer(`dash-produtor-${suffix}@tz.test`, 'Produtor Dash');
    producerToken = producer.token;
    organizationId = producer.organizationId;
    const outsider = await makeProducer(`dash-fora-${suffix}@tz.test`, 'Produtor Fora');
    outsiderToken = outsider.token;
    otherOrganizationId = outsider.organizationId;

    const affiliateEmail = `dash-afiliado-${suffix}@tz.test`;
    affiliateToken = await register(affiliateEmail, 'Afiliado Dash');
    const affiliateUser = await prisma.user.findUniqueOrThrow({ where: { email: affiliateEmail } });
    await prisma.user.update({ where: { id: affiliateUser.id }, data: { roles: ['BUYER', 'AFFILIATE'] } });
    affiliateToken = (await req('/auth/login', { method: 'POST', body: { email: affiliateEmail, password } })).json.accessToken;
    const affiliate = await prisma.affiliate.create({ data: { userId: affiliateUser.id } });

    const adminEmail = `dash-admin-${suffix}@tz.test`;
    await register(adminEmail, 'Admin Dash');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;

    // Cenário: produto + programa/link + clique + pedido pago + venda
    // com comissão hoje; outra venda 40 dias atrás (fora da janela de
    // 30d, dentro da comparação) e venda de outra organização.
    const product = await prisma.product.create({
      data: {
        producerId: producer.userId,
        organizationId,
        name: `Jogo Dash ${suffix}`,
        slug: `jogo-dash-${suffix}`,
        type: 'GAME_KEY',
        platform: 'STEAM',
        status: 'PUBLISHED',
      },
    });
    const program = await prisma.affiliateProgram.create({
      data: { productId: product.id, commissionType: 'PERCENTAGE', commissionValue: 10 },
    });
    const link = await prisma.affiliateLink.create({
      data: { affiliateId: affiliate.id, programId: program.id, productId: product.id, code: `dash-${suffix}` },
    });
    await prisma.affiliateClick.create({
      data: { affiliateId: affiliate.id, linkId: link.id, productId: product.id },
    });
    const customer = await prisma.customer.create({
      data: { name: 'Cliente Dash', email: `dash-cliente-${suffix}@tz.test` },
    });

    async function seedSale(amount: number, createdAt: Date, orgId: string, producerId: string, withAffiliate: boolean) {
      const order = await prisma.order.create({
        data: {
          customerId: customer.id, productId: product.id, status: 'PAID',
          amount, total: amount, affiliateLinkId: withAffiliate ? link.id : null, createdAt,
        },
      });
      const sale = await prisma.sale.create({
        data: {
          orderId: order.id, productId: product.id, producerId, organizationId: orgId,
          affiliateId: withAffiliate ? affiliate.id : null,
          affiliateLinkId: withAffiliate ? link.id : null,
          amount, platformFee: Math.round(amount * 0.05), producerNet: Math.round(amount * 0.85),
          status: 'APPROVED', createdAt,
        },
      });
      if (withAffiliate) {
        await prisma.commission.create({
          data: {
            orderId: order.id, saleId: sale.id, affiliateId: affiliate.id,
            amount: Math.round(amount * 0.1), status: 'AVAILABLE', createdAt,
          },
        });
      }
      return sale;
    }

    await seedSale(10000, new Date(), organizationId, producer.userId, true);
    await seedSale(5000, new Date(Date.now() - 40 * 24 * 60 * 60 * 1000), organizationId, producer.userId, false);
    await seedSale(77700, new Date(), otherOrganizationId, outsider.userId, false);

    // Assinatura ativa para o MRR do admin.
    const plan = await prisma.plan.create({
      data: {
        name: `Plano Dash ${suffix}`, slug: `plano-dash-${suffix}`,
        priceMonthlyCents: 4990, active: true, isPublic: false,
      },
    });
    await prisma.subscription.create({
      data: {
        organizationId, planId: plan.id, status: 'ACTIVE', billingInterval: 'MONTHLY',
        currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });
  }, 90000);

  afterAll(async () => {
    await prisma.$disconnect();
    await app?.close();
  });

  it('produtor: agregados do período, comparação, série e isolamento', async () => {
    expect((await req('/dashboards/producer')).status).toBe(401);
    expect((await req('/dashboards/producer?days=0', { token: producerToken })).status).toBe(400);
    expect((await req('/dashboards/producer?days=abc', { token: producerToken })).status).toBe(400);

    const res = await req('/dashboards/producer?days=30', { token: producerToken });
    expect(res.status).toBe(200);
    // Só a venda de hoje da própria organização entra; a de 40 dias
    // atrás vai para a comparação e a da outra org nunca aparece.
    expect(res.json.totals.revenue).toBe(10000);
    expect(res.json.totals.sales).toBe(1);
    expect(res.json.totals.customers).toBe(1);
    expect(res.json.previous.revenue).toBe(5000);
    expect(res.json.deltas.revenue).toBeCloseTo(1);
    expect(res.json.daily).toHaveLength(30);
    expect(res.json.daily[29].revenue).toBe(10000);
    expect(res.json.topProducts[0].revenue).toBe(10000);
    expect(res.json.origin.find((o: any) => o.key === 'affiliate').sales).toBe(1);
    expect(res.json.affiliatePerformance[0].commission).toBe(1000);
    expect(res.json.subscription.effectivePlan.name).toContain('Plano Dash');

    // Organização de outro tenant: 404, sem confirmar existência.
    const foreign = await req(`/dashboards/producer?days=30&organizationId=${otherOrganizationId}`, { token: producerToken });
    expect(foreign.status).toBe(404);
    // E o de fora não enxerga a nossa receita.
    const outsider = await req('/dashboards/producer?days=30', { token: outsiderToken });
    expect(outsider.json.totals.revenue).toBe(77700);
  }, 60000);

  it('afiliado: cliques, conversão, saldo e links próprios', async () => {
    const res = await req('/dashboards/affiliate?days=30', { token: affiliateToken });
    expect(res.status).toBe(200);
    expect(res.json.hasAffiliate).toBe(true);
    expect(res.json.totals.clicks).toBe(1);
    expect(res.json.totals.sales).toBe(1);
    expect(res.json.totals.commission).toBe(1000);
    expect(res.json.totals.conversionRate).toBe(1);
    expect(res.json.totals.balance.available).toBe(1000);
    expect(res.json.topLinks[0].code).toBe(`dash-${suffix}`);
    expect(res.json.daily).toHaveLength(30);

    // Quem não é afiliado recebe estado vazio, não erro nem dado alheio.
    const empty = await req('/dashboards/affiliate?days=30', { token: producerToken });
    expect(empty.status).toBe(200);
    expect(empty.json.hasAffiliate).toBe(false);
    expect(empty.json.totals).toBeNull();
  }, 60000);

  it('admin: SaaS/MRR e papel de plataforma', async () => {
    expect((await req('/dashboards/admin?days=30', { token: producerToken })).status).toBe(403);
    expect((await req('/dashboards/admin?days=30', { token: affiliateToken })).status).toBe(403);

    const res = await req('/dashboards/admin?days=30', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.json.saas.mrr).toBeGreaterThanOrEqual(4990);
    expect(res.json.saas.subscriptionsByStatus.ACTIVE).toBeGreaterThanOrEqual(1);
    expect(res.json.plans.some((p: any) => p.slug === `plano-dash-${suffix}` && p.subscriptions === 1)).toBe(true);
    expect(res.json.daily).toHaveLength(30);
    expect(res.json.totals.revenue).toBeGreaterThanOrEqual(10000 + 77700);
    expect(Array.isArray(res.json.recentLogs)).toBe(true);
  }, 60000);
});
