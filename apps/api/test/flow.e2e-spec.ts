import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';

// Fluxo crítico de ponta a ponta contra o banco de desenvolvimento
// (DATABASE_URL do .env) com pagamento mock. Dados únicos por execução.
describe('TZ fluxo crítico (e2e)', () => {
  let app: INestApplication;
  let base: string;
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

  async function registerAndLogin(email: string, name: string) {
    const reg = await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } });
    expect(reg.status).toBe(201);
    expect(JSON.stringify(reg.json)).not.toContain('passwordHash');
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => { await app?.close(); });

  it('auth: credencial errada é recusada e /me exige token', async () => {
    const bad = await req('/auth/login', { method: 'POST', body: { email: `ninguem-${suffix}@tz.test`, password } });
    expect(bad.status).toBe(401);
    const me = await req('/auth/me');
    expect(me.status).toBe(401);
  });

  it('produtor publica, afiliado divulga, comprador compra e recebe acesso + comissão', async () => {
    // Produtor
    let producerToken = await registerAndLogin(`produtor-${suffix}@tz.test`, 'Produtor Teste');
    const become = await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    expect([200, 201]).toContain(become.status);
    expect(JSON.stringify(become.json)).not.toContain('passwordHash');
    producerToken = (await req('/auth/login', { method: 'POST', body: { email: `produtor-${suffix}@tz.test`, password } })).json.accessToken;

    const slug = `produto-teste-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Teste E2E', slug, description: 'Produto criado pelo teste de fluxo crítico.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;

    const offer = await req(`/products/${productId}/offers`, {
      method: 'POST', token: producerToken, body: { name: 'Oferta única', price: 10000 },
    });
    expect(offer.status).toBe(201);

    const published = await req(`/products/${productId}`, {
      method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
    });
    expect(published.status).toBe(200);

    const list = await req('/products');
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.json)).toContain(slug);

    // Programa de afiliados (50%)
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });
    expect([200, 201]).toContain(program.status);

    // Afiliado
    let affiliateToken = await registerAndLogin(`afiliado-${suffix}@tz.test`, 'Afiliado Teste');
    const enable = await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(enable.status);
    affiliateToken = (await req('/auth/login', { method: 'POST', body: { email: `afiliado-${suffix}@tz.test`, password } })).json.accessToken;
    const apply = await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(apply.status);
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(link.status);
    const affiliateCode = link.json.code;
    expect(affiliateCode).toBeTruthy();

    // Comprador logado compra pelo link do afiliado
    const buyerToken = await registerAndLogin(`comprador-${suffix}@tz.test`, 'Comprador Teste');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Teste', email: `comprador-${suffix}@tz.test`, method: 'pix', document: '52998224725', affiliateCode },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    expect(JSON.stringify(confirm.json)).not.toContain('accessTokenHash');

    // Biblioteca do comprador contém a compra, sem hashes
    const library = await req('/delivery/mine', { token: buyerToken });
    expect(library.status).toBe(200);
    expect(JSON.stringify(library.json)).toContain(slug);
    expect(JSON.stringify(library.json)).not.toContain('accessTokenHash');
    expect(JSON.stringify(library.json)).not.toContain('passwordHash');

    // Taxa Pix: 4,9% + 199 = 689; comissão 50% do líquido 9311 = 4655
    const commissions = await req('/affiliates/commissions', { token: affiliateToken });
    expect(commissions.status).toBe(200);
    const amounts = (commissions.json.data as any[]).map((c) => c.amount);
    expect(amounts).toContain(4655);
  }, 60000);
});
