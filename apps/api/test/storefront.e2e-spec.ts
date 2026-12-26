import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import { ProductsService } from '../src/modules/products/products.service';

// Vitrine pública agregada (GET /products/storefront) e página pública
// enriquecida (GET /products/public/:slug): seções só com dado real
// (venda APPROVED não reembolsada, avaliação visível, programa ligado),
// rascunho/arquivado nunca aparece e nenhum campo interno vaza.
// O banco é compartilhado com as outras suítes, então o cenário usa
// suffix único e valores extremos (30/20/10 vendas, média 5 com 10
// avaliações) e as asserções são de ordem relativa + contagem exata
// dos produtos do cenário, nunca de seção global vazia.
describe('Vitrine pública: storefront e produto por slug (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const catA = `Acao-${suffix}`;
  const catB = `RPG-${suffix}`;
  const catDraft = `Draft-${suffix}`;
  const slug = (name: string) => `vitrine-${name}-${suffix}`;
  const ids: Record<string, string> = {};
  let producerId: string;
  let draftOnlyProducerId: string;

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

  const indexOfSlug = (list: any[], productSlug: string) =>
    list.findIndex((p) => p.slug === productSlug);

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const producer = await prisma.user.create({
      data: {
        email: `prod-vitrine-${suffix}@tz.test`, name: 'Produtor Vitrine',
        passwordHash: 'hash-de-teste', roles: ['PRODUCER'],
      },
    });
    producerId = producer.id;
    const draftOnlyProducer = await prisma.user.create({
      data: {
        email: `prod-draft-vitrine-${suffix}@tz.test`, name: 'Produtor Só Rascunho',
        passwordHash: 'hash-de-teste', roles: ['PRODUCER'],
      },
    });
    draftOnlyProducerId = draftOnlyProducer.id;
    const buyer = await prisma.user.create({
      data: {
        email: `comprador-vitrine-${suffix}@tz.test`, name: 'Comprador Vitrine',
        passwordHash: 'hash-de-teste', roles: ['BUYER'],
      },
    });
    const org = await prisma.organization.create({
      data: { name: 'Org Vitrine', slug: `org-vitrine-${suffix}`, createdById: producer.id },
    });
    const draftOrg = await prisma.organization.create({
      data: { name: 'Org Draft Vitrine', slug: `org-draft-vitrine-${suffix}`, createdById: draftOnlyProducer.id },
    });
    const customer = await prisma.customer.create({
      data: { name: 'Cliente Vitrine', email: `cliente-vitrine-${suffix}@tz.test` },
    });

    const now = Date.now();
    const minutesAgo = (m: number) => new Date(now - m * 60 * 1000);

    async function makeProduct(
      key: string,
      data: {
        category: string;
        status?: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
        publishedAt?: Date;
        type?: 'GAME_KEY' | 'FILE';
        producer?: string;
        organization?: string;
      },
    ) {
      const type = data.type ?? 'GAME_KEY';
      const product = await prisma.product.create({
        data: {
          producerId: data.producer ?? producer.id,
          organizationId: data.organization ?? org.id,
          name: `Jogo Vitrine ${key} ${suffix}`,
          slug: slug(key),
          description: 'Jogo digital com entrega de key após o pagamento.',
          category: data.category,
          type,
          platform: type === 'GAME_KEY' ? 'STEAM' : null,
          status: data.status ?? 'PUBLISHED',
          publishedAt: data.publishedAt ?? null,
        },
      });
      ids[key] = product.id;
      return product;
    }

    // Publicados do cenário (recência decrescente: fresh é o mais novo).
    await makeProduct('fresh', { category: catB, publishedAt: minutesAgo(0), type: 'FILE' });
    await makeProduct('best3', { category: catB, publishedAt: minutesAgo(1) });
    await makeProduct('best2', { category: catA, publishedAt: minutesAgo(2) });
    await makeProduct('best1', { category: catA, publishedAt: minutesAgo(3) });
    await makeProduct('sibling', { category: catA, publishedAt: minutesAgo(4) });
    await makeProduct('refunded', { category: catB, publishedAt: minutesAgo(5) });
    // Nunca podem aparecer: rascunho/arquivado, mesmo com venda,
    // avaliação, programa e data recente "melhores" que os publicados.
    await makeProduct('draft', { category: catDraft, status: 'DRAFT', publishedAt: minutesAgo(0) });
    await makeProduct('draftSameCat', { category: catA, status: 'DRAFT', publishedAt: minutesAgo(0) });
    await makeProduct('archived', { category: catDraft, status: 'ARCHIVED', publishedAt: minutesAgo(0) });
    await makeProduct('draftOnly', {
      category: catDraft, status: 'DRAFT',
      producer: draftOnlyProducer.id, organization: draftOrg.id,
    });

    // Ofertas do best1: menor ativa é 5000; a de 100 está inativa e a
    // de 7000 só aparece na página do produto (todas as ativas).
    await prisma.offer.createMany({
      data: [
        { productId: ids.best1, name: 'Padrão', price: 5000, status: 'ACTIVE' },
        { productId: ids.best1, name: 'Deluxe', price: 7000, status: 'ACTIVE' },
        { productId: ids.best1, name: 'Antiga', price: 100, status: 'INACTIVE' },
        { productId: ids.best2, name: 'Padrão', price: 6000, status: 'ACTIVE' },
        { productId: ids.best3, name: 'Padrão', price: 4000, status: 'ACTIVE' },
        { productId: ids.fresh, name: 'Padrão', price: 3000, status: 'ACTIVE' },
      ],
    });

    // Uma key disponível no best1 (disponibilidade pública sem expor a key).
    await prisma.keyUnit.create({
      data: {
        productId: ids.best1, organizationId: org.id, platform: 'STEAM',
        keyHash: `hash-vitrine-${suffix}`, keyCiphertext: 'cifrado-de-teste',
        keyLast4: '1234', status: 'AVAILABLE',
      },
    });

    async function makeSales(
      productKey: string, count: number,
      orderStatus: 'PAID' | 'REFUNDED' = 'PAID', saleStatus = 'APPROVED',
    ) {
      const orders = await prisma.order.createManyAndReturn({
        data: Array.from({ length: count }, () => ({
          customerId: customer.id, productId: ids[productKey],
          status: orderStatus, amount: 5000, total: 5000,
        })),
        select: { id: true },
      });
      await prisma.sale.createMany({
        data: orders.map((order) => ({
          orderId: order.id, productId: ids[productKey],
          producerId: producer.id, organizationId: org.id,
          amount: 5000, status: saleStatus,
        })),
      });
    }

    await makeSales('best1', 30);
    await makeSales('best2', 20);
    await makeSales('best3', 10);
    // Só reembolso/cancelamento: não é venda real para a vitrine.
    await makeSales('refunded', 5, 'REFUNDED');
    await makeSales('refunded', 3, 'PAID', 'CANCELED');
    await makeSales('draft', 99);
    await makeSales('archived', 50);

    async function makeReviews(productKey: string, ratings: number[]) {
      const orders = await prisma.order.createManyAndReturn({
        data: ratings.map(() => ({
          customerId: customer.id, productId: ids[productKey],
          status: 'PAID' as const, amount: 5000, total: 5000,
        })),
        select: { id: true },
      });
      await prisma.productReview.createMany({
        data: orders.map((order, i) => ({
          productId: ids[productKey], userId: buyer.id,
          orderId: order.id, rating: ratings[i],
        })),
      });
    }

    await makeReviews('best1', Array(10).fill(5));
    await makeReviews('best2', [5, 5, 4, 4]);
    await makeReviews('draft', Array(20).fill(5));

    // Programas: best1 ligado; draft ligado mas produto não publicado;
    // fresh desligado (criado por último: se vazasse, estaria no topo).
    await prisma.affiliateProgram.create({
      data: {
        productId: ids.best1, commissionType: 'PERCENTAGE', commissionValue: 40,
        approvalMode: 'MANUAL', rules: 'Sem spam e sem tráfego incentivado.',
        enabled: true, active: true,
      },
    });
    await prisma.affiliateProgram.create({
      data: {
        productId: ids.draft, commissionType: 'PERCENTAGE', commissionValue: 90,
        enabled: true, active: true,
      },
    });
    await prisma.affiliateProgram.create({
      data: {
        productId: ids.fresh, commissionType: 'FIXED', commissionValue: 1000,
        enabled: false, active: true,
      },
    });
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });

  it('storefront público: seções reais, ordenação e isolamento', async () => {
    const res = await req('/products/storefront');
    expect(res.status).toBe(200);
    const store = res.json;
    expect(Object.keys(store).sort()).toEqual([
      'affiliateOpportunities', 'bestSellers', 'categories', 'featured',
      'featuredProducers', 'newReleases', 'recommended',
    ]);

    // Mais vendidos: só venda real, contagem exata e ordem decrescente.
    const best = store.bestSellers;
    expect(best.every((p: any) => p.salesCount > 0)).toBe(true);
    expect(best.map((p: any) => p.salesCount)).toEqual(
      [...best.map((p: any) => p.salesCount)].sort((a: number, b: number) => b - a),
    );
    expect(indexOfSlug(best, slug('best1'))).toBeGreaterThanOrEqual(0);
    expect(indexOfSlug(best, slug('best1'))).toBeLessThan(indexOfSlug(best, slug('best2')));
    expect(indexOfSlug(best, slug('best2'))).toBeLessThan(indexOfSlug(best, slug('best3')));
    expect(best[indexOfSlug(best, slug('best1'))].salesCount).toBe(30);
    expect(best[indexOfSlug(best, slug('best2'))].salesCount).toBe(20);
    expect(best[indexOfSlug(best, slug('best3'))].salesCount).toBe(10);
    // Sem venda real não entra: fresh/sibling (zero), refunded (só
    // reembolso/cancelada), draft/archived (não publicados).
    for (const key of ['fresh', 'sibling', 'refunded', 'draft', 'archived']) {
      expect(indexOfSlug(best, slug(key))).toBe(-1);
    }

    // Resumo público do best1: shape fechado, menor oferta ativa,
    // avaliação real e disponibilidade de key sem expor a key.
    const best1 = best[indexOfSlug(best, slug('best1'))];
    expect(Object.keys(best1).sort()).toEqual([
      'category', 'coverUrl', 'description', 'id', 'keyAvailability', 'name',
      'offers', 'platform', 'producer', 'publishedAt', 'rating', 'salesCount',
      'slug', 'type',
    ]);
    expect(Object.keys(best1.producer).sort()).toEqual(['id', 'name']);
    expect(best1.producer.id).toBe(producerId);
    expect(best1.offers).toHaveLength(1);
    expect(best1.offers[0].price).toBe(5000);
    expect(best1.rating).toEqual({ average: 5, count: 10 });
    expect(best1.keyAvailability).toMatchObject({ platform: 'STEAM', inStock: true });

    // Recomendados: só avaliado de verdade, média/contagem decrescentes.
    const recommended = store.recommended;
    expect(recommended.every((p: any) => p.rating.count > 0 && p.rating.average !== null)).toBe(true);
    for (let i = 1; i < recommended.length; i++) {
      const prev = recommended[i - 1].rating;
      const curr = recommended[i].rating;
      expect(
        prev.average > curr.average ||
          (prev.average === curr.average && prev.count >= curr.count),
      ).toBe(true);
    }
    expect(indexOfSlug(recommended, slug('best1'))).toBeGreaterThanOrEqual(0);
    expect(indexOfSlug(recommended, slug('best1'))).toBeLessThan(indexOfSlug(recommended, slug('best2')));
    expect(recommended[indexOfSlug(recommended, slug('best2'))].rating).toEqual({ average: 4.5, count: 4 });
    for (const key of ['best3', 'fresh', 'draft', 'archived']) {
      expect(indexOfSlug(recommended, slug(key))).toBe(-1);
    }

    // Destaques: avaliado antes de não avaliado; best1 antes de best2.
    const featured = store.featured;
    expect(indexOfSlug(featured, slug('best1'))).toBeGreaterThanOrEqual(0);
    expect(indexOfSlug(featured, slug('best1'))).toBeLessThan(indexOfSlug(featured, slug('best2')));
    for (let i = 1; i < featured.length; i++) {
      expect(featured[i - 1].rating.count === 0 && featured[i].rating.count > 0).toBe(false);
    }
    for (const key of ['draft', 'archived']) {
      expect(indexOfSlug(featured, slug(key))).toBe(-1);
    }

    // Lançamentos: o mais recente do cenário abre a seção e a ordem
    // relativa dos presentes segue publishedAt decrescente.
    const releases = store.newReleases;
    expect(releases[0].slug).toBe(slug('fresh'));
    const releaseOrder = ['fresh', 'best3', 'best2', 'best1', 'sibling', 'refunded']
      .map((key) => indexOfSlug(releases, slug(key)))
      .filter((index) => index >= 0);
    expect(releaseOrder).toEqual([...releaseOrder].sort((a, b) => a - b));
    for (const key of ['draft', 'archived']) {
      expect(indexOfSlug(releases, slug(key))).toBe(-1);
    }

    // Categorias: contagem só de publicado; categoria só de
    // rascunho/arquivado não existe para a vitrine.
    expect(store.categories.find((c: any) => c.name === catA)?.count).toBe(3);
    expect(store.categories.find((c: any) => c.name === catB)?.count).toBe(3);
    expect(store.categories.find((c: any) => c.name === catDraft)).toBeUndefined();

    // Oportunidades de afiliado: programa ligado em publicado, com
    // comissão e prazo da comissão rotulado como tal.
    const opportunity = store.affiliateOpportunities.find(
      (o: any) => o.product.slug === slug('best1'),
    );
    expect(opportunity).toBeDefined();
    expect(opportunity.commissionType).toBe('PERCENTAGE');
    expect(opportunity.commissionValue).toBe(40);
    expect(opportunity.approvalMode).toBe('MANUAL');
    const rawGuarantee = Number(process.env.COMMISSION_GUARANTEE_DAYS ?? 7);
    expect(opportunity.commissionGuaranteeDays).toBe(
      Number.isFinite(rawGuarantee) && rawGuarantee >= 0 ? Math.floor(rawGuarantee) : 7,
    );
    expect(opportunity.product.offers[0].price).toBe(5000);
    expect(
      store.affiliateOpportunities.some((o: any) => o.product.slug === slug('fresh')),
    ).toBe(false);
    expect(
      store.affiliateOpportunities.some((o: any) => o.product.slug === slug('draft')),
    ).toBe(false);

    // Produtores em destaque: contagens reais (6 publicados, 60 vendas
    // reais; reembolso/rascunho/arquivado fora) e quem só tem rascunho
    // não aparece.
    const featuredProducer = store.featuredProducers.find((p: any) => p.id === producerId);
    expect(featuredProducer).toMatchObject({ productsCount: 6, salesCount: 60 });
    expect(store.featuredProducers.some((p: any) => p.id === draftOnlyProducerId)).toBe(false);
    expect(
      store.featuredProducers.every((p: any) => p.productsCount > 0 || p.salesCount > 0),
    ).toBe(true);

    // Nenhum campo interno ou produto não publicado vaza na resposta.
    const raw = JSON.stringify(store);
    for (const forbidden of [
      'producerId', 'organizationId', 'keyHash', 'keyCiphertext',
      'passwordHash', slug('draft'), slug('archived'), slug('draftSameCat'),
    ]) {
      expect(raw).not.toContain(forbidden);
    }
  }, 60000);

  it('publicBySlug: relacionados, programa de afiliado e ofertas ativas', async () => {
    const res = await req(`/products/public/${slug('best1')}`);
    expect(res.status).toBe(200);
    const product = res.json;
    // Todas as ofertas ativas, ordenadas por preço (inativa fora).
    expect(product.offers.map((o: any) => o.price)).toEqual([5000, 7000]);
    expect(product.rating).toEqual({ average: 5, count: 10 });
    expect(product.keyAvailability).toMatchObject({ platform: 'STEAM', inStock: true });
    expect(product.affiliateProgram).toMatchObject({
      commissionType: 'PERCENTAGE',
      commissionValue: 40,
      approvalMode: 'MANUAL',
      rules: 'Sem spam e sem tráfego incentivado.',
    });
    expect(typeof product.affiliateProgram.commissionGuaranteeDays).toBe('number');
    // Sem garantia de compra inventada no nível do produto.
    expect(product).not.toHaveProperty('guaranteeDays');

    // Relacionados: mesma categoria primeiro (recente antes), sem o
    // próprio produto, sem rascunho da mesma categoria, no máximo 6.
    const related = product.related;
    expect(related.length).toBeLessThanOrEqual(6);
    expect(related[0].slug).toBe(slug('best2'));
    expect(related[1].slug).toBe(slug('sibling'));
    expect(indexOfSlug(related, slug('best1'))).toBe(-1);
    expect(indexOfSlug(related, slug('draftSameCat'))).toBe(-1);
    expect(indexOfSlug(related, slug('draft'))).toBe(-1);
    expect(indexOfSlug(related, slug('archived'))).toBe(-1);
    expect(Object.keys(related[0]).sort()).toEqual([
      'category', 'coverUrl', 'description', 'id', 'keyAvailability', 'name',
      'offers', 'platform', 'producer', 'publishedAt', 'rating', 'slug', 'type',
    ]);
    const raw = JSON.stringify(product);
    for (const forbidden of ['producerId', 'organizationId', 'keyHash', 'keyCiphertext']) {
      expect(raw).not.toContain(forbidden);
    }

    // Programa desligado não aparece; produto FILE não tem key.
    const fresh = await req(`/products/public/${slug('fresh')}`);
    expect(fresh.status).toBe(200);
    expect(fresh.json.affiliateProgram).toBeNull();
    expect(fresh.json.keyAvailability).toBeNull();
    expect(fresh.json.rating).toEqual({ average: null, count: 0 });

    // Rascunho e arquivado não têm página pública.
    expect((await req(`/products/public/${slug('draft')}`)).status).toBe(404);
    expect((await req(`/products/public/${slug('archived')}`)).status).toBe(404);
  }, 60000);

  it('sem dado nenhum, toda seção volta vazia (nada inventado)', async () => {
    const emptyPrisma = {
      $queryRaw: async () => [],
      product: { findMany: async () => [], groupBy: async () => [] },
      affiliateProgram: { findMany: async () => [] },
      sale: { groupBy: async () => [] },
      user: { findMany: async () => [] },
    };
    const service = new ProductsService(
      emptyPrisma as any,
      { ratingSummaries: async () => new Map() } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { publicAvailability: async () => null } as any,
    );
    await expect(service.storefront()).resolves.toEqual({
      featured: [],
      bestSellers: [],
      newReleases: [],
      recommended: [],
      categories: [],
      affiliateOpportunities: [],
      featuredProducers: [],
    });
  });
});
