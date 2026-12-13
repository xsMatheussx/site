import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import { cleanPath, deviceFromUserAgent, ipHashForDay } from '../src/modules/analytics/analytics.service';

// Revisão de segurança + analytics de visitantes com consentimento
// (LGPD), decisão do dono em 2026-12-13.

describe('analytics helpers (unitário)', () => {
  it('caminho sem query e sem token de acesso', () => {
    expect(cleanPath('/product/ebook?utm_source=x&email=a@b.c')).toBe('/product/ebook');
    expect(cleanPath('/access/segredo123')).toBe('/access/[token]');
    expect(cleanPath('https://evil.example/x')).toBeNull();
  });

  it('aparelho pelo user-agent', () => {
    expect(deviceFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)')).toBe('mobile');
    expect(deviceFromUserAgent('Mozilla/5.0 (iPad; CPU OS 17_0)')).toBe('tablet');
    expect(deviceFromUserAgent('Mozilla/5.0 (X11; Linux x86_64)')).toBe('desktop');
  });

  it('hash de IP muda por dia (não acompanha a pessoa)', () => {
    expect(ipHashForDay('203.0.113.9', '2026-12-13')).not.toBe(
      ipHashForDay('203.0.113.9', '2026-12-14'),
    );
    expect(ipHashForDay('203.0.113.9', '2026-12-13')).toBe(
      ipHashForDay('203.0.113.9', '2026-12-13'),
    );
  });
});

describe('segurança + analytics (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let userToken: string;

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
    prisma = app.get(PrismaService);
    const adminEmail = `sec-admin-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Segurança');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;
    userToken = (await registerAndLogin(`sec-user-${suffix}@tz.test`, 'Usuário Segurança')).json.accessToken;
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('analytics exige consentimento e recusa campo sensível extra', async () => {
    const semConsentimento = await req('/analytics/events', {
      method: 'POST',
      body: { consent: false, type: 'PAGE_VIEW', path: '/', visitorId: 'visitante-teste-1' },
    });
    expect(semConsentimento.status).toBe(400);

    const comSenha = await req('/analytics/events', {
      method: 'POST',
      body: {
        consent: true, type: 'PAGE_VIEW', path: '/', visitorId: 'visitante-teste-1',
        password: 'nao-pode-entrar',
      },
    });
    expect(comSenha.status).toBe(400);
    expect(await prisma.visitorEvent.count()).toBe(0);
  }, 90000);

  it('analytics grava agregado sem IP cru e admin enxerga os números', async () => {
    const visitorId = `visitante-${suffix}`;
    for (const body of [
      { type: 'PAGE_VIEW', path: '/', utmSource: 'instagram', device: 'mobile' },
      { type: 'PRODUCT_VIEW', path: '/product/ebook-teste', productSlug: 'ebook-teste', device: 'mobile' },
      { type: 'CHECKOUT_START', path: '/checkout', productSlug: 'ebook-teste', device: 'mobile' },
      { type: 'PURCHASE', path: '/checkout', productSlug: 'ebook-teste', device: 'mobile' },
    ]) {
      const res = await req('/analytics/events', {
        method: 'POST',
        body: { consent: true, consentVersion: 'cookies-2026-12-13', visitorId, ...body },
      });
      expect([200, 201]).toContain(res.status);
    }

    const stored = await prisma.visitorEvent.findMany();
    expect(stored).toHaveLength(4);
    for (const event of stored) {
      expect(event.visitorHash).not.toContain(visitorId);
      expect(event.ipHash).toBeTruthy();
      expect(event.ipHash).not.toContain('127.0.0.1');
    }

    // Só admin vê o painel.
    expect((await req('/admin/analytics?days=30', { token: userToken })).status).toBe(403);
    expect((await req('/admin/analytics?days=30')).status).toBe(401);

    const summary = await req('/admin/analytics?days=30', { token: adminToken });
    expect(summary.status).toBe(200);
    expect(summary.json.totals).toMatchObject({
      PAGE_VIEW: 1, PRODUCT_VIEW: 1, CHECKOUT_START: 1, PURCHASE: 1,
      uniqueVisitors: 1, checkoutConversionRate: 1,
    });
    expect(summary.json.topProducts).toEqual([{ productSlug: 'ebook-teste', views: 1 }]);
    expect(summary.json.byUtmSource).toEqual([{ utmSource: 'instagram', events: 1 }]);
    expect(summary.json.byDevice).toEqual([{ device: 'mobile', events: 4 }]);
    expect(JSON.stringify(summary.json)).not.toContain(visitorId);
  }, 90000);

  it('sessão não devolve CPF/endereço/chave Pix do perfil', async () => {
    await req('/account/payout-data', {
      method: 'PATCH', token: userToken,
      body: {
        legalName: 'Pessoa Teste da Silva', document: '52998224725',
        birthDate: '1990-05-10', zipCode: '90010000', street: 'Rua Teste',
        addressNumber: '123', neighborhood: 'Centro', city: 'Porto Alegre',
        state: 'RS', pixKey: 'receber@pix.test',
      },
    });
    const login = await req('/auth/login', {
      method: 'POST',
      body: { email: `sec-user-${suffix}@tz.test`, password },
    });
    expect(login.status).toBe(200);
    const serialized = JSON.stringify(login.json);
    expect(serialized).not.toContain('52998224725');
    expect(serialized).not.toContain('receber@pix.test');
    expect(serialized).not.toContain('Rua Teste');
  }, 90000);

  it('upload de arquivo executável/HTML é recusado', async () => {
    const producerEmail = `sec-prod-${suffix}@tz.test`;
    let producerToken = (await registerAndLogin(producerEmail, 'Produtor Segurança')).json.accessToken;
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = (await req('/auth/login', { method: 'POST', body: { email: producerEmail, password } })).json.accessToken;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: {
        name: 'Produto Segurança', slug: `sec-produto-${suffix}`,
        description: 'Produto do teste de upload.', category: 'Teste', type: 'FILE',
      },
    });
    expect(created.status).toBe(201);

    const form = new FormData();
    form.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'produto.html');
    const res = await fetch(`${base}/api/v1/products/${created.json.id}/upload`, {
      method: 'POST',
      headers: { authorization: `Bearer ${producerToken}` },
      body: form,
    });
    expect(res.status).toBe(400);
  }, 90000);
});
