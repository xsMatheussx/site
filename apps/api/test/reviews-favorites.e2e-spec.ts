import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Avaliações (só comprador, 1 por compra, moderação admin) e
// favoritos/wishlist escopados por usuário.
describe('TZ avaliações e favoritos (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let producerToken: string;
  let buyerToken: string;
  let strangerToken: string;
  let productId: string;
  let slug: string;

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

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-rev-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Rev');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);

    const producerEmail = `prod-rev-${suffix}@tz.test`;
    producerToken = await registerAndLogin(producerEmail, 'Produtor Rev');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    slug = `rev-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Avaliável ${suffix}`, slug, description: 'Produto para teste de avaliações.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });

    buyerToken = await registerAndLogin(`comp-rev-${suffix}@tz.test`, 'Comprador Rev');
    strangerToken = await registerAndLogin(`estranho-rev-${suffix}@tz.test`, 'Estranho Rev');
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('quem não comprou não avalia; produtor não avalia o próprio; nota inválida é recusada', async () => {
    const stranger = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: strangerToken, body: { rating: 5, comment: 'Nunca comprei.' },
    });
    expect(stranger.status).toBe(403);

    const own = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: producerToken, body: { rating: 5 },
    });
    expect(own.status).toBe(403);

    const anon = await req(`/products/${productId}/reviews`, { method: 'POST', body: { rating: 5 } });
    expect(anon.status).toBe(401);

    const status = await req(`/products/${productId}/reviews/me`, { token: strangerToken });
    expect(status.status).toBe(200);
    expect(status.json.canReview).toBe(false);
  });

  it('comprador avalia uma vez por compra; duplicidade e média pública corretas', async () => {
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Rev', email: `comp-rev-${suffix}@tz.test`, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);

    // Antes de pagar, ainda não pode avaliar.
    const unpaid = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 4 },
    });
    expect(unpaid.status).toBe(403);

    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);

    const badRating = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 6 },
    });
    expect(badRating.status).toBe(400);

    const created = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 4, comment: 'Muito bom, recomendo.' },
    });
    expect(created.status).toBe(201);
    expect(created.json.summary).toEqual({ average: 4, count: 1 });
    expect(JSON.stringify(created.json)).not.toContain('passwordHash');

    const duplicate = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 5 },
    });
    expect(duplicate.status).toBe(409);

    const list = await req(`/products/${productId}/reviews`);
    expect(list.status).toBe(200);
    expect(list.json.summary).toEqual({ average: 4, count: 1 });
    expect(list.json.data).toHaveLength(1);
    expect(list.json.data[0].comment).toContain('recomendo');

    // Marketplace e página do produto expõem a média.
    const market = await req(`/products?q=${suffix}`);
    const found = market.json.data.find((p: any) => p.slug === slug);
    expect(found.rating).toEqual({ average: 4, count: 1 });
    const bySlug = await req(`/products/public/${slug}`);
    expect(bySlug.json.rating).toEqual({ average: 4, count: 1 });

    // Produtor foi notificado.
    const notifs = await req('/notifications?limit=50', { token: producerToken });
    expect(notifs.json.data.map((n: any) => n.type)).toContain('review.created');
  });

  it('admin oculta e reexibe; não-admin não modera; oculta sai da média e da lista', async () => {
    const list = await req(`/products/${productId}/reviews`);
    const reviewId = list.json.data[0].id;

    const forbidden = await req(`/admin/reviews/${reviewId}/hide`, { method: 'PATCH', token: buyerToken, body: {} });
    expect(forbidden.status).toBe(403);
    const forbiddenList = await req('/admin/reviews', { token: buyerToken });
    expect(forbiddenList.status).toBe(403);

    const adminList = await req(`/admin/reviews?q=${suffix}`, { token: adminToken });
    expect(adminList.status).toBe(200);
    expect(adminList.json.data.some((r: any) => r.id === reviewId)).toBe(true);

    const hidden = await req(`/admin/reviews/${reviewId}/hide`, { method: 'PATCH', token: adminToken, body: {} });
    expect(hidden.status).toBe(200);
    expect(hidden.json.summary).toEqual({ average: null, count: 0 });

    const publicAfter = await req(`/products/${productId}/reviews`);
    expect(publicAfter.json.data).toHaveLength(0);
    expect(publicAfter.json.summary).toEqual({ average: null, count: 0 });

    const unhidden = await req(`/admin/reviews/${reviewId}/unhide`, { method: 'PATCH', token: adminToken, body: {} });
    expect(unhidden.status).toBe(200);
    expect(unhidden.json.summary).toEqual({ average: 4, count: 1 });
  });

  it('favoritos: adicionar é idempotente, lista é escopada e remover funciona', async () => {
    const anon = await req('/favorites');
    expect(anon.status).toBe(401);

    const added = await req(`/favorites/${productId}`, { method: 'POST', token: buyerToken, body: {} });
    expect([200, 201]).toContain(added.status);
    const again = await req(`/favorites/${productId}`, { method: 'POST', token: buyerToken, body: {} });
    expect([200, 201]).toContain(again.status);

    const mine = await req('/favorites', { token: buyerToken });
    expect(mine.status).toBe(200);
    expect(mine.json.data).toHaveLength(1);
    expect(mine.json.data[0].product.slug).toBe(slug);
    expect(mine.json.data[0].product.rating).toEqual({ average: 4, count: 1 });

    const ids = await req('/favorites/ids', { token: buyerToken });
    expect(ids.json.productIds).toContain(productId);

    // Escopo: outro usuário não vê nem remove o favorito alheio.
    const others = await req('/favorites', { token: strangerToken });
    expect(others.json.data).toHaveLength(0);
    const removeOther = await req(`/favorites/${productId}`, { method: 'DELETE', token: strangerToken });
    expect(removeOther.status).toBe(404);
    expect((await req('/favorites', { token: buyerToken })).json.data).toHaveLength(1);

    const missing = await req('/favorites/produto-inexistente', { method: 'POST', token: buyerToken, body: {} });
    expect(missing.status).toBe(404);

    const removed = await req(`/favorites/${productId}`, { method: 'DELETE', token: buyerToken });
    expect(removed.status).toBe(200);
    expect((await req('/favorites', { token: buyerToken })).json.data).toHaveLength(0);
  });

  it('comprador edita e exclui a própria avaliação; pode avaliar de novo após excluir', async () => {
    const strangerEdit = await req(`/products/${productId}/reviews/me`, {
      method: 'PATCH', token: strangerToken, body: { rating: 1 },
    });
    expect(strangerEdit.status).toBe(404);

    const edited = await req(`/products/${productId}/reviews/me`, {
      method: 'PATCH', token: buyerToken, body: { rating: 5, comment: 'Atualizei: excelente!' },
    });
    expect(edited.status).toBe(200);
    expect(edited.json.rating).toBe(5);
    expect(edited.json.summary).toEqual({ average: 5, count: 1 });

    const list = await req(`/products/${productId}/reviews`);
    expect(list.json.data[0].comment).toContain('excelente');

    const notifs = await req('/notifications?limit=50', { token: producerToken });
    expect(notifs.json.data.map((n: any) => n.type)).toContain('review.updated');

    const strangerDelete = await req(`/products/${productId}/reviews/me`, {
      method: 'DELETE', token: strangerToken,
    });
    expect(strangerDelete.status).toBe(404);

    const deleted = await req(`/products/${productId}/reviews/me`, {
      method: 'DELETE', token: buyerToken,
    });
    expect(deleted.status).toBe(200);
    expect(deleted.json.summary).toEqual({ average: null, count: 0 });

    const status = await req(`/products/${productId}/reviews/me`, { token: buyerToken });
    expect(status.json.canReview).toBe(true);
    expect(status.json.myReview).toBeNull();

    const recreated = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 3, comment: 'Bom, mas pode melhorar.' },
    });
    expect(recreated.status).toBe(201);
    expect(recreated.json.summary).toEqual({ average: 3, count: 1 });
  });

  it('produtor responde à avaliação; comprador é notificado; resposta pode ser removida', async () => {
    const list = await req(`/products/${productId}/reviews`);
    const reviewId = list.json.data[0].id;

    const forbidden = await req(`/products/${productId}/reviews/${reviewId}/reply`, {
      method: 'PATCH', token: buyerToken, body: { reply: 'Eu mesmo respondo.' },
    });
    expect(forbidden.status).toBe(403);

    const replied = await req(`/products/${productId}/reviews/${reviewId}/reply`, {
      method: 'PATCH', token: producerToken, body: { reply: 'Obrigado pelo retorno, vamos melhorar!' },
    });
    expect(replied.status).toBe(200);
    expect(replied.json.producerReply).toContain('Obrigado');

    const publicList = await req(`/products/${productId}/reviews`);
    expect(publicList.json.data[0].producerReply).toContain('vamos melhorar');

    const buyerNotifs = await req('/notifications?limit=50', { token: buyerToken });
    expect(buyerNotifs.json.data.map((n: any) => n.type)).toContain('review.replied');

    const removed = await req(`/products/${productId}/reviews/${reviewId}/reply`, {
      method: 'DELETE', token: producerToken,
    });
    expect(removed.status).toBe(200);
    expect(removed.json.producerReply).toBeNull();

    const again = await req(`/products/${productId}/reviews/${reviewId}/reply`, {
      method: 'PATCH', token: producerToken, body: { reply: 'Nova versão já saiu, confere lá!' },
    });
    expect(again.status).toBe(200);
  });

  it('denúncia entra na fila do admin; arquivar mantém, ocultar resolve e tira da média', async () => {
    const list = await req(`/products/${productId}/reviews`);
    const reviewId = list.json.data[0].id;

    const own = await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: buyerToken, body: { reason: 'SPAM' },
    });
    expect(own.status).toBe(403);

    const anon = await req(`/reviews/${reviewId}/report`, { method: 'POST', body: { reason: 'SPAM' } });
    expect(anon.status).toBe(401);

    const reported = await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: strangerToken, body: { reason: 'OFENSA', details: 'Comentário ofensivo.' },
    });
    expect(reported.status).toBe(201);
    expect(reported.json.status).toBe('OPEN');

    const duplicate = await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: strangerToken, body: { reason: 'SPAM' },
    });
    expect(duplicate.status).toBe(409);

    const forbiddenQueue = await req('/admin/review-reports', { token: buyerToken });
    expect(forbiddenQueue.status).toBe(403);

    const queue = await req('/admin/review-reports', { token: adminToken });
    expect(queue.status).toBe(200);
    const item = queue.json.data.find((r: any) => r.id === reported.json.id);
    expect(item).toBeTruthy();
    expect(item.review.id).toBe(reviewId);
    expect(item.reason).toBe('OFENSA');

    const adminNotifs = await req('/notifications?limit=50', { token: adminToken });
    expect(adminNotifs.json.data.map((n: any) => n.type)).toContain('review.reported');

    // Arquivar (dismiss): avaliação continua pública.
    const dismissed = await req(`/admin/review-reports/${reported.json.id}/resolve`, {
      method: 'PATCH', token: adminToken, body: { action: 'dismiss' },
    });
    expect(dismissed.status).toBe(200);
    expect(dismissed.json.reviewHidden).toBe(false);
    expect((await req(`/products/${productId}/reviews`)).json.data).toHaveLength(1);

    // Denunciar de novo reabre; resolver ocultando tira da lista e da média.
    const reopened = await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: strangerToken, body: { reason: 'FALSO' },
    });
    expect(reopened.status).toBe(201);
    const hidden = await req(`/admin/review-reports/${reopened.json.id}/resolve`, {
      method: 'PATCH', token: adminToken, body: { action: 'hide' },
    });
    expect(hidden.status).toBe(200);
    expect(hidden.json.reviewHidden).toBe(true);
    expect(hidden.json.summary).toEqual({ average: null, count: 0 });
    expect((await req(`/products/${productId}/reviews`)).json.data).toHaveLength(0);

    const again = await req(`/admin/review-reports/${reopened.json.id}/resolve`, {
      method: 'PATCH', token: adminToken, body: { action: 'hide' },
    });
    expect(again.status).toBe(409);

    // Restaura para os próximos testes.
    const unhidden = await req(`/admin/reviews/${reviewId}/unhide`, { method: 'PATCH', token: adminToken, body: {} });
    expect(unhidden.status).toBe(200);
    expect(unhidden.json.summary).toEqual({ average: 3, count: 1 });
  });

  it('marketplace ordena por melhor avaliação e filtra só favoritos do logado', async () => {
    const slugB = `rev-b-${suffix}`;
    const createdB = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Sem Nota ${suffix}`, slug: slugB, description: 'Sem avaliações.', category: 'Teste', type: 'FILE' },
    });
    expect(createdB.status).toBe(201);
    await req(`/products/${createdB.json.id}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 } });
    await req(`/products/${createdB.json.id}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });

    const sorted = await req(`/products?q=${suffix}&sort=rating_desc`);
    expect(sorted.status).toBe(200);
    const slugs = sorted.json.data.map((p: any) => p.slug);
    expect(slugs.indexOf(slug)).toBeLessThan(slugs.indexOf(slugB));
    expect(sorted.json.data.find((p: any) => p.slug === slug).rating).toEqual({ average: 3, count: 1 });

    const anonFavorites = await req('/products?favorites=1');
    expect(anonFavorites.status).toBe(401);

    await req(`/favorites/${productId}`, { method: 'POST', token: buyerToken, body: {} });
    const onlyFavorites = await req(`/products?q=${suffix}&favorites=1`, { token: buyerToken });
    expect(onlyFavorites.status).toBe(200);
    expect(onlyFavorites.json.data.map((p: any) => p.slug)).toEqual([slug]);

    const strangerFavorites = await req(`/products?q=${suffix}&favorites=1`, { token: strangerToken });
    expect(strangerFavorites.json.data).toHaveLength(0);

    await req(`/favorites/${productId}`, { method: 'DELETE', token: buyerToken });
  });

  it('página pública do produtor expõe vitrine e média geral sem dados privados', async () => {
    const bySlug = await req(`/products/public/${slug}`);
    const producerId = bySlug.json.producer.id;
    expect(producerId).toBeTruthy();

    const page = await req(`/producers/${producerId}/public`);
    expect(page.status).toBe(200);
    expect(page.json.name).toContain('Produtor Rev');
    expect(page.json.rating).toEqual({ average: 3, count: 1 });
    expect(page.json.products.map((p: any) => p.slug)).toContain(slug);
    expect(page.json.products.find((p: any) => p.slug === slug).rating).toEqual({ average: 3, count: 1 });
    expect(JSON.stringify(page.json)).not.toContain('passwordHash');
    expect(JSON.stringify(page.json)).not.toContain('@tz.test');

    const missing = await req('/producers/nao-existe/public');
    expect(missing.status).toBe(404);

    const me = await req('/auth/me', { token: strangerToken });
    const notProducer = await req(`/producers/${me.json.id}/public`);
    expect(notProducer.status).toBe(404);
  });
});
