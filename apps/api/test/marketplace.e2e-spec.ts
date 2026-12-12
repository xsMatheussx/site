import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';

// Marketplace público: busca, filtro por categoria, ordenação e paginação.
describe('TZ marketplace busca/filtro/ordenação (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  const marker = `zebra${suffix}`;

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

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();

    const email = `market-${suffix}@tz.test`;
    await req('/auth/register', { method: 'POST', body: { email, name: 'Market Teste', password, acceptedTerms: true } });
    let token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    await req('/users/me/producer', { method: 'POST', token, body: {} });
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;

    const fixtures = [
      { name: `${marker} Curso Caro`, category: `CatA-${suffix}`, price: 30000 },
      { name: `${marker} Ebook Barato`, category: `CatA-${suffix}`, price: 5000 },
      { name: `${marker} Planilha Média`, category: `CatB-${suffix}`, price: 15000 },
    ];
    for (const [i, f] of fixtures.entries()) {
      const created = await req('/products', {
        method: 'POST', token,
        body: { name: f.name, slug: `${marker}-${i}`, description: `Produto ${marker} para teste de marketplace.`, category: f.category, type: 'FILE' },
      });
      expect(created.status).toBe(201);
      const offer = await req(`/products/${created.json.id}/offers`, {
        method: 'POST', token, body: { name: 'Oferta', price: f.price },
      });
      expect(offer.status).toBe(201);
      const pub = await req(`/products/${created.json.id}`, { method: 'PATCH', token, body: { status: 'PUBLISHED' } });
      expect(pub.status).toBe(200);
    }
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('busca por termo encontra só os produtos do marcador', async () => {
    const res = await req(`/products?q=${marker}`);
    expect(res.status).toBe(200);
    expect(res.json.meta.total).toBe(3);
    expect(res.json.data.every((p: any) => p.name.includes(marker))).toBe(true);
    // Facetas incluem as categorias criadas
    const cats = res.json.meta.categories.map((c: any) => c.name);
    expect(cats).toContain(`CatA-${suffix}`);
    expect(cats).toContain(`CatB-${suffix}`);
  });

  it('filtro por categoria (case-insensitive) restringe o resultado', async () => {
    const res = await req(`/products?q=${marker}&category=cata-${suffix}`);
    expect(res.json.meta.total).toBe(2);
  });

  it('ordenação por preço asc/desc e por nome', async () => {
    const asc = await req(`/products?q=${marker}&sort=price_asc`);
    expect(asc.json.data.map((p: any) => p.offers[0].price)).toEqual([5000, 15000, 30000]);
    const desc = await req(`/products?q=${marker}&sort=price_desc`);
    expect(desc.json.data.map((p: any) => p.offers[0].price)).toEqual([30000, 15000, 5000]);
    const byName = await req(`/products?q=${marker}&sort=name`);
    const names = byName.json.data.map((p: any) => p.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  });

  it('paginação respeita page/limit e reporta pages', async () => {
    const p1 = await req(`/products?q=${marker}&sort=price_asc&limit=2&page=1`);
    expect(p1.json.data).toHaveLength(2);
    expect(p1.json.meta).toMatchObject({ page: 1, limit: 2, total: 3, pages: 2 });
    const p2 = await req(`/products?q=${marker}&sort=price_asc&limit=2&page=2`);
    expect(p2.json.data).toHaveLength(1);
    expect(p2.json.data[0].offers[0].price).toBe(30000);
  });

  it('query inválida é recusada (sort/limit) e termo sem resultado volta vazio', async () => {
    expect((await req('/products?sort=banana')).status).toBe(400);
    expect((await req('/products?limit=999')).status).toBe(400);
    const none = await req(`/products?q=naoexiste-${suffix}`);
    expect(none.status).toBe(200);
    expect(none.json.meta.total).toBe(0);
    expect(none.json.data).toEqual([]);
  });

  it('produto público por slug; slug inexistente é 404', async () => {
    const ok = await req(`/products/public/${marker}-1`);
    expect(ok.status).toBe(200);
    expect(ok.json.slug).toBe(`${marker}-1`);
    expect(JSON.stringify(ok.json)).not.toContain('passwordHash');
    expect((await req(`/products/public/naoexiste-${suffix}`)).status).toBe(404);
  });
});
