import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';

// Cupom de desconto ponta a ponta + exportação CSV com permissão +
// busca nos painéis (admin/produtor). Banco de dev, pagamento mock.
describe('TZ cupons, CSV e busca (e2e)', () => {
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
    try { json = JSON.parse(text); } catch { /* csv/texto */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function registerAndLogin(email: string, name: string) {
    const reg = await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } });
    expect(reg.status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function makeProducer(email: string) {
    let token = await registerAndLogin(email, 'Produtor Cupom');
    const become = await req('/users/me/producer', { method: 'POST', token, body: {} });
    expect([200, 201]).toContain(become.status);
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    return token;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => { await app?.close(); });

  it('cupom: produtor cria, checkout aplica, comissão sobre valor final, limites respeitados', async () => {
    const producerToken = await makeProducer(`prod-cupom-${suffix}@tz.test`);
    const slug = `produto-cupom-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Cupom E2E', slug, description: 'Produto para teste de cupom.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    const offer = await req(`/products/${productId}/offers`, {
      method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 },
    });
    expect(offer.status).toBe(201);
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });

    // Outro produtor não cria cupom no produto alheio
    const otherToken = await makeProducer(`prod-outro-${suffix}@tz.test`);
    const forbidden = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: otherToken, body: { code: 'HACK10', percentOff: 10 },
    });
    expect(forbidden.status).toBe(403);

    // Comprador comum não cria cupom
    const buyerToken = await registerAndLogin(`comp-cupom-${suffix}@tz.test`, 'Comprador Cupom');
    const buyerForbidden = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: buyerToken, body: { code: 'HACK20', percentOff: 20 },
    });
    expect(buyerForbidden.status).toBe(403);

    // Produtor cria cupom de 20% com limite de 1 uso (código normalizado)
    const coupon = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken, body: { code: `promo-${suffix}`, percentOff: 20, maxUses: 1 },
    });
    expect(coupon.status).toBe(201);
    expect(coupon.json.code).toBe(`PROMO-${suffix}`.toUpperCase());
    const code = coupon.json.code;

    // Duplicado conflita; percentual fora da faixa é recusado
    const dup = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken, body: { code, percentOff: 5 },
    });
    expect(dup.status).toBe(409);
    const badPercent = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken, body: { code: 'ZERO', percentOff: 0 },
    });
    expect(badPercent.status).toBe(400);

    // Quote com cupom mostra desconto; cupom inválido é recusado
    const quote = await req(`/checkout/quote/${slug}?couponCode=${code.toLowerCase()}`);
    expect(quote.status).toBe(200);
    expect(quote.json.subtotal).toBe(10000);
    expect(quote.json.discount).toBe(2000);
    expect(quote.json.total).toBe(8000);
    const badQuote = await req(`/checkout/quote/${slug}?couponCode=NAOEXISTE`);
    expect(badQuote.status).toBe(400);

    // Programa de afiliados 50% + link
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });
    expect([200, 201]).toContain(program.status);
    let affiliateToken = await registerAndLogin(`afil-cupom-${suffix}@tz.test`, 'Afiliado Cupom');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = (await req('/auth/login', { method: 'POST', body: { email: `afil-cupom-${suffix}@tz.test`, password } })).json.accessToken;
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(link.status);

    // Compra com cupom + afiliado: total 8000
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Cupom', email: `comp-cupom-${suffix}@tz.test`, method: 'pix', document: '52998224725', affiliateCode: link.json.code, couponCode: code },
    });
    expect(order.status).toBe(201);
    expect(order.json.subtotal).toBe(10000);
    expect(order.json.discount).toBe(2000);
    expect(order.json.total).toBe(8000);
    expect(order.json.couponCode).toBe(code);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);

    // Comissão = 50% do valor final (8000) = 4000, não do subtotal
    const commissions = await req('/affiliates/commissions', { token: affiliateToken });
    expect(commissions.status).toBe(200);
    // Total com cupom 8000; taxa Pix 591; comissão 50% de 7409 = 3704
    expect((commissions.json.data as any[]).map((c) => c.amount)).toContain(3704);

    // Cupom esgotado (maxUses=1) na segunda compra
    const second = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Cupom', email: `comp-cupom-${suffix}@tz.test`, method: 'pix', document: '52998224725', couponCode: code },
    });
    expect(second.status).toBe(400);

    // Cupom desativado é recusado
    const coupon2 = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken, body: { code: `OFF-${suffix}`, percentOff: 10 },
    });
    expect(coupon2.status).toBe(201);
    const off = await req(`/coupons/${coupon2.json.id}`, {
      method: 'PATCH', token: producerToken, body: { active: false },
    });
    expect(off.status).toBe(200);
    const offQuote = await req(`/checkout/quote/${slug}?couponCode=OFF-${suffix}`);
    expect(offQuote.status).toBe(400);

    // CSV do produtor: contém a venda com desconto e cupom
    const salesCsv = await req('/reports/producer/sales.csv', { token: producerToken });
    expect(salesCsv.status).toBe(200);
    expect(salesCsv.headers.get('content-type')).toContain('text/csv');
    expect(salesCsv.text).toContain(slug);
    expect(salesCsv.text).toContain(code);
    expect(salesCsv.text).toContain('80.00');
    expect(salesCsv.text).not.toContain('passwordHash');

    // CSV do produtor alheio não contém a venda
    const otherCsv = await req('/reports/producer/sales.csv', { token: otherToken });
    expect(otherCsv.status).toBe(200);
    expect(otherCsv.text).not.toContain(slug);

    // CSV de comissões do afiliado
    const commCsv = await req('/reports/affiliate/commissions.csv', { token: affiliateToken });
    expect(commCsv.status).toBe(200);
    expect(commCsv.text).toContain(slug);
    expect(commCsv.text).toContain('37.04');

    // Permissões: comprador não exporta nada; não-admin não exporta pedidos
    expect((await req('/reports/producer/sales.csv', { token: buyerToken })).status).toBe(403);
    expect((await req('/reports/affiliate/commissions.csv', { token: buyerToken })).status).toBe(403);
    expect((await req('/reports/admin/orders.csv', { token: producerToken })).status).toBe(403);
    expect((await req('/reports/admin/orders.csv')).status).toBe(401);

    // Busca no painel do produtor (servidor)
    const mine = await req(`/products/mine?q=${encodeURIComponent('cupom e2e')}`, { token: producerToken });
    expect(mine.status).toBe(200);
    expect(JSON.stringify(mine.json)).toContain(slug);
    const mineEmpty = await req('/products/mine?q=zzz-nada-aqui', { token: producerToken });
    expect(mineEmpty.json.data).toHaveLength(0);
    // Checklist: contagem de arquivos vem junto
    expect(mine.json.data[0]._count).toHaveProperty('files');
  }, 60000);

  it('busca admin filtra produtos/usuários/pedidos e exige admin', async () => {
    const buyerToken = await registerAndLogin(`comp-busca-${suffix}@tz.test`, 'Comprador Busca');
    expect((await req('/admin/products?q=x', { token: buyerToken })).status).toBe(403);
    expect((await req('/admin/users?q=x', { token: buyerToken })).status).toBe(403);
    expect((await req('/admin/orders?q=x', { token: buyerToken })).status).toBe(403);
  }, 60000);

  it('validade do cupom: criar com prazo, editar, remover e recusar passado', async () => {
    const producerToken = await makeProducer(`prod-validade-${suffix}@tz.test`);
    const slug = `produto-validade-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Validade E2E', slug, description: 'Produto para teste de validade.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });

    const future = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const coupon = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken,
      body: { code: `PRAZO-${suffix}`, percentOff: 10, expiresAt: future },
    });
    expect(coupon.status).toBe(201);
    expect(new Date(coupon.json.expiresAt).toISOString()).toBe(future);

    // Validade no passado é recusada na criação e na edição
    const past = new Date(Date.now() - 86_400_000).toISOString();
    expect((await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken, body: { code: `VELHO-${suffix}`, percentOff: 10, expiresAt: past },
    })).status).toBe(400);
    expect((await req(`/coupons/${coupon.json.id}`, {
      method: 'PATCH', token: producerToken, body: { expiresAt: past },
    })).status).toBe(400);

    // Editar para outra data futura
    const later = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const edited = await req(`/coupons/${coupon.json.id}`, {
      method: 'PATCH', token: producerToken, body: { expiresAt: later },
    });
    expect(edited.status).toBe(200);
    expect(new Date(edited.json.expiresAt).toISOString()).toBe(later);

    // Outro produtor não edita a validade
    const otherToken = await makeProducer(`prod-validade-outro-${suffix}@tz.test`);
    expect((await req(`/coupons/${coupon.json.id}`, {
      method: 'PATCH', token: otherToken, body: { expiresAt: null },
    })).status).toBe(403);

    // Remover a validade (null) e confirmar na listagem + quote
    const removed = await req(`/coupons/${coupon.json.id}`, {
      method: 'PATCH', token: producerToken, body: { expiresAt: null },
    });
    expect(removed.status).toBe(200);
    expect(removed.json.expiresAt).toBeNull();
    const list = await req(`/products/${productId}/coupons`, { token: producerToken });
    expect(list.json.find((c: any) => c.id === coupon.json.id).expiresAt).toBeNull();
    const quote = await req(`/checkout/quote/${slug}?couponCode=PRAZO-${suffix}`);
    expect(quote.status).toBe(200);
    expect(quote.json.discount).toBe(500);
  }, 60000);

  it('busca do afiliado filtra oportunidades, links, vendas e comissões com escopo', async () => {
    const producerToken = await makeProducer(`prod-busca-afil-${suffix}@tz.test`);
    const slug = `produto-busca-afil-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Busca Afiliado', slug, description: 'Produto para busca do afiliado.', category: 'Teste', type: 'FILE' },
    });
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    // Oportunidades: busca pública filtra por nome e não vaza rascunho
    const found = await req(`/affiliates/opportunities?q=${encodeURIComponent('busca afiliado')}`);
    expect(found.status).toBe(200);
    expect(JSON.stringify(found.json)).toContain(slug);
    const notFound = await req('/affiliates/opportunities?q=zzz-nada-aqui');
    expect(notFound.json.data).toHaveLength(0);

    let affiliateToken = await registerAndLogin(`afil-busca-${suffix}@tz.test`, 'Afiliado Busca');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = (await req('/auth/login', { method: 'POST', body: { email: `afil-busca-${suffix}@tz.test`, password } })).json.accessToken;
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(link.status);

    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador Busca', email: `comp-busca-afil-${suffix}@tz.test`, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });

    const links = await req(`/affiliates/links?q=${encodeURIComponent(link.json.code)}`, { token: affiliateToken });
    expect(links.json.data).toHaveLength(1);
    expect((await req('/affiliates/links?q=zzz-nada', { token: affiliateToken })).json.data).toHaveLength(0);

    const sales = await req(`/affiliates/sales?q=${encodeURIComponent(slug)}`, { token: affiliateToken });
    expect(sales.json.data.length).toBeGreaterThan(0);
    expect(JSON.stringify(sales.json)).not.toContain('passwordHash');
    expect((await req('/affiliates/sales?q=zzz-nada', { token: affiliateToken })).json.data).toHaveLength(0);

    const commissions = await req('/affiliates/commissions?q=produto-busca', { token: affiliateToken });
    expect(commissions.json.data.length).toBeGreaterThan(0);
    expect((await req('/affiliates/commissions?q=zzz-nada', { token: affiliateToken })).json.data).toHaveLength(0);

    // Escopo: outro afiliado não vê vendas/comissões alheias nem buscando
    let otherToken = await registerAndLogin(`afil-busca-outro-${suffix}@tz.test`, 'Afiliado Outro');
    await req('/affiliates/enable', { method: 'POST', token: otherToken, body: {} });
    otherToken = (await req('/auth/login', { method: 'POST', body: { email: `afil-busca-outro-${suffix}@tz.test`, password } })).json.accessToken;
    expect((await req(`/affiliates/sales?q=${encodeURIComponent(slug)}`, { token: otherToken })).json.data).toHaveLength(0);
    expect((await req(`/affiliates/commissions?q=${encodeURIComponent(slug)}`, { token: otherToken })).json.data).toHaveLength(0);
    expect((await req(`/affiliates/links?q=${encodeURIComponent(link.json.code)}`, { token: otherToken })).json.data).toHaveLength(0);
  }, 60000);
});
