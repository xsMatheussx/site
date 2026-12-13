import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Convidado→conta, permissões por papel e refund (provider mock).
process.env.EXPOSE_DEV_TOKENS = 'true';

describe('TZ convidado/permissões/refund (e2e)', () => {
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
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const email = `prod2-${suffix}@tz.test`;
    let token = await registerAndLogin(email, 'Produtor Dois');
    await req('/users/me/producer', { method: 'POST', token, body: {} });
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    slug = `perm-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token,
      body: { name: 'Produto Permissões', slug, description: 'Produto para testes de permissão e refund.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    expect((await req(`/products/${productId}/offers`, { method: 'POST', token, body: { name: 'Oferta', price: 20000 } })).status).toBe(201);
    expect((await req(`/products/${productId}`, { method: 'PATCH', token, body: { status: 'PUBLISHED' } })).status).toBe(200);
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('permissões: comprador comum não cria produto nem acessa admin/finance', async () => {
    const buyer = await registerAndLogin(`buyer2-${suffix}@tz.test`, 'Comprador Dois');
    const create = await req('/products', {
      method: 'POST', token: buyer,
      body: { name: 'Não Pode', slug: `nao-pode-${suffix}`, description: 'Tentativa sem papel de produtor.', category: 'Teste', type: 'FILE' },
    });
    expect(create.status).toBe(403);
    expect((await req('/admin/refunds', { token: buyer })).status).toBe(403);
    expect((await req('/finance/entries', { token: buyer })).status).toBe(403);
    expect((await req('/products/mine', { token: buyer })).status).toBe(403);
    // Sem token: rotas protegidas são 401, marketplace continua público
    expect((await req('/delivery/mine')).status).toBe(401);
    expect((await req('/products')).status).toBe(200);
  });

  it('permissões: outro produtor não gerencia produto alheio', async () => {
    const email = `prod3-${suffix}@tz.test`;
    let other = await registerAndLogin(email, 'Produtor Três');
    await req('/users/me/producer', { method: 'POST', token: other, body: {} });
    other = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    expect((await req(`/products/${productId}`, { token: other })).status).toBe(403);
    expect((await req(`/products/${productId}`, { method: 'PATCH', token: other, body: { status: 'ARCHIVED' } })).status).toBe(403);
    expect((await req(`/products/${productId}/archive`, { method: 'POST', token: other, body: {} })).status).toBe(403);
  });

  it('convidado compra e, ao criar conta e verificar o e-mail, vê na biblioteca', async () => {
    const guestEmail = `convidado-${suffix}@tz.test`;
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Convidado Teste', email: guestEmail, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);

    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email: guestEmail, name: 'Convidado Teste', password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    const token = (await req('/auth/login', { method: 'POST', body: { email: guestEmail, password } })).json.accessToken;
    // Sem verificar o e-mail, a compra de convidado NÃO é vinculada
    // (senão qualquer um herdaria a biblioteca alheia).
    const beforeVerify = await req('/delivery/mine', { token });
    expect(JSON.stringify(beforeVerify.json)).not.toContain(slug);
    expect(reg.json.verificationToken).toBeTruthy();
    expect((await req('/account/verify-email', {
      method: 'POST', body: { token: reg.json.verificationToken },
    })).status).toBeLessThan(300);
    const library = await req('/delivery/mine', { token });
    expect(library.status).toBe(200);
    expect(JSON.stringify(library.json)).toContain(slug);
  });

  it('refund mock por admin revoga acesso e marca pedido/pagamento', async () => {
    const buyerEmail = `refund-${suffix}@tz.test`;
    const buyer = await registerAndLogin(buyerEmail, 'Comprador Refund');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyer,
      body: { slug, name: 'Comprador Refund', email: buyerEmail, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);
    await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect(JSON.stringify((await req('/delivery/mine', { token: buyer })).json)).toContain(slug);

    const payment = await prisma.payment.findFirst({ where: { orderId: order.json.orderId } });
    expect(payment).toBeTruthy();

    // Comprador não pode reembolsar; admin (promovido direto no banco de teste) pode.
    expect((await req(`/finance/payments/${payment!.id}/refund`, { method: 'POST', token: buyer, body: {} })).status).toBe(403);
    const adminEmail = `admin-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Teste');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    const admin = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;

    const refund = await req(`/finance/payments/${payment!.id}/refund`, {
      method: 'POST', token: admin, body: { reason: 'teste e2e' },
    });
    expect([200, 201]).toContain(refund.status);

    const after = await prisma.payment.findUnique({ where: { id: payment!.id }, include: { order: true, refunds: true } });
    expect(after?.status).toBe('REFUNDED');
    expect(after?.order.status).toBe('REFUNDED');
    expect(after?.refunds.length).toBe(1);
    const accesses = await prisma.access.findMany({ where: { orderId: order.json.orderId } });
    expect(accesses.every((a) => a.status === 'REVOKED')).toBe(true);
  });
});
