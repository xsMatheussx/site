import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';

// Conta do comprador (perfil/senha/sessões) e cliques de afiliado,
// contra o banco de desenvolvimento, dados únicos por execução.
describe('TZ conta e cliques (e2e)', () => {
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
        ...(opts.headers ?? {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text };
  }

  async function registerAndLogin(email: string, name: string, pwd = password) {
    const reg = await req('/auth/register', { method: 'POST', body: { email, name, password: pwd, acceptedTerms: true } });
    expect(reg.status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password: pwd } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => { await app?.close(); });

  it('perfil: lê, atualiza nome/bio/telefone e não vaza hash', async () => {
    const email = `conta-${suffix}@tz.test`;
    const token = await registerAndLogin(email, 'Comprador Conta');

    const me = await req('/account/me', { token });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe(email);
    expect(JSON.stringify(me.json)).not.toContain('passwordHash');

    const updated = await req('/account/profile', {
      method: 'PATCH', token,
      body: { name: 'Comprador Atualizado', bio: 'Bio de teste', phone: '(51) 99999-0000' },
    });
    expect(updated.status).toBe(200);
    expect(updated.json.name).toBe('Comprador Atualizado');
    expect(updated.json.profile.bio).toBe('Bio de teste');
    expect(updated.json.profile.phone).toBe('(51) 99999-0000');

    expect((await req('/account/me')).status).toBe(401);
    expect((await req('/account/profile', { method: 'PATCH', token, body: { name: 'x' } })).status).toBe(400);
  }, 60000);

  it('segurança: troca senha com a atual, revoga sessões e lista sessões', async () => {
    const email = `seguranca-${suffix}@tz.test`;
    const token = await registerAndLogin(email, 'Comprador Segurança');

    const sessions = await req('/account/sessions', { token });
    expect(sessions.status).toBe(200);
    expect(sessions.json.length).toBeGreaterThan(0);
    expect(JSON.stringify(sessions.json)).not.toContain('tokenHash');

    const wrong = await req('/account/change-password', {
      method: 'POST', token, body: { currentPassword: 'errada-123', newPassword: 'nova-senha-456' },
    });
    expect(wrong.status).toBe(401);

    const changed = await req('/account/change-password', {
      method: 'POST', token, body: { currentPassword: password, newPassword: 'nova-senha-456' },
    });
    expect(changed.status).toBe(200);

    // Sessões de refresh foram encerradas na troca.
    const after = await req('/account/sessions', { token });
    expect(after.json).toHaveLength(0);

    // Senha antiga não entra mais; a nova entra.
    expect((await req('/auth/login', { method: 'POST', body: { email, password } })).status).toBe(401);
    const relogin = await req('/auth/login', { method: 'POST', body: { email, password: 'nova-senha-456' } });
    expect(relogin.status).toBe(200);

    // Revogar sessão individual e todas.
    const token2 = relogin.json.accessToken;
    const list = await req('/account/sessions', { token: token2 });
    expect(list.json.length).toBeGreaterThan(0);
    const revoked = await req(`/account/sessions/${list.json[0].id}`, { method: 'DELETE', token: token2 });
    expect(revoked.status).toBe(200);
    expect((await req('/account/sessions/inexistente', { method: 'DELETE', token: token2 })).status).toBe(404);
    const all = await req('/account/sessions/revoke-all', { method: 'POST', token: token2, body: {} });
    expect(all.status).toBe(200);
    expect((await req('/account/sessions', { token: token2 })).json).toHaveLength(0);
  }, 60000);

  it('cliques: captura pública conta só link válido e lista é do dono', async () => {
    // Produtor + produto publicado + programa
    let producerToken = await registerAndLogin(`prod-clique-${suffix}@tz.test`, 'Produtor Clique');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = (await req('/auth/login', { method: 'POST', body: { email: `prod-clique-${suffix}@tz.test`, password } })).json.accessToken;
    const slug = `produto-clique-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Clique', slug, description: 'Produto para teste de cliques.', category: 'Teste', type: 'FILE' },
    });
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 30, approvalMode: 'AUTO' },
    });

    // Afiliado + link
    let affiliateToken = await registerAndLogin(`afil-clique-${suffix}@tz.test`, 'Afiliado Clique');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = (await req('/auth/login', { method: 'POST', body: { email: `afil-clique-${suffix}@tz.test`, password } })).json.accessToken;
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });
    expect([200, 201]).toContain(link.status);
    const code = link.json.code;

    // Captura pública: código válido conta, inválido não quebra nem conta.
    // Antifraude: mesmo visitante (IP+UA) na janela conta uma vez só;
    // visitante diferente conta de novo.
    expect((await req('/affiliates/click', { method: 'POST', body: { code }, headers: { 'user-agent': 'Visitante-A' } })).json).toEqual({ ok: true });
    expect((await req('/affiliates/click', { method: 'POST', body: { code }, headers: { 'user-agent': 'Visitante-A' } })).json).toEqual({ ok: true, deduped: true });
    expect((await req('/affiliates/click', { method: 'POST', body: { code }, headers: { 'user-agent': 'Visitante-B' } })).json).toEqual({ ok: true });
    expect((await req('/affiliates/click', { method: 'POST', body: { code: 'nao-existe' } })).json).toEqual({ ok: false });

    const clicks = await req('/affiliates/clicks', { token: affiliateToken });
    expect(clicks.status).toBe(200);
    expect(clicks.json.meta.total).toBe(2);
    expect(clicks.json.data).toHaveLength(2);
    expect(JSON.stringify(clicks.json)).toContain(slug);
    // Hash de visitante nunca sai na API.
    expect(JSON.stringify(clicks.json)).not.toContain('visitorHash');

    // Paginação na listagem de cliques.
    const page2 = await req('/affiliates/clicks?page=2&limit=1', { token: affiliateToken });
    expect(page2.json.data).toHaveLength(1);
    expect(page2.json.meta).toMatchObject({ page: 2, limit: 1, total: 2, pages: 2 });

    // Outro afiliado não vê os cliques.
    let otherToken = await registerAndLogin(`afil-clique-outro-${suffix}@tz.test`, 'Outro Afiliado');
    await req('/affiliates/enable', { method: 'POST', token: otherToken, body: {} });
    otherToken = (await req('/auth/login', { method: 'POST', body: { email: `afil-clique-outro-${suffix}@tz.test`, password } })).json.accessToken;
    const other = await req('/affiliates/clicks', { token: otherToken });
    expect(other.json.meta.total).toBe(0);
  }, 60000);
});
