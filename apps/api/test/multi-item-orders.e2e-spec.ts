import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Pedido multi-item + order bump: carrinho multi-produtor, totais,
// taxa (percentual por item, fixo uma vez), comissão por item, keys
// por quantidade com reserva atômica, bump aceitar/recusar,
// idempotência, reembolso parcial por item e isolamento.
describe('Pedido multi-item + order bump (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36).toUpperCase();
  const es = suffix.toLowerCase();
  const password = 'senha-teste-123';
  let producerA: string;
  let producerB: string;
  let buyer: string;
  let admin: string;
  let gameA: { id: string; slug: string };
  let gameB: { id: string; slug: string };
  let bumpGame: { id: string; slug: string };
  let fileProduct: { id: string; slug: string };

  process.env.KEY_ENCRYPTION_KEY =
    process.env.KEY_ENCRYPTION_KEY || 'chave-de-teste-keys-32-caracteres-minimo';

  function steamKey(n: number) {
    const base36 = `${suffix}${n}`.padStart(10, 'B').slice(-10);
    return `${base36.slice(0, 5)}-${base36.slice(5, 10)}-M${String(n).padStart(4, '0')}`;
  }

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
      (await req('/auth/register', {
        method: 'POST',
        body: { email, name, password, acceptedTerms: true },
      })).status,
    ).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    await registerAndLogin(email, name);
    const first = await req('/auth/login', { method: 'POST', body: { email, password } });
    await req('/users/me/producer', { method: 'POST', token: first.json.accessToken, body: {} });
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    return login.json.accessToken as string;
  }

  async function createProduct(
    token: string,
    slug: string,
    type: string,
    price: number,
    platform?: string,
  ) {
    const created = await req('/products', {
      method: 'POST',
      token,
      body: {
        name: `Produto ${slug}`,
        slug,
        description: 'Produto digital de teste multi-item.',
        category: 'Jogos',
        type,
        ...(platform ? { platform } : {}),
      },
    });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect(
      (await req(`/products/${id}/offers`, {
        method: 'POST',
        token,
        body: { name: 'Oferta', price },
      })).status,
    ).toBe(201);
    expect(
      (await req(`/products/${id}`, {
        method: 'PATCH',
        token,
        body: { status: 'PUBLISHED' },
      })).status,
    ).toBe(200);
    return { id, slug };
  }

  async function importKeys(token: string, productId: string, start: number, count: number) {
    const keys = Array.from({ length: count }, (_, i) => steamKey(start + i)).join('\n');
    const res = await req(`/products/${productId}/keys/import`, {
      method: 'POST',
      token,
      body: { keys },
    });
    expect([200, 201]).toContain(res.status);
    return res;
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

    producerA = await makeProducer(`multi-a-${es}@tz.test`, 'Produtor A');
    producerB = await makeProducer(`multi-b-${es}@tz.test`, 'Produtor B');
    buyer = await registerAndLogin(`multi-buyer-${es}@tz.test`, 'Comprador Multi');
    const adminEmail = `multi-admin-${es}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Multi');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    admin = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } }))
      .json.accessToken;

    gameA = await createProduct(producerA, `multi-jogo-a-${es}`, 'GAME_KEY', 10000, 'STEAM');
    bumpGame = await createProduct(producerA, `multi-bump-${es}`, 'GAME_KEY', 5000, 'STEAM');
    gameB = await createProduct(producerB, `multi-jogo-b-${es}`, 'GAME_KEY', 8000, 'STEAM');
    fileProduct = await createProduct(producerB, `multi-arquivo-${es}`, 'FILE', 3000);
    await importKeys(producerA, gameA.id, 100, 6);
    await importKeys(producerA, bumpGame.id, 200, 3);
    await importKeys(producerB, gameB.id, 300, 4);
  }, 120000);

  afterAll(async () => {
    await app?.close();
  });

  it('configura bump só com produto próprio da mesma org, com auditoria', async () => {
    const foreign = await req(`/products/${gameA.id}/order-bump`, {
      method: 'PUT',
      token: producerA,
      body: { bumpProductId: gameB.id, discountPercent: 20, active: true },
    });
    expect(foreign.status).toBe(400);

    const saved = await req(`/products/${gameA.id}/order-bump`, {
      method: 'PUT',
      token: producerA,
      body: { bumpProductId: bumpGame.id, discountPercent: 40, active: true },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.orderBump.discountPercent).toBe(40);
    expect(saved.json.orderBump.bumpProduct.slug).toBe(bumpGame.slug);

    const quote = await req(`/checkout/quote/${gameA.slug}`);
    expect(quote.status).toBe(200);
    expect(quote.json.orderBump.bumpPrice).toBe(3000);
    expect(quote.json.orderBump.offerPrice).toBe(5000);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'products.order_bump_set' },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).toBeTruthy();

    const adminList = await req('/admin/order-bumps', { token: admin });
    expect(adminList.status).toBe(200);
    expect(JSON.stringify(adminList.json)).toContain(bumpGame.slug);
  }, 60000);

  it('carrinho multi-produtor: totais, taxa por item com fixo único, keys por quantidade', async () => {
    const quote = await req('/checkout/quote-cart', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: gameA.slug, quantity: 2 },
          { slug: gameB.slug, quantity: 1 },
        ],
      },
    });
    expect(quote.status).toBe(201);
    expect(quote.json.subtotal).toBe(28000);
    expect(quote.json.total).toBe(28000);
    expect(quote.json.orderBump.forSlug).toBe(gameA.slug);

    const order = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: gameA.slug, quantity: 2 },
          { slug: gameB.slug, quantity: 1 },
        ],
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
        idempotencyKey: `multi-cart-${es}`,
      },
    });
    expect(order.status).toBe(201);
    expect(order.json.total).toBe(28000);
    expect(order.json.items).toHaveLength(2);

    // Idempotência: mesma chave devolve o mesmo pedido, sem nova reserva.
    const again = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [{ slug: gameA.slug, quantity: 2 }],
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
        idempotencyKey: `multi-cart-${es}`,
      },
    });
    expect(again.json.orderId).toBe(order.json.orderId);
    const reserved = await prisma.keyReservation.count({
      where: { orderId: order.json.orderId, status: 'ACTIVE' },
    });
    expect(reserved).toBe(3);

    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    expect(confirm.json.items).toHaveLength(2);
    const itemA = confirm.json.items.find((i: any) => i.slug === gameA.slug);
    const itemB = confirm.json.items.find((i: any) => i.slug === gameB.slug);
    expect(itemA.keyDeliveries).toHaveLength(2);
    expect(itemB.keyDeliveries).toHaveLength(1);

    // Taxa Pix 4,9%: item A 20000 -> 980 + fixo 199 (maior item);
    // item B 8000 -> 392 sem fixo. Total da taxa = 1571.
    const sales = await prisma.sale.findMany({
      where: { orderId: order.json.orderId },
      orderBy: { amount: 'desc' },
    });
    expect(sales).toHaveLength(2);
    expect(sales[0].amount).toBe(20000);
    expect(sales[0].platformFee).toBe(1179);
    expect(sales[1].amount).toBe(8000);
    expect(sales[1].platformFee).toBe(392);
    expect(sales[0].producerNet + sales[1].producerNet).toBe(28000 - 1571);
    expect(sales[0].producerId).not.toBe(sales[1].producerId);

    // Biblioteca: 3 keys separadas.
    const library = await req('/keys/library', { token: buyer });
    expect(library.status).toBe(200);
    const mine = (library.json.data as any[]).filter(
      (d) => d.orderId === order.json.orderId,
    );
    expect(mine).toHaveLength(3);

    // Produtor B só enxerga o item dele nos pedidos.
    const producerOrders = await req('/dashboards/producer/orders', { token: producerB });
    expect(producerOrders.status).toBe(200);
    const visible = (producerOrders.json.data as any[]).filter(
      (i) => i.orderId === order.json.orderId,
    );
    expect(visible).toHaveLength(1);
    expect(visible[0].product.slug).toBe(gameB.slug);
  }, 60000);

  it('bump aceito entra com desconto e flag; recusado não entra', async () => {
    const withBump = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [{ slug: gameA.slug, quantity: 1 }],
        acceptBumpForSlug: gameA.slug,
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
      },
    });
    expect(withBump.status).toBe(201);
    expect(withBump.json.total).toBe(13000);
    const bumpItem = withBump.json.items.find((i: any) => i.isBump);
    expect(bumpItem).toBeTruthy();
    expect(bumpItem.total).toBe(3000);
    expect(bumpItem.discount).toBe(2000);

    const confirm = await req(`/checkout/orders/${withBump.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: withBump.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    expect(confirm.json.items).toHaveLength(2);
    expect(
      confirm.json.items.every((i: any) => i.keyDeliveries.length === 1),
    ).toBe(true);

    const without = await req('/checkout/quote-cart', {
      method: 'POST',
      token: buyer,
      body: { items: [{ slug: gameA.slug, quantity: 1 }] },
    });
    expect(without.json.items).toHaveLength(1);
    expect(without.json.orderBump).toBeTruthy();
  }, 60000);

  it('sem estoque para a quantidade toda: pedido volta atrás sem reservar parcial', async () => {
    const before = await prisma.keyUnit.count({
      where: { productId: gameB.id, status: 'AVAILABLE' },
    });
    const order = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: fileProduct.slug, quantity: 5 },
          { slug: gameB.slug, quantity: before + 1 },
        ],
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
      },
    });
    expect(order.status).toBe(400);
    const after = await prisma.keyUnit.count({
      where: { productId: gameB.id, status: 'AVAILABLE' },
    });
    expect(after).toBe(before);
  }, 60000);

  it('reembolso parcial por item: key revogada, outro item intacto, pedido parcial', async () => {
    const order = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: gameA.slug, quantity: 1 },
          { slug: fileProduct.slug, quantity: 1 },
        ],
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
      },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    const keyItem = confirm.json.items.find((i: any) => i.slug === gameA.slug);
    const fileItem = confirm.json.items.find((i: any) => i.slug === fileProduct.slug);
    const deliveryId = keyItem.keyDeliveries[0].id;

    const refund = await req(
      `/finance/orders/${order.json.orderId}/items/${keyItem.id}/refund`,
      { method: 'POST', token: admin, body: { reason: 'teste parcial' } },
    );
    expect([200, 201]).toContain(refund.status);
    expect(refund.json.orderStatus).toBe('PARTIALLY_REFUNDED');

    const dbOrder = await prisma.order.findUnique({
      where: { id: order.json.orderId },
      include: { items: true },
    });
    expect(dbOrder?.status).toBe('PARTIALLY_REFUNDED');
    expect(dbOrder?.items.find((i) => i.id === keyItem.id)?.status).toBe('REFUNDED');
    expect(dbOrder?.items.find((i) => i.id === fileItem.id)?.status).toBe('PAID');

    // Key entregue reembolsada nunca volta ao estoque e reveal é negado.
    const delivery = await prisma.keyDelivery.findUnique({
      where: { id: deliveryId },
      include: { keyUnit: true },
    });
    expect(delivery?.keyUnit.status).toBe('REVOKED');
    const reveal = await req(`/keys/library/${deliveryId}/reveal`, {
      method: 'POST',
      token: buyer,
      body: {},
    });
    expect(reveal.status).toBe(403);

    // Acesso do item de arquivo continua ativo.
    const access = await prisma.access.findUnique({
      where: { orderItemId: fileItem.id },
    });
    expect(access?.status).toBe('ACTIVE');

    // Reembolsar o mesmo item de novo é recusado.
    const again = await req(
      `/finance/orders/${order.json.orderId}/items/${keyItem.id}/refund`,
      { method: 'POST', token: admin, body: {} },
    );
    expect(again.status).toBe(400);
  }, 60000);

  it('combo mesma organização e cupom por item coexistem no quote', async () => {
    const coupon = await req(`/products/${gameA.id}/coupons`, {
      method: 'POST',
      token: producerA,
      body: { code: `MULTI${suffix}`, percentOff: 10 },
    });
    expect([200, 201]).toContain(coupon.status);
    const quote = await req('/checkout/quote-cart', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: gameA.slug, quantity: 2, couponCode: `MULTI${suffix}` },
          { slug: bumpGame.slug, quantity: 1 },
        ],
      },
    });
    expect(quote.status).toBe(201);
    // Subtotal 25000; cupom 10% de 20000 = 2000; combo 3 itens mesma
    // org = 25% de (18000+5000)=5750. Total 17250.
    expect(quote.json.subtotal).toBe(25000);
    expect(quote.json.comboDiscount).toBe(5750);
    expect(quote.json.total).toBe(17250);
  }, 60000);

  it('afiliado atribuído por item: comissão só do item com link', async () => {
    const program = await req(`/affiliates/programs/${gameB.id}`, {
      method: 'POST',
      token: producerB,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });
    expect([200, 201]).toContain(program.status);
    const affiliateEmail = `multi-aff-${es}@tz.test`;
    let affiliateToken = await registerAndLogin(affiliateEmail, 'Afiliado Multi');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = (
      await req('/auth/login', { method: 'POST', body: { email: affiliateEmail, password } })
    ).json.accessToken;
    await req(`/affiliates/programs/${program.json.id}/apply`, {
      method: 'POST', token: affiliateToken, body: {},
    });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, {
      method: 'POST', token: affiliateToken, body: {},
    });
    expect(link.json.code).toBeTruthy();

    const order = await req('/checkout/orders', {
      method: 'POST',
      token: buyer,
      body: {
        items: [
          { slug: gameA.slug, quantity: 1 },
          { slug: gameB.slug, quantity: 1, affiliateCode: link.json.code },
        ],
        name: 'Comprador Multi',
        email: `multi-buyer-${es}@tz.test`,
        method: 'pix',
        document: '52998224725',
      },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    const commissions = await prisma.commission.findMany({
      where: { orderId: order.json.orderId },
      include: { orderItem: true },
    });
    expect(commissions).toHaveLength(1);
    expect(commissions[0].orderItem?.productId).toBe(gameB.id);
    // Item B: 8000, taxa 4,9% sem fixo (fixo no item A, maior) = 392;
    // comissão 50% de 7608 = 3804.
    expect(commissions[0].amount).toBe(3804);
  }, 60000);
});
