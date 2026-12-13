import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Webhook de refund/chargeback (provider mock, assinatura sempre aceita)
// e expiração de acesso (Access.expiresAt).
describe('TZ webhook refund/chargeback + expiração (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let slug: string;
  let productId: string;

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
    expect(
      (await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status,
    ).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function buy(email: string, name: string) {
    const token = await registerAndLogin(email, name);
    const order = await req('/checkout/orders', {
      method: 'POST',
      token,
      body: { slug, name, email, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    const payment = await prisma.payment.findFirst({
      where: { orderId: order.json.orderId },
    });
    expect(payment?.status).toBe('PAID');
    expect(JSON.stringify((await req('/delivery/mine', { token })).json)).toContain(slug);
    return { token, orderId: order.json.orderId as string, payment: payment! };
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const email = `prod-wh-${suffix}@tz.test`;
    let token = await registerAndLogin(email, 'Produtor Webhook');
    await req('/users/me/producer', { method: 'POST', token, body: {} });
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json
      .accessToken;
    slug = `webhook-${suffix}`;
    const created = await req('/products', {
      method: 'POST',
      token,
      body: {
        name: 'Produto Webhook',
        slug,
        description: 'Produto para testes de webhook e expiração.',
        category: 'Teste',
        type: 'FILE',
      },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    expect(
      (await req(`/products/${productId}/offers`, {
        method: 'POST',
        token,
        body: { name: 'Oferta', price: 15000 },
      })).status,
    ).toBe(201);
    expect(
      (await req(`/products/${productId}`, {
        method: 'PATCH',
        token,
        body: { status: 'PUBLISHED' },
      })).status,
    ).toBe(200);
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });

  it('webhook refunded revoga acesso, marca pedido/pagamento e é idempotente', async () => {
    const { token, orderId, payment } = await buy(`wh-refund-${suffix}@tz.test`, 'Refund Webhook');
    const event = {
      id: `evt-refund-${suffix}`,
      type: 'charge.refunded',
      paymentId: payment.providerPaymentId,
      status: 'refunded',
    };
    const first = await req('/webhooks/mock', { method: 'POST', body: event });
    expect([200, 201]).toContain(first.status);
    expect(first.json.duplicate).toBe(false);

    const after = await prisma.payment.findUnique({
      where: { id: payment.id },
      include: { order: true },
    });
    expect(after?.status).toBe('REFUNDED');
    expect(after?.order.status).toBe('REFUNDED');
    const accesses = await prisma.access.findMany({ where: { orderId } });
    expect(accesses.length).toBeGreaterThan(0);
    expect(accesses.every((a) => a.status === 'REVOKED')).toBe(true);
    expect(JSON.stringify((await req('/delivery/mine', { token })).json)).not.toContain(slug);

    // Reenvio do mesmo evento não reprocessa.
    const again = await req('/webhooks/mock', { method: 'POST', body: event });
    expect([200, 201]).toContain(again.status);
    expect(again.json.duplicate).toBe(true);
  });

  it('webhook chargeback abre disputa, revoga acesso e marca CHARGEBACK', async () => {
    const { token, orderId, payment } = await buy(
      `wh-chargeback-${suffix}@tz.test`,
      'Chargeback Webhook',
    );
    const res = await req('/webhooks/mock', {
      method: 'POST',
      body: {
        id: `evt-chargeback-${suffix}`,
        type: 'charge.chargeback',
        paymentId: payment.providerPaymentId,
        status: 'chargedback',
      },
    });
    expect([200, 201]).toContain(res.status);

    const after = await prisma.payment.findUnique({
      where: { id: payment.id },
      include: { order: true, disputes: true },
    });
    expect(after?.status).toBe('CHARGEBACK');
    expect(after?.order.status).toBe('REFUNDED');
    expect(after?.disputes.length).toBe(1);
    expect(after?.disputes[0].status).toBe('OPEN');
    const accesses = await prisma.access.findMany({ where: { orderId } });
    expect(accesses.every((a) => a.status === 'REVOKED')).toBe(true);
    expect(JSON.stringify((await req('/delivery/mine', { token })).json)).not.toContain(slug);
  });

  it('acesso expirado some da biblioteca e download é negado; vitalício segue ok', async () => {
    const { token, orderId } = await buy(`expiry-${suffix}@tz.test`, 'Expiração Teste');
    const access = await prisma.access.findFirst({ where: { orderId } });
    expect(access).toBeTruthy();
    expect(access!.expiresAt).toBeNull();

    // Expira no passado: biblioteca não lista mais.
    await prisma.access.update({
      where: { id: access!.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(JSON.stringify((await req('/delivery/mine', { token })).json)).not.toContain(slug);
    const denied = await req(`/delivery/${access!.id}/files/qualquer`, { token });
    expect(denied.status).toBe(403);

    // Expiração futura volta a valer.
    await prisma.access.update({
      where: { id: access!.id },
      data: { expiresAt: new Date(Date.now() + 86_400_000) },
    });
    expect(JSON.stringify((await req('/delivery/mine', { token })).json)).toContain(slug);
  });
});
