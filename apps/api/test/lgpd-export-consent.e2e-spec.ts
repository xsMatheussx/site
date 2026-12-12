import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { LEGAL_VERSIONS } from '../src/common/legal';

// LGPD: aceite de termos/privacidade com versão no cadastro,
// consentimento de marketing revogável e exportação dos próprios
// dados (JSON/CSV) com escopo estrito ao titular da sessão.
describe('TZ LGPD exportação e consentimento (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  const emailA = `lgpd-a-${suffix}@tz.test`;
  const emailB = `lgpd-b-${suffix}@tz.test`;
  let tokenA: string;
  let tokenB: string;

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

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => { await app?.close(); });

  it('cadastro sem aceitar os termos é recusado', async () => {
    const semAceite = await req('/auth/register', {
      method: 'POST',
      body: { email: `lgpd-sem-${suffix}@tz.test`, name: 'Sem Aceite', password },
    });
    expect(semAceite.status).toBe(400);
    const recusando = await req('/auth/register', {
      method: 'POST',
      body: { email: `lgpd-sem2-${suffix}@tz.test`, name: 'Recusando', password, acceptedTerms: false },
    });
    expect(recusando.status).toBe(400);
  });

  it('cadastro registra consentimentos com versão; marketing reflete a escolha', async () => {
    expect((await req('/auth/register', {
      method: 'POST',
      body: { email: emailA, name: 'LGPD A', password, acceptedTerms: true, marketingConsent: true },
    })).status).toBe(201);
    expect((await req('/auth/register', {
      method: 'POST',
      body: { email: emailB, name: 'LGPD B', password, acceptedTerms: true },
    })).status).toBe(201);
    tokenA = (await req('/auth/login', { method: 'POST', body: { email: emailA, password } })).json.accessToken;
    tokenB = (await req('/auth/login', { method: 'POST', body: { email: emailB, password } })).json.accessToken;

    const consentsA = await req('/account/consents', { token: tokenA });
    expect(consentsA.status).toBe(200);
    const byType = Object.fromEntries(consentsA.json.map((c: any) => [c.type, c]));
    expect(byType.TERMS.version).toBe(LEGAL_VERSIONS.TERMS);
    expect(byType.TERMS.revokedAt).toBeNull();
    expect(byType.PRIVACY.version).toBe(LEGAL_VERSIONS.PRIVACY);
    expect(byType.MARKETING.revokedAt).toBeNull();

    const consentsB = await req('/account/consents', { token: tokenB });
    const marketingB = consentsB.json.find((c: any) => c.type === 'MARKETING');
    expect(marketingB.revokedAt).not.toBeNull();

    // Sem token, nada de consentimentos.
    expect((await req('/account/consents')).status).toBe(401);
  });

  it('marketing pode ser revogado e reativado, com histórico', async () => {
    const off = await req('/account/consents/marketing', { method: 'POST', token: tokenA, body: { granted: false } });
    expect(off.status).toBe(200);
    expect(off.json.marketingConsent).toBe(false);
    const on = await req('/account/consents/marketing', { method: 'POST', token: tokenA, body: { granted: true } });
    expect(on.json.marketingConsent).toBe(true);
    const consents = await req('/account/consents', { token: tokenA });
    const marketing = consents.json.filter((c: any) => c.type === 'MARKETING');
    expect(marketing.length).toBeGreaterThanOrEqual(3);
    expect(marketing[0].revokedAt).toBeNull();
  });

  it('exportação exige senha e traz só dados do próprio titular, sem segredos', async () => {
    // A vira produtor e cria produto identificável.
    await req('/users/me/producer', { method: 'POST', token: tokenA, body: {} });
    tokenA = (await req('/auth/login', { method: 'POST', body: { email: emailA, password } })).json.accessToken;
    const created = await req('/products', {
      method: 'POST', token: tokenA,
      body: { name: `Produto LGPD ${suffix}`, slug: `produto-lgpd-${suffix}`, type: 'FILE', description: 'Produto de teste.', category: 'Teste' },
    });
    expect(created.status).toBe(201);

    expect((await req('/account/export', { method: 'POST', body: { currentPassword: password } })).status).toBe(401);
    expect((await req('/account/export', {
      method: 'POST', token: tokenA, body: { currentPassword: 'senha-errada' },
    })).status).toBe(401);

    const exportedA = await req('/account/export', {
      method: 'POST', token: tokenA, body: { currentPassword: password },
    });
    expect(exportedA.status).toBe(200);
    expect(exportedA.headers.get('content-disposition')).toContain('tz-meus-dados.json');
    expect(exportedA.json.account.email).toBe(emailA);
    expect(exportedA.json.products.some((p: any) => p.slug === `produto-lgpd-${suffix}`)).toBe(true);
    expect(exportedA.json.consents.length).toBeGreaterThanOrEqual(3);
    for (const secret of ['passwordHash', 'totpSecret', 'tokenHash', 'accessTokenHash', 'rawResponse', 'storageKey']) {
      expect(exportedA.text).not.toContain(secret);
    }
    expect(exportedA.text).not.toContain(emailB);

    // B não enxerga nada de A na própria exportação.
    const exportedB = await req('/account/export', {
      method: 'POST', token: tokenB, body: { currentPassword: password },
    });
    expect(exportedB.status).toBe(200);
    expect(exportedB.json.account.email).toBe(emailB);
    expect(exportedB.text).not.toContain(emailA);
    expect(exportedB.text).not.toContain(`produto-lgpd-${suffix}`);
  });

  it('exportação em CSV vem como anexo com as seções do titular', async () => {
    const csv = await req('/account/export.csv', {
      method: 'POST', token: tokenA, body: { currentPassword: password },
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.headers.get('content-disposition')).toContain('tz-meus-dados.csv');
    expect(csv.text).toContain('secao,id,data,resumo,valor_centavos,status');
    expect(csv.text).toContain('consentimento');
    expect(csv.text).toContain(emailA);
    expect(csv.text).not.toContain(emailB);
    expect(csv.text).not.toContain('passwordHash');
  });
});
