import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Notificações internas: venda nova (produtor), comissão liberada
// (afiliado), saque aprovado/recusado/pago, suspensão/reativação,
// escopo por usuário e marcar lida/todas.
describe('TZ notificações internas (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;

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

  async function relogin(email: string) {
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    return relogin(email);
  }

  async function notifications(token: string, query = '') {
    const res = await req(`/notifications${query}`, { token });
    expect(res.status).toBe(200);
    return res.json.data as any[];
  }

  async function types(token: string) {
    return (await notifications(token, '?limit=50')).map((n) => n.type);
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-notif-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Notif');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });


  async function fillPayoutData(token: string) {
    const res = await req('/account/payout-data', {
      method: 'PATCH', token,
      body: {
        legalName: 'Pessoa Teste da Silva', document: '52998224725',
        birthDate: '1990-05-10', zipCode: '90010000', street: 'Rua Teste',
        addressNumber: '123', neighborhood: 'Centro', city: 'Porto Alegre',
        state: 'RS', pixKey: 'receber@pix.test',
      },
    });
    expect(res.status).toBe(200);
    expect(res.json.complete).toBe(true);
  }

  it('venda, comissão, saques e suspensão geram notificações escopadas', async () => {
    // Produtor + produto + programa 50%.
    const producerEmail = `prod-notif-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Notif');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `notif-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Notif', slug, description: 'Produto para teste de notificação.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    const affiliateEmail = `afil-notif-${suffix}@tz.test`;
    let affiliateToken = await registerAndLogin(affiliateEmail, 'Afiliado Notif');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });

    const buyerEmail = `comp-notif-${suffix}@tz.test`;
    const buyerToken = await registerAndLogin(buyerEmail, 'Comprador Notif');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Notif', email: buyerEmail, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    // Confirmar de novo não duplica a notificação de venda.
    await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });

    const producerNotifs = await notifications(producerToken);
    expect(producerNotifs.filter((n) => n.type === 'sale.created')).toHaveLength(1);
    expect(producerNotifs[0].link).toBe('/producer/orders');
    expect(producerNotifs[0].message).toContain('Produto Notif');
    expect(await types(affiliateToken)).not.toContain('sale.created');
    expect((await req('/notifications/unread-count', { token: producerToken })).json.count).toBe(1);

    // Comissão liberada após a garantia.
    const past = new Date(Date.now() - 30 * 86400000);
    await prisma.sale.updateMany({ where: { orderId: order.json.orderId }, data: { createdAt: past } });
    await prisma.commission.updateMany({ where: { orderId: order.json.orderId }, data: { availableAt: past } });
    expect((await req('/admin/commissions/release-due', { method: 'POST', token: adminToken, body: {} })).status).toBe(200);
    // Rodar de novo não duplica.
    await req('/admin/commissions/release-due', { method: 'POST', token: adminToken, body: {} });
    const affiliateNotifs = await notifications(affiliateToken);
    expect(affiliateNotifs.filter((n) => n.type === 'commission.available')).toHaveLength(1);

    // Saque do afiliado: recusado devolve e notifica; novo saque aprovado e pago notifica.
    const payout1 = await req('/affiliates/payouts', { method: 'POST', token: affiliateToken, body: { pixKey: 'afil@pix' } });
    expect(payout1.status).toBe(201);
    expect((await req(`/admin/payouts/${payout1.json.id}/reject`, {
      method: 'POST', token: adminToken, body: { reason: 'Chave Pix inválida' },
    })).status).toBe(200);
    const rejected = (await notifications(affiliateToken)).find((n) => n.type === 'payout.rejected');
    expect(rejected?.message).toContain('Chave Pix inválida');

    const payout2 = await req('/affiliates/payouts', { method: 'POST', token: affiliateToken, body: { pixKey: 'afil@pix' } });
    expect(payout2.status).toBe(201);
    expect((await req(`/admin/payouts/${payout2.json.id}/approve`, { method: 'POST', token: adminToken, body: {} })).status).toBe(200);
    expect((await req(`/admin/payouts/${payout2.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: {} })).status).toBe(200);
    const affiliateTypes = await types(affiliateToken);
    expect(affiliateTypes).toContain('payout.approved');
    expect(affiliateTypes).toContain('payout.paid');

    // Saque do produtor aprovado/pago notifica o produtor.
    const producerPayout = await req('/producer/payouts', { method: 'POST', token: producerToken, body: { pixKey: 'prod@pix' } });
    expect(producerPayout.status).toBe(201);
    await req(`/admin/payouts/${producerPayout.json.id}/approve`, { method: 'POST', token: adminToken, body: {} });
    await req(`/admin/payouts/${producerPayout.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: {} });
    const producerTypes = await types(producerToken);
    expect(producerTypes).toContain('payout.approved');
    expect(producerTypes).toContain('payout.paid');

    // Suspensão/reativação notificam o usuário (visível ao voltar).
    const buyer = await prisma.user.findUniqueOrThrow({ where: { email: buyerEmail } });
    expect((await req(`/admin/users/${buyer.id}/suspend`, {
      method: 'POST', token: adminToken, body: { reason: 'Teste de suspensão' },
    })).status).toBe(200);
    expect((await req(`/admin/users/${buyer.id}/reactivate`, { method: 'POST', token: adminToken, body: {} })).status).toBe(200);
    const buyerToken2 = await relogin(buyerEmail);
    const buyerTypes = await types(buyerToken2);
    expect(buyerTypes).toContain('account.suspended');
    expect(buyerTypes).toContain('account.reactivated');

    // Escopo: outro usuário não marca lida a notificação alheia (404).
    const producerNotif = (await notifications(producerToken))[0];
    expect((await req(`/notifications/${producerNotif.id}/read`, { method: 'PATCH', token: affiliateToken })).status).toBe(404);
    // Sem login, 401.
    expect((await req('/notifications')).status).toBe(401);

    // Marcar uma lida e depois todas.
    const before = (await req('/notifications/unread-count', { token: producerToken })).json.count;
    expect(before).toBeGreaterThan(1);
    const marked = await req(`/notifications/${producerNotif.id}/read`, { method: 'PATCH', token: producerToken });
    expect(marked.status).toBe(200);
    expect(marked.json.readAt).toBeTruthy();
    expect((await req('/notifications/unread-count', { token: producerToken })).json.count).toBe(before - 1);
    const unreadOnly = await notifications(producerToken, '?unread=true&limit=50');
    expect(unreadOnly.every((n) => !n.readAt)).toBe(true);
    const all = await req('/notifications/read-all', { method: 'POST', token: producerToken, body: {} });
    expect(all.status).toBe(201);
    expect((await req('/notifications/unread-count', { token: producerToken })).json.count).toBe(0);
  }, 120000);
});
