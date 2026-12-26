process.env.EXPOSE_DEV_TOKENS = 'true';
process.env.KEY_ENCRYPTION_KEY =
  process.env.KEY_ENCRYPTION_KEY || 'hardening-test-key-0123456789abcdef';
process.env.JOBS_WORKER = 'off';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import cookieParser from 'cookie-parser';
import { createHmac } from 'node:crypto';
import { createServer, Server } from 'node:http';
import { AppModule } from '../src/app.module';
import { JobsService } from '../src/modules/jobs/jobs.service';

// Endurecimento SaaS: sessão por cookie httpOnly + CSRF, fila Redis
// idempotente, auditoria, API keys da organização, webhooks de saída
// assinados com retry e OpenAPI.
describe('Endurecimento SaaS (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  function cookieJar(headers: Headers) {
    const raw = (headers as any).getSetCookie?.() ?? [];
    const jar: Record<string, string> = {};
    for (const line of raw) {
      const [pair] = line.split(';');
      const idx = pair.indexOf('=');
      jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    }
    return { jar, raw: raw.join('\n') };
  }

  async function register(email: string, name: string) {
    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name, password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    return reg.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    await register(email, name);
    let token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    const become = await req('/users/me/producer', { method: 'POST', token, body: {} });
    expect([200, 201]).toContain(become.status);
    token = (await req('/auth/login', { method: 'POST', body: { email, password } })).json.accessToken;
    const orgs = await req('/organizations', { token });
    return { token, organizationId: orgs.json.data[0].id as string };
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  });

  it('login por cookie: sem accessToken no corpo, httpOnly, CSRF exigido em mutação', async () => {
    const email = `hard-cookie-${suffix}@tz.test`;
    await register(email, 'Cookie User');
    const login = await req('/auth/login', {
      method: 'POST',
      headers: { 'x-tz-session': 'cookie' },
      body: { email, password },
    });
    expect(login.status).toBe(200);
    expect(login.json.accessToken).toBeUndefined();
    expect(login.json.user.email).toBe(email);
    const { jar, raw } = cookieJar(login.headers);
    expect(jar.tz_access).toBeTruthy();
    expect(jar.tz_refresh).toBeTruthy();
    expect(jar.tz_csrf).toBeTruthy();
    expect(raw).toMatch(/tz_access=[^;]+;[^]*HttpOnly/i);
    const cookie = `tz_access=${jar.tz_access}; tz_csrf=${jar.tz_csrf}`;

    const me = await req('/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.json.email).toBe(email);

    const noCsrf = await req('/organizations', {
      method: 'POST', cookie, body: { name: `Org CSRF ${suffix}` },
    });
    expect(noCsrf.status).toBe(403);

    const wrongCsrf = await req('/organizations', {
      method: 'POST', cookie,
      headers: { 'x-csrf-token': 'errado' },
      body: { name: `Org CSRF ${suffix}` },
    });
    expect(wrongCsrf.status).toBe(403);

    const ok = await req('/organizations', {
      method: 'POST', cookie,
      headers: { 'x-csrf-token': jar.tz_csrf },
      body: { name: `Org CSRF ${suffix}` },
    });
    expect([200, 201]).toContain(ok.status);

    const logout = await req('/auth/logout', {
      method: 'POST',
      cookie: `${cookie}; tz_refresh=${jar.tz_refresh}`,
      headers: { 'x-csrf-token': jar.tz_csrf },
      body: {},
    });
    expect(logout.status).toBe(200);
    const refreshAfter = await req('/auth/refresh', {
      method: 'POST',
      cookie: `tz_refresh=${jar.tz_refresh}`,
      headers: { 'x-tz-session': 'cookie' },
      body: {},
    });
    expect(refreshAfter.status).toBe(401);
  });

  it('fila Redis: dedupe impede efeito duplicado', async () => {
    process.env.JOBS_PREFIX = `tz:jobs:test-${suffix}`;
    const jobs = new JobsService();
    let runs = 0;
    jobs.registerHandler('test.count', async () => { runs += 1; });
    const first = await jobs.enqueue('test.count', {}, { dedupeKey: `k-${suffix}` });
    const second = await jobs.enqueue('test.count', {}, { dedupeKey: `k-${suffix}` });
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    await jobs.drain();
    expect(runs).toBe(1);
    await jobs.onModuleDestroy();
    delete process.env.JOBS_PREFIX;
  });

  it('API key da organização: cria, lê isolado, revoga e auditoria registra', async () => {
    const a = await makeProducer(`hard-a-${suffix}@tz.test`, 'Produtor A');
    const b = await makeProducer(`hard-b-${suffix}@tz.test`, 'Produtor B');

    const created = await req(`/organizations/${a.organizationId}/api-keys`, {
      method: 'POST', token: a.token,
      body: { name: 'Integração teste', scopes: ['read:organization', 'read:products'] },
    });
    expect([200, 201]).toContain(created.status);
    const plain = created.json.key ?? created.json.plaintext ?? created.json.apiKey;
    expect(String(plain)).toMatch(/^tz_live_/);
    const keyId = created.json.id ?? created.json.apiKey?.id;

    const org = await req('/integrations/v1/organization', {
      headers: { 'x-api-key': plain },
    });
    expect(org.status).toBe(200);
    expect(org.json.id ?? org.json.organization?.id).toBe(a.organizationId);
    expect(org.json.id).not.toBe(b.organizationId);

    const noScope = await req('/integrations/v1/sales/summary', {
      headers: { 'x-api-key': plain },
    });
    expect(noScope.status).toBe(403);

    const list = await req(`/organizations/${a.organizationId}/api-keys`, { token: a.token });
    expect(JSON.stringify(list.json)).not.toContain(plain);

    const revoked = await req(`/organizations/${a.organizationId}/api-keys/${keyId}/revoke`, {
      method: 'POST', token: a.token, body: {},
    });
    expect([200, 201]).toContain(revoked.status);
    const after = await req('/integrations/v1/organization', {
      headers: { 'x-api-key': plain },
    });
    expect(after.status).toBe(401);

    // Auditoria: promove A a ADMIN e consulta o log filtrado.
    const userA = await prisma.user.findUnique({ where: { email: `hard-a-${suffix}@tz.test` } });
    await prisma.user.update({ where: { id: userA!.id }, data: { roles: ['BUYER', 'PRODUCER', 'ADMIN'] as any } });
    const adminToken = (await req('/auth/login', {
      method: 'POST', body: { email: `hard-a-${suffix}@tz.test`, password },
    })).json.accessToken;
    const audit = await req('/admin/audit-logs?action=api_key.created', { token: adminToken });
    expect(audit.status).toBe(200);
    const rows = audit.json.data ?? audit.json;
    expect(rows.some((r: any) => (r.organizationId ?? r.entityId) === a.organizationId)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(plain);
  });

  it('webhook de saída: assinatura HMAC, falha agenda retry e dreno entrega', async () => {
    const { token, organizationId } = await makeProducer(`hard-wh-${suffix}@tz.test`, 'Produtor WH');
    const received: any[] = [];
    let failNext = true;
    const server: Server = createServer((request, response) => {
      let body = '';
      request.on('data', (c) => { body += c; });
      request.on('end', () => {
        received.push({ headers: request.headers, body });
        response.statusCode = failNext ? 500 : 200;
        failNext = false;
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as any).port;
    try {
      const created = await req(`/organizations/${organizationId}/webhooks`, {
        method: 'POST', token,
        body: { url: `http://127.0.0.1:${port}/hook`, events: ['ping', 'sale.paid'] },
      });
      expect([200, 201]).toContain(created.status);
      const endpointId = created.json.id;
      const secret = created.json.secret ?? created.json.plaintextSecret;
      expect(String(secret)).toMatch(/^whsec_/);

      const ping = await req(`/organizations/${organizationId}/webhooks/${endpointId}/test`, {
        method: 'POST', token, body: {},
      });
      expect([200, 201]).toContain(ping.status);
      expect(received).toHaveLength(1);
      const ts = received[0].headers['x-tz-timestamp'];
      const expected = `sha256=${createHmac('sha256', secret).update(`${ts}.${received[0].body}`).digest('hex')}`;
      expect(received[0].headers['x-tz-signature']).toBe(expected);

      const deliveries = await req(`/organizations/${organizationId}/webhooks/deliveries`, { token });
      const rows = deliveries.json.data ?? deliveries.json;
      expect(rows[0].status).toBe('PENDING'); // falha com retry agendado
      expect(rows[0].nextAttemptAt).toBeTruthy();
      expect(rows[0].attempts).toBe(1);

      await (prisma as any).webhookDelivery.updateMany({
        where: { endpointId },
        data: { nextAttemptAt: new Date(Date.now() - 1000) },
      });
      const drain = await req(`/organizations/${organizationId}/webhooks/deliveries/process-due`, {
        method: 'POST', token, body: {},
      });
      expect([200, 201]).toContain(drain.status);
      expect(received).toHaveLength(2);
      const after = await req(`/organizations/${organizationId}/webhooks/deliveries`, { token });
      const afterRows = after.json.data ?? after.json;
      expect(afterRows[0].status).toBe('SUCCEEDED');
    } finally {
      server.close();
    }
  });

  it('OpenAPI gerado lista rotas e esquemas de segurança', async () => {
    const res = await req('/openapi.json');
    expect(res.status).toBe(200);
    expect(res.json.openapi).toMatch(/^3\./);
    const paths = Object.keys(res.json.paths ?? {});
    expect(paths.length).toBeGreaterThan(40);
    expect(res.json.components?.securitySchemes?.bearerAuth).toBeTruthy();
    expect(res.json.components?.securitySchemes?.apiKeyAuth).toBeTruthy();
  });
});
