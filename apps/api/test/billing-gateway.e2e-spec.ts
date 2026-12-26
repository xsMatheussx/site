import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { createHmac } from 'crypto';
import { createServer, Server } from 'http';
import { AppModule } from '../src/app.module';
import { PagarmeRecurringProvider } from '../src/modules/billing/pagarme-recurring.provider';

// Fase 2: recorrência no gateway com stub HTTP local (sem credencial
// real). Assinatura criada no gateway NÃO confirma pagamento: fatura
// só vira PAID pelo webhook assinado, idempotente.
describe('Billing gateway recorrente (e2e, stub)', () => {
  let app: INestApplication;
  let base: string;
  let stub: Server;
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  const webhookSecret = 'whsec_stub_teste';
  const calls: string[] = [];
  let subCounter = 0;
  const savedEnv = { ...process.env };

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.rawBody ?? (opts.body ? JSON.stringify(opts.body) : undefined),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text };
  }

  function sign(body: string) {
    return 'sha1=' + createHmac('sha1', webhookSecret).update(body).digest('hex');
  }

  async function webhook(payload: any, signature?: string) {
    const raw = JSON.stringify(payload);
    return req('/billing/webhook/pagarme', {
      method: 'POST',
      rawBody: raw,
      headers: { 'x-hub-signature': signature ?? sign(raw) },
    });
  }

  async function makeProducer(email: string) {
    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name: 'Produtor Gateway', password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    let token = login.json.accessToken as string;
    await req('/users/me/producer', { method: 'POST', token, body: {} });
    const relogin = await req('/auth/login', { method: 'POST', body: { email, password } });
    token = relogin.json.accessToken;
    const orgs = await req('/organizations', { token });
    return { token, organizationId: orgs.json.data[0].id as string };
  }

  beforeAll(async () => {
    stub = createServer((rq, rs) => {
      rq.on('data', () => undefined);
      rq.on('end', () => {
        calls.push(`${rq.method} ${rq.url}`);
        const json = (code: number, obj: any) => {
          rs.writeHead(code, { 'content-type': 'application/json' });
          rs.end(JSON.stringify(obj));
        };
        if (rq.url === '/customers') return json(201, { id: `cus_stub_${suffix}` });
        if (rq.url === '/plans') return json(201, { id: `plan_stub_${suffix}` });
        if (rq.url === '/subscriptions' && rq.method === 'POST') {
          subCounter++;
          return json(201, {
            id: `sub_stub_${suffix}_${subCounter}`,
            status: 'active',
            current_invoice: { id: `inv_stub_${suffix}_${subCounter}` },
          });
        }
        if (rq.url?.startsWith('/subscriptions/') && rq.method === 'PATCH') {
          return json(200, { id: rq.url.split('/')[2], status: 'active' });
        }
        if (rq.url?.startsWith('/subscriptions/') && rq.method === 'DELETE') {
          return json(200, { id: rq.url.split('/')[2], status: 'canceled' });
        }
        if (rq.url === '/orders') {
          return json(201, { id: 'or_stub', charges: [{ id: `ch_stub_${suffix}`, status: 'pending', last_transaction: { url: 'https://stub.local/boleto' } }] });
        }
        return json(404, { message: 'stub: rota desconhecida' });
      });
    });
    await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
    const port = (stub.address() as any).port;

    process.env.PAYMENT_PROVIDER = 'pagarme';
    process.env.PAGARME_SECRET_KEY = 'sk_test_stub';
    process.env.PAGARME_WEBHOOK_SECRET = webhookSecret;
    process.env.PAGARME_API_BASE_URL = `http://127.0.0.1:${port}`;

    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    stub?.close();
    await prisma.$disconnect();
    // Restaura o ambiente: runInBand compartilha processo entre suítes
    // e PAYMENT_PROVIDER=pagarme vazando quebra checkout/billing alheios.
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
  }, 60000);

  async function makePlan() {
    const adminEmail = `gw-admin-${suffix}@tz.test`;
    await req('/auth/register', {
      method: 'POST',
      body: { email: adminEmail, name: 'Admin GW', password, acceptedTerms: true },
    }).catch(() => undefined);
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } }).catch(() => undefined);
    const login = await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } });
    const created = await req('/admin/billing/plans', {
      method: 'POST',
      token: login.json.accessToken,
      body: {
        name: 'Plano Gateway', slug: `gateway-${suffix}`,
        priceMonthlyCents: 4990, trialDays: 0, sortOrder: 60,
      },
    });
    expect(created.status).toBe(201);
    const status = await req('/admin/billing/gateway-status', { token: login.json.accessToken });
    expect(status.json.configured).toBe(true);
    expect(status.json.mode).toBe('stub');
    return created.json;
  }

  it('subscribe sincroniza no gateway mas fatura só paga via webhook assinado e idempotente', async () => {
    const plan = await makePlan();
    const { token, organizationId } = await makeProducer(`gw-sub-${suffix}@tz.test`);
    const sub = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST',
      token,
      body: { planId: plan.id, paymentMethod: 'credit_card', cardToken: 'tok_stub_123' },
    });
    expect(sub.status).toBe(201);
    expect(sub.json.gateway.synced).toBe(true);
    expect(sub.json.subscription.providerSubscriptionId).toContain('sub_stub_');
    // Criar assinatura no gateway NÃO confirma pagamento.
    expect(sub.json.invoice.status).toBe('PENDING');
    expect(calls).toEqual(expect.arrayContaining(['POST /customers', 'POST /plans', 'POST /subscriptions']));

    const invoiceId = sub.json.invoice.id;
    const payload = {
      id: `evt_paid_${suffix}`,
      type: 'charge.paid',
      data: {
        charge: { id: `ch_paid_${suffix}`, status: 'paid' },
        invoice: { id: sub.json.invoice.providerInvoiceId ?? `inv_stub_${suffix}_1`, status: 'paid' },
        subscription: { id: sub.json.subscription.providerSubscriptionId },
        metadata: { invoiceId },
      },
    };
    const bad = await webhook(payload, 'sha1=assinatura-errada');
    expect(bad.status).toBe(400);

    const ok = await webhook(payload);
    expect(ok.status).toBe(201);
    expect(ok.json.action).toBe('invoice_paid');
    const paid = await prisma.subscriptionInvoice.findUnique({ where: { id: invoiceId } });
    expect(paid?.status).toBe('PAID');
    const current = await req(`/organizations/${organizationId}/billing`, { token });
    expect(current.json.subscription.status).toBe('ACTIVE');
    expect(current.json.gateway.configured).toBe(true);

    const duplicate = await webhook(payload);
    expect(duplicate.json.duplicate).toBe(true);
  }, 60000);

  it('falha de cobrança entra em dunning e cancelamento do gateway cancela local', async () => {
    const plans = (await req('/plans')).json.data;
    const plan = plans.find((p: any) => p.slug === `gateway-${suffix}`);
    const { token, organizationId } = await makeProducer(`gw-fail-${suffix}@tz.test`);
    const sub = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST',
      token,
      body: { planId: plan.id, paymentMethod: 'boleto' },
    });
    expect(sub.status).toBe(201);
    expect(sub.json.gateway.synced).toBe(true);

    const failed = await webhook({
      id: `evt_fail_${suffix}`,
      type: 'charge.payment_failed',
      data: {
        charge: { id: `ch_fail_${suffix}`, status: 'failed' },
        subscription: { id: sub.json.subscription.providerSubscriptionId },
        metadata: { invoiceId: sub.json.invoice.id },
      },
    });
    expect(failed.json.action).toBe('invoice_failed');
    const afterFail = await prisma.subscription.findUnique({ where: { organizationId } });
    expect(afterFail?.status).toBe('PAST_DUE');
    expect(afterFail?.graceEndsAt).toBeTruthy();

    const canceled = await webhook({
      id: `evt_cancel_${suffix}`,
      type: 'subscription.canceled',
      data: { subscription: { id: sub.json.subscription.providerSubscriptionId, status: 'canceled' } },
    });
    expect(canceled.json.action).toBe('subscription_canceled');
    const afterCancel = await prisma.subscription.findUnique({ where: { organizationId } });
    expect(afterCancel?.status).toBe('CANCELED');
  }, 60000);

  it('sem token de cartão não finge sincronização; sem config o status é manual', async () => {
    const plans = (await req('/plans')).json.data;
    const plan = plans.find((p: any) => p.slug === `gateway-${suffix}`);
    const { token, organizationId } = await makeProducer(`gw-notoken-${suffix}@tz.test`);
    const sub = await req(`/organizations/${organizationId}/billing/subscribe`, {
      method: 'POST',
      token,
      body: { planId: plan.id, paymentMethod: 'credit_card' },
    });
    expect(sub.status).toBe(201);
    expect(sub.json.gateway.synced).toBe(false);
    expect(sub.json.invoice.status).toBe('PENDING');

    const unconfigured = new PagarmeRecurringProvider({
      get: (key: string) => (key === 'PAYMENT_PROVIDER' ? 'mock' : undefined),
    } as any);
    expect(unconfigured.status().configured).toBe(false);
    expect(unconfigured.status().mode).toBe('disabled');
    expect(unconfigured.verifyWebhook(Buffer.from('{}'), 'sha1=x')).toBe(false);
  }, 60000);
});
