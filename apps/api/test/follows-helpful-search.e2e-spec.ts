import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Seguir produtor (notificação de produto novo), voto "útil" em
// avaliação com ordenação e busca de produtores no marketplace.
describe('TZ seguir produtor, voto útil e busca (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let producerToken: string;
  let producerId: string;
  let fanToken: string;
  let buyerToken: string;
  let buyer2Token: string;
  let productId: string;
  let slug: string;
  let reviewId: string;
  let review2Id: string;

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
    const created = await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } });
    expect(created.status).toBe(201);
    return { token: await relogin(email), id: created.json.id ?? created.json.user?.id };
  }

  async function buyAndReview(token: string, email: string, name: string, rating: number) {
    const order = await req('/checkout/orders', {
      method: 'POST', token,
      body: { slug, name, email, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    const review = await req(`/products/${productId}/reviews`, {
      method: 'POST', token, body: { rating, comment: `Avaliação ${rating} de ${name}.` },
    });
    expect(review.status).toBe(201);
    return review.json.id as string;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const producerEmail = `prod-segue-${suffix}@tz.test`;
    const producer = await registerAndLogin(producerEmail, `Produtora Segue ${suffix}`);
    producerToken = producer.token;
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    const me = await req('/auth/me', { token: producerToken });
    producerId = me.json.id ?? me.json.user?.id;
    expect(producerId).toBeTruthy();

    slug = `segue-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Segue ${suffix}`, slug, description: 'Produto para teste de seguir.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });

    fanToken = (await registerAndLogin(`fan-segue-${suffix}@tz.test`, 'Fã Segue')).token;
    buyerToken = (await registerAndLogin(`comp-segue-${suffix}@tz.test`, 'Comprador Segue')).token;
    buyer2Token = (await registerAndLogin(`comp2-segue-${suffix}@tz.test`, 'Compradora Segue')).token;
    reviewId = await buyAndReview(buyerToken, `comp-segue-${suffix}@tz.test`, 'Comprador Segue', 5);
    review2Id = await buyAndReview(buyer2Token, `comp2-segue-${suffix}@tz.test`, 'Compradora Segue', 3);
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('seguir é idempotente, contagem na vitrine e escopo do visitante', async () => {
    const anon = await req(`/producers/${producerId}/follow`, { method: 'POST', body: {} });
    expect(anon.status).toBe(401);

    const self = await req(`/producers/${producerId}/follow`, { method: 'POST', token: producerToken, body: {} });
    expect(self.status).toBe(403);

    const missing = await req('/producers/nao-existe/follow', { method: 'POST', token: fanToken, body: {} });
    expect(missing.status).toBe(404);

    const followed = await req(`/producers/${producerId}/follow`, { method: 'POST', token: fanToken, body: {} });
    expect([200, 201]).toContain(followed.status);
    expect(followed.json).toEqual({ producerId, following: true, followersCount: 1 });

    const again = await req(`/producers/${producerId}/follow`, { method: 'POST', token: fanToken, body: {} });
    expect(again.json.followersCount).toBe(1);

    const showcaseFan = await req(`/producers/${producerId}/public`, { token: fanToken });
    expect(showcaseFan.json.followersCount).toBe(1);
    expect(showcaseFan.json.following).toBe(true);
    expect(showcaseFan.json.isSelf).toBe(false);

    const showcaseAnon = await req(`/producers/${producerId}/public`);
    expect(showcaseAnon.json.followersCount).toBe(1);
    expect(showcaseAnon.json.following).toBe(false);

    const showcaseSelf = await req(`/producers/${producerId}/public`, { token: producerToken });
    expect(showcaseSelf.json.isSelf).toBe(true);
  });

  it('produto novo publicado notifica seguidores uma vez; republicar não repete', async () => {
    const slug2 = `segue-novo-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Novo ${suffix}`, slug: slug2, description: 'Novidade para seguidores.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const newId = created.json.id;
    await req(`/products/${newId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 } });

    const published = await req(`/products/${newId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    expect(published.status).toBe(200);

    const notifs = await req('/notifications?limit=50', { token: fanToken });
    const publishedNotifs = notifs.json.data.filter((n: any) => n.type === 'product.published');
    expect(publishedNotifs).toHaveLength(1);
    expect(publishedNotifs[0].link).toBe(`/product/${slug2}`);
    expect(publishedNotifs[0].message).toContain('Produto Novo');

    // Quem não segue não recebe.
    const buyerNotifs = await req('/notifications?limit=50', { token: buyerToken });
    expect(buyerNotifs.json.data.some((n: any) => n.type === 'product.published')).toBe(false);

    // Despublicar e republicar não gera segunda notificação.
    await req(`/products/${newId}`, { method: 'PATCH', token: producerToken, body: { status: 'DRAFT' } });
    await req(`/products/${newId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const after = await req('/notifications?limit=50', { token: fanToken });
    expect(after.json.data.filter((n: any) => n.type === 'product.published')).toHaveLength(1);
  });

  it('deixar de seguir remove uma vez e depois responde 404', async () => {
    const unfollowed = await req(`/producers/${producerId}/follow`, { method: 'DELETE', token: fanToken });
    expect(unfollowed.status).toBe(200);
    expect(unfollowed.json).toEqual({ producerId, following: false, followersCount: 0 });

    const again = await req(`/producers/${producerId}/follow`, { method: 'DELETE', token: fanToken });
    expect(again.status).toBe(404);

    const showcase = await req(`/producers/${producerId}/public`, { token: fanToken });
    expect(showcase.json.following).toBe(false);
    expect(showcase.json.followersCount).toBe(0);
  });

  it('voto útil: um por usuário, não na própria, duplicidade não soma', async () => {
    const anon = await req(`/reviews/${reviewId}/helpful`, { method: 'POST', body: {} });
    expect(anon.status).toBe(401);

    const own = await req(`/reviews/${reviewId}/helpful`, { method: 'POST', token: buyerToken, body: {} });
    expect(own.status).toBe(403);

    const missing = await req('/reviews/nao-existe/helpful', { method: 'POST', token: fanToken, body: {} });
    expect(missing.status).toBe(404);

    const voted = await req(`/reviews/${reviewId}/helpful`, { method: 'POST', token: fanToken, body: {} });
    expect([200, 201]).toContain(voted.status);
    expect(voted.json).toEqual({ reviewId, helpful: true, helpfulCount: 1 });

    const again = await req(`/reviews/${reviewId}/helpful`, { method: 'POST', token: fanToken, body: {} });
    expect(again.json.helpfulCount).toBe(1);

    const second = await req(`/reviews/${reviewId}/helpful`, { method: 'POST', token: buyer2Token, body: {} });
    expect(second.json.helpfulCount).toBe(2);

    const removed = await req(`/reviews/${reviewId}/helpful`, { method: 'DELETE', token: buyer2Token });
    expect(removed.json).toEqual({ reviewId, helpful: false, helpfulCount: 1 });

    const removeAgain = await req(`/reviews/${reviewId}/helpful`, { method: 'DELETE', token: buyer2Token });
    expect(removeAgain.status).toBe(404);

    // Escopo: outro usuário não remove o voto alheio.
    const removeOther = await req(`/reviews/${reviewId}/helpful`, { method: 'DELETE', token: buyerToken });
    expect(removeOther.status).toBe(403);
    expect(await prisma.reviewHelpfulVote.count({ where: { reviewId } })).toBe(1);
  });

  it('ordenação de avaliações: recentes e mais úteis, com estado do visitante', async () => {
    // review2 (mais recente) recebe voto do fã e do comprador 1: 2 votos.
    await req(`/reviews/${review2Id}/helpful`, { method: 'POST', token: fanToken, body: {} });
    await req(`/reviews/${review2Id}/helpful`, { method: 'POST', token: buyerToken, body: {} });

    const recent = await req(`/products/${productId}/reviews?sort=recent`);
    expect(recent.status).toBe(200);
    expect(recent.json.data.map((r: any) => r.id)).toEqual([review2Id, reviewId]);

    const helpful = await req(`/products/${productId}/reviews?sort=helpful`, { token: fanToken });
    expect(helpful.json.data.map((r: any) => r.id)).toEqual([review2Id, reviewId]);
    expect(helpful.json.data[0].helpfulCount).toBe(2);
    expect(helpful.json.data[0].helpfulByMe).toBe(true);
    expect(helpful.json.data[1].helpfulCount).toBe(1);
    expect(JSON.stringify(helpful.json)).not.toContain('passwordHash');

    const badSort = await req(`/products/${productId}/reviews?sort=banana`);
    expect(badSort.status).toBe(400);
  });

  it('busca de produtores por nome reutiliza a vitrine e não vaza e-mail', async () => {
    const found = await req(`/producers/search?q=${encodeURIComponent(`Segue ${suffix}`)}`);
    expect(found.status).toBe(200);
    const producer = found.json.data.find((p: any) => p.id === producerId);
    expect(producer).toBeTruthy();
    expect(producer.productsCount).toBe(2);
    expect(producer.followersCount).toBe(0);
    expect(producer.rating).toEqual({ average: 4, count: 2 });
    expect(JSON.stringify(found.json)).not.toContain('@tz.test');

    const none = await req(`/producers/search?q=ninguem-${suffix}`);
    expect(none.json.data).toHaveLength(0);

    // Comprador comum (sem vender) não aparece na busca.
    const buyerSearch = await req(`/producers/search?q=${encodeURIComponent('Comprador Segue')}`);
    expect(buyerSearch.json.data.some((p: any) => p.name === 'Comprador Segue')).toBe(false);
  });
});
