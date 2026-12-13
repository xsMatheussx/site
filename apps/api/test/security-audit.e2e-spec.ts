import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Correções da auditoria de rotas: confirm exige prova de posse,
// grant não rotaciona/reativa, guest só vincula com e-mail verificado,
// link de afiliado com escopo, recipient não auto-declarado e
// vazamentos de campos sensíveis fechados.
describe('TZ auditoria de segurança (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let producerToken: string;
  let affiliateToken: string;
  let productId: string;
  let slug: string;
  let affiliateCode: string;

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
    try { json = JSON.parse(text); } catch { /* texto */ }
    return { status: res.status, json, text };
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', {
      method: 'POST',
      body: { email, name, password, acceptedTerms: true },
    })).status).toBe(201);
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
    prisma = app.get(PrismaService);

    producerToken = await registerAndLogin(`sec-prod-${suffix}@tz.test`, 'Produtor Sec');
    const become = await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    expect([200, 201]).toContain(become.status);
    // Resposta do become-producer sem segredos.
    expect(become.text).not.toContain('totpSecret');
    expect(become.text).not.toContain('passwordHash');
    producerToken = (await req('/auth/login', {
      method: 'POST', body: { email: `sec-prod-${suffix}@tz.test`, password },
    })).json.accessToken;

    slug = `produto-sec-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Sec', slug, type: 'FILE', description: 'Produto de teste.', category: 'Teste' },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    await req(`/products/${productId}/offers`, {
      method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 },
    });
    await req(`/products/${productId}`, {
      method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
    });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50 },
    });
    expect([200, 201]).toContain(program.status);

    affiliateToken = await registerAndLogin(`sec-aff-${suffix}@tz.test`, 'Afiliado Sec');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = (await req('/auth/login', {
      method: 'POST', body: { email: `sec-aff-${suffix}@tz.test`, password },
    })).json.accessToken;
    await req(`/affiliates/programs/${program.json.id}/apply`, {
      method: 'POST', token: affiliateToken, body: {},
    });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, {
      method: 'POST', token: affiliateToken, body: {},
    });
    expect([200, 201]).toContain(link.status);
    affiliateCode = link.json.code;
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('confirm sem prova de posse é recusado; com checkoutToken funciona e não rotaciona', async () => {
    const guestEmail = `sec-guest-${suffix}@tz.test`;
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Convidado Sec', email: guestEmail, method: 'pix', document: '52998224725', affiliateCode },
    });
    expect(order.status).toBe(201);
    expect(order.json.checkoutToken).toBeTruthy();
    expect(order.text).not.toContain('rawResponse');
    expect(order.text).not.toContain('providerPaymentId');
    const orderId = order.json.orderId;

    // Só o orderId (o que afiliado/produtor conhecem) não confirma.
    expect((await req(`/checkout/orders/${orderId}/confirm`, { method: 'POST', body: {} })).status).toBe(403);
    expect((await req(`/checkout/orders/${orderId}/confirm`, {
      method: 'POST', token: affiliateToken, body: {},
    })).status).toBe(403);
    expect((await req(`/checkout/orders/${orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: '0'.repeat(64) },
    })).status).toBe(403);

    const confirm = await req(`/checkout/orders/${orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    const accessToken = confirm.json.accessToken;
    expect(accessToken).toBeTruthy();
    expect(confirm.text).not.toContain('rawResponse');

    // Reconfirmar não emite token novo nem invalida o original.
    const again = await req(`/checkout/orders/${orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(again.status);
    expect(again.json.accessToken).toBeNull();
    const byToken = await req(`/delivery/access/${accessToken}`);
    expect(byToken.status).toBe(200);
    expect(byToken.text).not.toContain('storageKey');

    // Acesso revogado não é reativado por reconfirmação.
    await prisma.access.updateMany({ where: { orderId }, data: { status: 'REVOKED', revokedAt: new Date() } });
    const afterRevoke = await req(`/checkout/orders/${orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect(afterRevoke.json.accessToken).toBeNull();
    expect((await req(`/delivery/access/${accessToken}`)).status).toBe(403);
    const access = await prisma.access.findUnique({ where: { orderId } });
    expect(access?.status).toBe('REVOKED');

    // Vendas do afiliado sem nome/e-mail do comprador.
    const sales = await req('/affiliates/sales', { token: affiliateToken });
    expect(sales.status).toBe(200);
    expect(sales.text).not.toContain(guestEmail);
    expect(sales.text).not.toContain('Convidado Sec');
  });

  it('conta nova com e-mail de convidado NÃO herda a biblioteca sem verificar o e-mail', async () => {
    const victimEmail = `sec-vitima-${suffix}@tz.test`;
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Vítima Sec', email: victimEmail, method: 'pix', document: '52998224725' },
    });
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect(confirm.json.accessToken).toBeTruthy();

    // Atacante cadastra conta com o e-mail da vítima (sem verificar).
    const attackerToken = await registerAndLogin(victimEmail, 'Atacante');
    const library = await req('/delivery/mine', { token: attackerToken });
    expect(library.status).toBe(200);
    expect(JSON.stringify(library.json)).not.toContain(slug);
    const exported = await req('/account/export', {
      method: 'POST', token: attackerToken, body: { currentPassword: password },
    });
    expect(exported.json.orders).toHaveLength(0);

    // Checkout logado informando e-mail alheio também não vincula.
    const order2 = await req('/checkout/orders', {
      method: 'POST', token: attackerToken,
      body: { slug, name: 'Atacante', email: victimEmail, method: 'pix', document: '52998224725' },
    });
    expect(order2.status).toBe(201);
    const customer = await prisma.customer.findFirst({ where: { email: victimEmail } });
    const attacker = await prisma.user.findUnique({ where: { email: victimEmail } });
    // O customer original da vítima continua sem vínculo com a conta
    // não verificada (pode existir customer novo do próprio atacante).
    const victimOrders = await prisma.order.findMany({
      where: { customer: { email: victimEmail } },
      include: { customer: true },
    });
    const linkedToAttacker = victimOrders.filter((o) => o.customer.userId === attacker?.id);
    // Só o pedido que o próprio atacante acabou de criar pode estar
    // vinculado; o da vítima (pago antes) não.
    expect(linkedToAttacker.every((o) => o.id === order2.json.orderId)).toBe(true);
    expect(customer).toBeTruthy();
  });

  it('link de afiliado de outro produto e autoafiliação são recusados', async () => {
    // Outro produto publicado do mesmo produtor.
    const slug2 = `produto-sec2-${suffix}`;
    const created2 = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Sec 2', slug: slug2, type: 'FILE', description: 'Produto de teste.', category: 'Teste' },
    });
    await req(`/products/${created2.json.id}/offers`, {
      method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 },
    });
    await req(`/products/${created2.json.id}`, {
      method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
    });
    const wrongProduct = await req('/checkout/orders', {
      method: 'POST',
      body: { slug: slug2, name: 'Comprador', email: `sec-comp-${suffix}@tz.test`, method: 'pix', document: '52998224725', affiliateCode },
    });
    expect(wrongProduct.status).toBe(400);

    // Afiliado comprando pelo próprio link.
    const selfBuy = await req('/checkout/orders', {
      method: 'POST', token: affiliateToken,
      body: { slug, name: 'Afiliado Sec', email: `sec-aff-${suffix}@tz.test`, method: 'pix', document: '52998224725', affiliateCode },
    });
    expect(selfBuy.status).toBe(400);
  });

  it('recipient de pagamento não é auto-declarado e métricas exigem admin', async () => {
    const declare = await req('/users/me/payment-account', {
      method: 'POST', token: producerToken,
      body: { provider: 'pagarme', externalRecipientId: 're_alheio', status: 'ACTIVE' },
    });
    expect(declare.status).toBe(404);
    expect((await req('/observability/metrics')).status).toBe(401);
    expect((await req('/observability/metrics', { token: producerToken })).status).toBe(403);
    expect((await req('/observability/health')).status).toBe(200);
  });

  it('arquivo só entra por upload próprio: storageKey arbitrária é recusada', async () => {
    // Endpoint antigo de registrar arquivo por chave informada não existe.
    const arbitrary = await req(`/products/${productId}/files`, {
      method: 'POST', token: producerToken,
      body: { storageKey: 'arquivo-de-outro-produtor.pdf', fileName: 'x.pdf', mimeType: 'application/pdf', size: 10 },
    });
    expect(arbitrary.status).toBe(404);
    expect(await prisma.productFile.count({ where: { storageKey: 'arquivo-de-outro-produtor.pdf' } })).toBe(0);

    // Upload próprio continua funcionando e gera a chave no servidor.
    const form = new FormData();
    form.append('file', new Blob(['conteudo-teste'], { type: 'text/plain' }), 'entrega.txt');
    const res = await fetch(`${base}/api/v1/products/${productId}/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${producerToken}` },
      body: form,
    });
    expect([200, 201]).toContain(res.status);
    const uploaded = await res.json();
    expect(uploaded.storageKey).toMatch(/^[0-9a-f-]{36}-[0-9a-f]{16}-entrega\.txt$/);
    expect(uploaded.productId).toBe(productId);
  });

  it('opportunities devolve DTO público, sem programa/produto cru', async () => {
    await prisma.affiliateProgram.updateMany({
      where: { productId },
      data: { rules: 'regra-interna-secreta' },
    });
    const res = await req(`/affiliates/opportunities?q=${encodeURIComponent(slug)}`);
    expect(res.status).toBe(200);
    const item = res.json.data.find((i: any) => i.product?.slug === slug);
    expect(item).toBeTruthy();
    expect(item.commissionType).toBe('PERCENTAGE');
    expect(item.product.name).toBe('Produto Sec');
    expect(res.text).not.toContain('regra-interna-secreta');
    expect(res.text).not.toContain('rules');
    expect(res.text).not.toContain('producerId');
    expect(res.text).not.toContain('storageKey');
  });

  it('webhook de provider desconhecido é rejeitado sem gravar evento', async () => {
    const before = await prisma.webhookEvent.count({ where: { provider: 'desconhecido' } });
    const res = await req('/webhooks/desconhecido', {
      method: 'POST', body: { id: `evt-${suffix}`, type: 'charge.paid' },
    });
    expect(res.status).toBe(400);
    const after = await prisma.webhookEvent.count({ where: { provider: 'desconhecido' } });
    expect(after).toBe(before);
  });
});
