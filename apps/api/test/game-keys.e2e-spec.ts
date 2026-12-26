import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Inventário e entrega de keys de jogos: importação com dedupe e
// criptografia em repouso, isolamento de tenant, bloqueio sem
// estoque, reserva sem oversell em concorrência, entrega na
// confirmação, reveal só do dono e reembolso sem voltar ao estoque.
describe('Keys de jogos: inventário e entrega (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36).toUpperCase();
  const es = suffix.toLowerCase();
  const password = 'senha-teste-123';
  let producerToken: string;
  let productId: string;
  let slug: string;

  process.env.KEY_ENCRYPTION_KEY =
    process.env.KEY_ENCRYPTION_KEY || 'chave-de-teste-keys-32-caracteres-minimo';

  function steamKey(n: number) {
    const base36 = `${suffix}${n}`.padStart(10, 'A').slice(-10);
    return `${base36.slice(0, 5)}-${base36.slice(5, 10)}-K${String(n).padStart(4, '0')}`;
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
      (await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status,
    ).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    let token = await registerAndLogin(email, name);
    await req('/users/me/producer', { method: 'POST', token, body: {} });
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    token = login.json.accessToken;
    return token;
  }

  async function createKeyProduct(
    token: string,
    productSlug: string,
    platform: 'STEAM' | 'MICROSOFT_PC',
  ) {
    const created = await req('/products', {
      method: 'POST',
      token,
      body: {
        name: `Jogo ${productSlug}`,
        slug: productSlug,
        description: 'Jogo digital com entrega de key após o pagamento.',
        category: 'Jogos',
        type: 'GAME_KEY',
        platform,
      },
    });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect(
      (await req(`/products/${id}/offers`, {
        method: 'POST', token, body: { name: 'Oferta', price: 5000 },
      })).status,
    ).toBe(201);
    expect(
      (await req(`/products/${id}`, {
        method: 'PATCH', token, body: { status: 'PUBLISHED' },
      })).status,
    ).toBe(200);
    return id;
  }

  async function checkout(token: string, email: string, productSlug = slug) {
    return req('/checkout/orders', {
      method: 'POST',
      token,
      body: { slug: productSlug, name: 'Comprador', email, method: 'pix', document: '52998224725' },
    });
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

    producerToken = await makeProducer(`keys-prod-${es}@tz.test`, 'Produtor Keys');
    slug = `jogo-keys-${suffix.toLowerCase()}`;
    productId = await createKeyProduct(producerToken, slug, 'STEAM');
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });

  it('importa com dedupe/inválidas, criptografa em repouso e nunca expõe a key', async () => {
    const key1 = steamKey(1);
    const key2 = steamKey(2);
    const imported = await req(`/products/${productId}/keys/import`, {
      method: 'POST',
      token: producerToken,
      body: {
        keys: [key1, key2, key1.toLowerCase(), 'lixo!!', 'curta'].join('\n'),
        batchRef: 'lote-1',
        supplierRef: 'fornecedor-x',
      },
    });
    expect(imported.status).toBe(201);
    expect(imported.json.imported).toBe(2);
    expect(imported.json.duplicates).toBe(1);
    expect(imported.json.invalid).toBe(2);
    expect(JSON.stringify(imported.json)).not.toContain(key1);

    // Reimportar a mesma key conta como duplicada existente.
    const again = await req(`/products/${productId}/keys/import`, {
      method: 'POST',
      token: producerToken,
      body: { keys: key1 },
    });
    expect(again.json.imported).toBe(0);
    expect(again.json.duplicatesExisting).toBe(1);

    const units = await prisma.keyUnit.findMany({ where: { productId } });
    expect(units).toHaveLength(2);
    for (const unit of units) {
      expect(unit.keyCiphertext).not.toContain(key1);
      expect(unit.keyCiphertext).not.toContain(key2);
      expect(unit.keyHash).toHaveLength(64);
    }

    const list = await req(`/products/${productId}/keys`, { token: producerToken });
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.json)).not.toContain(key1);
    expect(JSON.stringify(list.json)).not.toContain('keyCiphertext');
    expect(JSON.stringify(list.json)).not.toContain('keyHash');
    expect(list.json.data[0].maskedKey).toContain('••••');

    const stock = await req(`/products/${productId}/keys/stock`, { token: producerToken });
    expect(stock.json.available).toBe(2);
    expect(stock.json.platformLabel).toBe('Key Steam · PC');
  }, 60000);

  it('isolamento: outro produtor recebe 404 e MEMBER do tenant só lê', async () => {
    const outsider = await makeProducer(`keys-out-${es}@tz.test`, 'Fora do Tenant');
    expect((await req(`/products/${productId}/keys/stock`, { token: outsider })).status).toBe(404);
    expect(
      (await req(`/products/${productId}/keys/import`, {
        method: 'POST', token: outsider, body: { keys: steamKey(9) },
      })).status,
    ).toBe(404);

    const memberEmail = `keys-member-${es}@tz.test`;
    const memberToken = await makeProducer(memberEmail, 'Membro Keys');
    const member = await prisma.user.findUniqueOrThrow({ where: { email: memberEmail } });
    const product = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    await prisma.membership.create({
      data: { organizationId: product.organizationId, userId: member.id, role: 'MEMBER' },
    });
    expect((await req(`/products/${productId}/keys/stock`, { token: memberToken })).status).toBe(200);
    expect(
      (await req(`/products/${productId}/keys/import`, {
        method: 'POST', token: memberToken, body: { keys: steamKey(8) },
      })).status,
    ).toBe(403);
  }, 60000);

  it('sem estoque bloqueia a compra e disponibilidade pública é honesta', async () => {
    const emptySlug = `jogo-vazio-${suffix.toLowerCase()}`;
    await createKeyProduct(producerToken, emptySlug, 'STEAM');
    const quote = await req(`/checkout/quote/${emptySlug}`);
    expect(quote.json.product.keyAvailability.inStock).toBe(false);

    const buyerEmail = `keys-empty-${es}@tz.test`;
    const buyer = await registerAndLogin(buyerEmail, 'Comprador Vazio');
    const order = await checkout(buyer, buyerEmail, emptySlug);
    expect(order.status).toBe(400);
    expect(JSON.stringify(order.json)).toContain('sem keys em estoque');
  }, 60000);

  it('concorrência com 1 key: um compra, outro bloqueia; entrega e reveal só do dono', async () => {
    // Deixa exatamente 1 disponível: revoga uma das duas.
    const units = await req(`/products/${productId}/keys?status=AVAILABLE`, { token: producerToken });
    const revoke = await req(
      `/products/${productId}/keys/${units.json.data[0].id}/revoke`,
      { method: 'POST', token: producerToken, body: {} },
    );
    expect(revoke.status).toBe(201);
    expect((await req(`/products/${productId}/keys/stock`, { token: producerToken })).json.available).toBe(1);

    const emailA = `keys-a-${es}@tz.test`;
    const emailB = `keys-b-${es}@tz.test`;
    const [tokenA, tokenB] = await Promise.all([
      registerAndLogin(emailA, 'Comprador A'),
      registerAndLogin(emailB, 'Comprador B'),
    ]);
    const [orderA, orderB] = await Promise.all([
      checkout(tokenA, emailA),
      checkout(tokenB, emailB),
    ]);
    const statuses = [orderA.status, orderB.status].sort();
    expect(statuses).toEqual([201, 400]);

    const winner = orderA.status === 201
      ? { token: tokenA, order: orderA }
      : { token: tokenB, order: orderB };
    const loserToken = orderA.status === 201 ? tokenB : tokenA;

    const confirm = await req(`/checkout/orders/${winner.order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: winner.order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);
    expect(confirm.json.keyDelivery.maskedKey).toContain('••••');
    expect(JSON.stringify(confirm.json)).not.toContain(steamKey(1));
    expect(JSON.stringify(confirm.json)).not.toContain(steamKey(2));

    // Reconfirmar é idempotente: uma única entrega.
    const reconfirm = await req(`/checkout/orders/${winner.order.json.orderId}/confirm`, {
      method: 'POST',
      body: { checkoutToken: winner.order.json.checkoutToken },
    });
    expect([200, 201]).toContain(reconfirm.status);
    expect(await prisma.keyDelivery.count({ where: { orderId: winner.order.json.orderId } })).toBe(1);

    const library = await req('/keys/library', { token: winner.token });
    expect(library.json.data).toHaveLength(1);
    expect(library.json.data[0].platformLabel).toBe('Key Steam · PC');
    expect(JSON.stringify(library.json)).not.toContain(steamKey(1));
    const deliveryId = library.json.data[0].id;

    // Outro comprador não revela (404, nem confirma existência).
    expect(
      (await req(`/keys/library/${deliveryId}/reveal`, { method: 'POST', token: loserToken, body: {} })).status,
    ).toBe(404);

    const reveal = await req(`/keys/library/${deliveryId}/reveal`, {
      method: 'POST', token: winner.token, body: {},
    });
    expect(reveal.status).toBe(201);
    expect([steamKey(1), steamKey(2)]).toContain(reveal.json.key);
    expect(reveal.json.activationInstructions).toContain('Steam');

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'keys.revealed', entityId: deliveryId },
    });
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit?.metadata ?? {})).not.toContain(reveal.json.key);
  }, 90000);

  it('falha de pagamento libera a reserva; reembolso de entregue não volta ao estoque', async () => {
    await req(`/products/${productId}/keys/import`, {
      method: 'POST', token: producerToken, body: { keys: steamKey(3) },
    });
    const email = `keys-fail-${es}@tz.test`;
    const buyer = await registerAndLogin(email, 'Comprador Falha');
    const order = await checkout(buyer, email);
    expect(order.status).toBe(201);
    expect((await req(`/products/${productId}/keys/stock`, { token: producerToken })).json.available).toBe(0);

    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: order.json.orderId } });
    const failed = await req('/webhooks/mock', {
      method: 'POST',
      body: {
        id: `evt-keys-failed-${suffix}`,
        type: 'charge.failed',
        paymentId: payment.providerPaymentId,
        status: 'failed',
      },
    });
    expect([200, 201]).toContain(failed.status);
    expect((await req(`/products/${productId}/keys/stock`, { token: producerToken })).json.available).toBe(1);

    // Compra de verdade e reembolsa: key entregue vira REVOKED.
    const email2 = `keys-refund-${es}@tz.test`;
    const buyer2 = await registerAndLogin(email2, 'Comprador Reembolso');
    const order2 = await checkout(buyer2, email2);
    expect(order2.status).toBe(201);
    const confirm2 = await req(`/checkout/orders/${order2.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order2.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm2.status);
    const payment2 = await prisma.payment.findFirstOrThrow({ where: { orderId: order2.json.orderId } });
    const refunded = await req('/webhooks/mock', {
      method: 'POST',
      body: {
        id: `evt-keys-refund-${suffix}`,
        type: 'charge.refunded',
        paymentId: payment2.providerPaymentId,
        status: 'refunded',
      },
    });
    expect([200, 201]).toContain(refunded.status);
    const delivery = await prisma.keyDelivery.findFirstOrThrow({
      where: { orderId: order2.json.orderId },
      include: { keyUnit: true },
    });
    expect(delivery.keyUnit.status).toBe('REVOKED');
    const stock = await req(`/products/${productId}/keys/stock`, { token: producerToken });
    expect(stock.json.available).toBe(0);

    // Reveal depois do reembolso é negado.
    const library = await req('/keys/library', { token: buyer2 });
    expect(library.json.data[0].keyStatus).toBe('REVOKED');
    expect(
      (await req(`/keys/library/${library.json.data[0].id}/reveal`, {
        method: 'POST', token: buyer2, body: {},
      })).status,
    ).toBe(403);
  }, 90000);

  it('Microsoft PC: formato 5x5, rótulo Microsoft e ativação minecraft.net/redeem', async () => {
    const msSlug = `minecraft-${suffix.toLowerCase()}`;
    const msProductId = await createKeyProduct(producerToken, msSlug, 'MICROSOFT_PC');
    const msKey = `ABCDE-FGHIJ-KLMNO-PQRST-${suffix.slice(0, 5).padStart(5, 'Z')}`;
    const imported = await req(`/products/${msProductId}/keys/import`, {
      method: 'POST',
      token: producerToken,
      body: { keys: [msKey, steamKey(7)].join('\n') },
    });
    expect(imported.json.imported).toBe(1);
    expect(imported.json.invalid).toBe(1);
    expect(imported.json.stock.platformLabel).toBe('Key Microsoft · PC');

    const email = `keys-ms-${es}@tz.test`;
    const buyer = await registerAndLogin(email, 'Comprador Minecraft');
    const order = await checkout(buyer, email, msSlug);
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect(confirm.json.keyDelivery.platformLabel).toBe('Key Microsoft · PC');
    const library = await req('/keys/library', { token: buyer });
    expect(library.json.data[0].activationInstructions).toContain('minecraft.net/redeem');
    expect(library.json.data[0].activationInstructions).toContain('não é uma key Steam');
    const reveal = await req(`/keys/library/${library.json.data[0].id}/reveal`, {
      method: 'POST', token: buyer, body: {},
    });
    expect(reveal.json.key).toBe(msKey);
  }, 90000);

  it('reserva expirada volta ao estoque e chargeback de entregue marca CHARGEBACK', async () => {
    await req(`/products/${productId}/keys/import`, {
      method: 'POST', token: producerToken, body: { keys: steamKey(4) },
    });
    const email = `keys-expire-${es}@tz.test`;
    const buyer = await registerAndLogin(email, 'Comprador Expira');
    const order = await checkout(buyer, email);
    expect(order.status).toBe(201);
    // Simula o tempo passando: reserva vencida é liberada na leitura do estoque.
    await prisma.keyReservation.updateMany({
      where: { orderId: order.json.orderId },
      data: { expiresAt: new Date(Date.now() - 60000) },
    });
    const stock = await req(`/products/${productId}/keys/stock`, { token: producerToken });
    expect(stock.json.available).toBe(1);
    const reservation = await prisma.keyReservation.findFirstOrThrow({
      where: { orderId: order.json.orderId },
    });
    expect(reservation.status).toBe('EXPIRED');

    // Compra, entrega e chargeback: unidade sai de circulação.
    const email2 = `keys-cb-${es}@tz.test`;
    const buyer2 = await registerAndLogin(email2, 'Comprador Chargeback');
    const order2 = await checkout(buyer2, email2);
    expect(order2.status).toBe(201);
    const confirm2 = await req(`/checkout/orders/${order2.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order2.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm2.status);
    const payment2 = await prisma.payment.findFirstOrThrow({ where: { orderId: order2.json.orderId } });
    const cb = await req('/webhooks/mock', {
      method: 'POST',
      body: {
        id: `evt-keys-cb-${suffix}`,
        type: 'charge.chargeback',
        paymentId: payment2.providerPaymentId,
        status: 'chargedback',
      },
    });
    expect([200, 201]).toContain(cb.status);
    const delivery = await prisma.keyDelivery.findFirstOrThrow({
      where: { orderId: order2.json.orderId },
      include: { keyUnit: true },
    });
    expect(delivery.keyUnit.status).toBe('CHARGEBACK');
    expect((await req(`/products/${productId}/keys/stock`, { token: producerToken })).json.available).toBe(0);
  }, 90000);
});
