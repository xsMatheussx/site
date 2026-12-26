import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

// SaaS Fase 1: planos configuráveis pelo admin, assinatura na
// organização, trial, upgrade com proration, downgrade/cancelamento
// no fim do ciclo, fatura PENDING até confirmação no backend,
// dunning com carência e limites aplicados no backend.
describe('Planos e assinaturas (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text };
  }

  async function register(email: string, name: string) {
    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name, password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    return reg.json.accessToken as string;
  }

  async function login(email: string) {
    const res = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(res.status).toBe(200);
    return res.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    await register(email, name);
    let token = await login(email);
    const become = await req('/users/me/producer', { method: 'POST', token, body: {} });
    expect([200, 201]).toContain(become.status);
    token = await login(email);
    const orgs = await req('/organizations', { token });
    expect(orgs.json.data).toHaveLength(1);
    return { token, organizationId: orgs.json.data[0].id as string };
  }

  async function makeAdmin(email: string) {
    await register(email, 'Admin Billing');
    await prisma.user.update({ where: { email }, data: { roles: ['ADMIN'] } });
    return login(email);
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  }, 60000);

  it('planos públicos vêm do banco e CRUD é só do admin da plataforma', async () => {
    const publicPlans = await req('/plans');
    expect(publicPlans.status).toBe(200);
    const slugs = publicPlans.json.data.map((p: any) => p.slug);
    expect(slugs).toEqual(expect.arrayContaining(['gratuito', 'basico', 'profissional', 'premium']));

    const producer = await makeProducer(`bill-crud-${suffix}@tz.test`, 'Produtor CRUD');
    const denied = await req('/admin/billing/plans', {
      method: 'POST',
      token: producer.token,
      body: { name: 'Hack', slug: `hack-${suffix}`, priceMonthlyCents: 100 },
    });
    expect(denied.status).toBe(403);

    const admin = await makeAdmin(`bill-admin-${suffix}@tz.test`);
    const created = await req('/admin/billing/plans', {
      method: 'POST',
      token: admin,
      body: {
        name: 'Plano Teste', slug: `teste-${suffix}`, priceMonthlyCents: 5000,
        priceYearlyCents: 50000, maxProducts: 1, maxAffiliates: 2,
        maxSalesPerMonth: 10, trialDays: 0, sortOrder: 50,
      },
    });
    expect(created.status).toBe(201);
    const duplicate = await req('/admin/billing/plans', {
      method: 'POST', token: admin,
      body: { name: 'Outro', slug: `teste-${suffix}`, priceMonthlyCents: 100 },
    });
    expect(duplicate.status).toBe(409);
    const updated = await req(`/admin/billing/plans/${created.json.id}`, {
      method: 'PATCH', token: admin, body: { priceMonthlyCents: 6000 },
    });
    expect(updated.status).toBe(200);
    expect(updated.json.priceMonthlyCents).toBe(6000);
    const removed = await req(`/admin/billing/plans/${created.json.id}`, {
      method: 'DELETE', token: admin,
    });
    expect(removed.status).toBe(200);
  }, 60000);

  it('trial, upgrade no trial, downgrade agendado e cancelamento imediato no trial', async () => {
    const { token, organizationId } = await makeProducer(`bill-trial-${suffix}@tz.test`, 'Produtor Trial');
    const plans = (await req('/plans')).json.data;
    const basic = plans.find((p: any) => p.slug === 'basico');
    const pro = plans.find((p: any) => p.slug === 'profissional');

    const current = await req(`/organizations/${organizationId}/billing`, { token });
    expect(current.status).toBe(200);
    expect(current.json.subscription).toBeNull();
    expect(current.json.effectivePlan.slug).toBe('gratuito');
    expect(current.json.fallbackFree).toBe(true);

    const subscribed = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST', token, body: { planId: basic.id },
    });
    expect(subscribed.status).toBe(201);
    expect(subscribed.json.subscription.status).toBe('TRIALING');
    expect(subscribed.json.invoice).toBeNull();

    const upgrade = await req(`/organizations/${organizationId}/billing/change-plan`, {
      method: 'POST', token, body: { planId: pro.id },
    });
    expect(upgrade.status).toBe(201);
    expect(upgrade.json.effective).toBe('immediate');
    expect(upgrade.json.subscription.plan.slug).toBe('profissional');
    expect(upgrade.json.invoice).toBeNull();

    const downgrade = await req(`/organizations/${organizationId}/billing/change-plan`, {
      method: 'POST', token, body: { planId: basic.id },
    });
    expect(downgrade.json.effective).toBe('period_end');
    expect(downgrade.json.subscription.pendingPlan.slug).toBe('basico');
    expect(downgrade.json.subscription.plan.slug).toBe('profissional');

    const canceled = await req(`/organizations/${organizationId}/billing/cancel`, {
      method: 'POST', token, body: {},
    });
    expect(canceled.json.effective).toBe('immediate');
    expect(canceled.json.subscription.status).toBe('CANCELED');
    const after = await req(`/organizations/${organizationId}/billing`, { token });
    expect(after.json.effectivePlan.slug).toBe('gratuito');
  }, 60000);

  it('fatura nasce PENDING, limite bloqueia, confirmação no backend ativa, proration e ciclo', async () => {
    const admin = await makeAdmin(`bill-admin2-${suffix}@tz.test`);
    const mkPlan = async (slug: string, price: number) => {
      const res = await req('/admin/billing/plans', {
        method: 'POST', token: admin,
        body: {
          name: slug, slug: `${slug}-${suffix}`, priceMonthlyCents: price,
          maxProducts: 1, trialDays: 0, isPublic: false, sortOrder: 60,
        },
      });
      expect(res.status).toBe(201);
      return res.json;
    };
    const planA = await mkPlan('pago-a', 5000);
    const planB = await mkPlan('pago-b', 9000);

    const { token, organizationId } = await makeProducer(`bill-paid-${suffix}@tz.test`, 'Produtor Pago');
    const subscribed = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST', token, body: { planId: planA.id },
    });
    expect(subscribed.status).toBe(201);
    expect(subscribed.json.subscription.status).toBe('PAST_DUE');
    expect(subscribed.json.invoice.status).toBe('PENDING');
    expect(subscribed.json.invoice.amountCents).toBe(5000);
    const invoiceId = subscribed.json.invoice.id;

    // Limite do plano (1 produto) aplicado no backend já na carência.
    const first = await req('/products', {
      method: 'POST', token,
      body: { name: 'Produto Um', slug: `bill-um-${suffix}`, description: 'Produto de teste de limite.', category: 'Teste', type: 'FILE' },
    });
    expect(first.status).toBe(201);
    const second = await req('/products', {
      method: 'POST', token,
      body: { name: 'Produto Dois', slug: `bill-dois-${suffix}`, description: 'Produto de teste de limite.', category: 'Teste', type: 'FILE' },
    });
    expect(second.status).toBe(403);
    expect(second.json.message).toContain('Limite do plano');

    // Confirmação via provider mock (ambiente de teste) no backend.
    const confirmed = await req(
      `/organizations/${organizationId}/billing/invoices/${invoiceId}/confirm-payment`,
      { method: 'POST', token, body: {} },
    );
    expect(confirmed.status).toBe(201);
    expect(confirmed.json.invoice.status).toBe('PAID');
    const active = await req(`/organizations/${organizationId}/billing`, { token });
    expect(active.json.subscription.status).toBe('ACTIVE');

    // Upgrade imediato gera fatura de proration proporcional.
    const upgrade = await req(`/organizations/${organizationId}/billing/change-plan`, {
      method: 'POST', token, body: { planId: planB.id },
    });
    expect(upgrade.json.effective).toBe('immediate');
    expect(upgrade.json.invoice.kind).toBe('PRORATION');
    expect(upgrade.json.invoice.status).toBe('PENDING');
    expect(upgrade.json.invoice.amountCents).toBeGreaterThan(0);
    expect(upgrade.json.invoice.amountCents).toBeLessThanOrEqual(4000);

    // Cancelamento no fim do ciclo + reativação + cancelamento de novo.
    const canceled = await req(`/organizations/${organizationId}/billing/cancel`, {
      method: 'POST', token, body: {},
    });
    expect(canceled.json.effective).toBe('period_end');
    expect(canceled.json.subscription.cancelAtPeriodEnd).toBe(true);
    const reactivated = await req(`/organizations/${organizationId}/billing/reactivate`, {
      method: 'POST', token, body: {},
    });
    expect(reactivated.json.subscription.cancelAtPeriodEnd).toBe(false);
    await req(`/organizations/${organizationId}/billing/cancel`, { method: 'POST', token, body: {} });

    // Fim do ciclo: job aplica o cancelamento.
    await prisma.subscription.update({
      where: { organizationId },
      data: { currentPeriodEnd: new Date(Date.now() - 60000) },
    });
    const cycle = await req('/admin/billing/run-cycle', { method: 'POST', token: admin, body: {} });
    expect(cycle.status).toBe(201);
    const after = await req(`/organizations/${organizationId}/billing`, { token });
    expect(after.json.subscription.status).toBe('CANCELED');
    expect(after.json.effectivePlan.slug).toBe('gratuito');

    const invoices = await req(`/organizations/${organizationId}/billing/invoices`, { token });
    expect(invoices.json.meta.total).toBeGreaterThanOrEqual(2);
  }, 60000);

  it('isolamento: outra organização recebe 404 e MEMBER não gerencia assinatura', async () => {
    const owner = await makeProducer(`bill-owner-${suffix}@tz.test`, 'Dono Billing');
    const outsider = await makeProducer(`bill-out-${suffix}@tz.test`, 'Fora Billing');
    const plans = (await req('/plans')).json.data;
    const basic = plans.find((p: any) => p.slug === 'basico');

    for (const [method, path, body] of [
      ['GET', `/organizations/${owner.organizationId}/billing`, undefined],
      ['POST', `/organizations/${owner.organizationId}/billing/subscribe`, { planId: basic.id }],
      ['GET', `/organizations/${owner.organizationId}/billing/invoices`, undefined],
    ] as const) {
      const res = await req(path, { method, token: outsider.token, body });
      expect(res.status).toBe(404);
    }

    const memberEmail = `bill-member-${suffix}@tz.test`;
    const memberToken = await register(memberEmail, 'Membro Billing');
    const member = await prisma.user.findUnique({ where: { email: memberEmail } });
    await prisma.membership.create({
      data: { organizationId: owner.organizationId, userId: member!.id, role: 'MEMBER' },
    });
    const read = await req(`/organizations/${owner.organizationId}/billing`, { token: memberToken });
    expect(read.status).toBe(200);
    expect(read.json.myRole).toBe('MEMBER');
    const write = await req(`/organizations/${owner.organizationId}/billing/subscribe`, {
      method: 'POST', token: memberToken, body: { planId: basic.id },
    });
    expect(write.status).toBe(403);
  }, 60000);

  it('dunning: carência vencida expira, fatura falha e limites voltam ao gratuito', async () => {
    const admin = await makeAdmin(`bill-admin3-${suffix}@tz.test`);
    const plan = await req('/admin/billing/plans', {
      method: 'POST', token: admin,
      body: {
        name: 'Sem Trial', slug: `sem-trial-${suffix}`, priceMonthlyCents: 7000,
        trialDays: 0, isPublic: false, sortOrder: 61,
      },
    });
    const { token, organizationId } = await makeProducer(`bill-dunning-${suffix}@tz.test`, 'Produtor Dunning');
    const subscribed = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST', token, body: { planId: plan.json.id },
    });
    expect(subscribed.json.subscription.status).toBe('PAST_DUE');

    await prisma.subscription.update({
      where: { organizationId },
      data: { graceEndsAt: new Date(Date.now() - 60000) },
    });
    await req('/admin/billing/run-cycle', { method: 'POST', token: admin, body: {} });

    const after = await req(`/organizations/${organizationId}/billing`, { token });
    expect(after.json.subscription.status).toBe('EXPIRED');
    expect(after.json.effectivePlan.slug).toBe('gratuito');
    const invoices = await req(`/organizations/${organizationId}/billing/invoices`, { token });
    expect(invoices.json.data[0].status).toBe('FAILED');
    const emails = await prisma.emailOutbox.count({
      where: { dedupeKey: { startsWith: 'billing-expired:' } },
    });
    expect(emails).toBeGreaterThan(0);
  }, 60000);

  it('fim do trial gera fatura de renovação e pagamento ativa o ciclo', async () => {
    const admin = await makeAdmin(`bill-admin4-${suffix}@tz.test`);
    const plans = (await req('/plans')).json.data;
    const basic = plans.find((p: any) => p.slug === 'basico');
    const { token, organizationId } = await makeProducer(`bill-convert-${suffix}@tz.test`, 'Produtor Conversão');
    const subscribed = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST', token, body: { planId: basic.id },
    });
    expect(subscribed.json.subscription.status).toBe('TRIALING');

    const past = new Date(Date.now() - 60000);
    await prisma.subscription.update({
      where: { organizationId },
      data: { trialEndsAt: past, currentPeriodEnd: past },
    });
    await req('/admin/billing/run-cycle', { method: 'POST', token: admin, body: {} });

    const due = await req(`/organizations/${organizationId}/billing`, { token });
    expect(due.json.subscription.status).toBe('PAST_DUE');
    const invoices = await req(`/organizations/${organizationId}/billing/invoices`, { token });
    expect(invoices.json.data).toHaveLength(1);
    expect(invoices.json.data[0].kind).toBe('RENEWAL');
    expect(invoices.json.data[0].amountCents).toBe(basic.priceMonthlyCents);
    expect(invoices.json.data[0].status).toBe('PENDING');

    const confirmed = await req(
      `/admin/billing/invoices/${invoices.json.data[0].id}/confirm-payment`,
      { method: 'POST', token: admin, body: {} },
    );
    expect(confirmed.json.invoice.status).toBe('PAID');
    const active = await req(`/organizations/${organizationId}/billing`, { token });
    expect(active.json.subscription.status).toBe('ACTIVE');
    expect(active.json.effectivePlan.slug).toBe('basico');
  }, 60000);
});
