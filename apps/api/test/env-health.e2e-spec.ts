import { jest } from '@jest/globals';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { envFeatureFlags, validateEnv } from '../src/config/env.validation';
import {
  captureError,
  redactForLog,
  resolveRequestId,
  sentryTarget,
} from '../src/config/observability';
import { HealthService, runCheck } from '../src/modules/health/health.service';

const prodComplete = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@host:5432/db',
  REDIS_URL: 'redis://host:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  WEB_ORIGIN: 'https://loja.exemplo.com',
  WEB_PUBLIC_URL: 'https://loja.exemplo.com',
  COOKIE_SECURE: 'true',
  PAYMENT_PROVIDER: 'pagarme',
  PAGARME_SECRET_KEY: 'sk_live_teste',
  PAGARME_WEBHOOK_SECRET: 'webhook-secret-de-teste',
  STORAGE_PROVIDER: 'r2',
  STORAGE_S3_ENDPOINT: 'https://conta.r2.cloudflarestorage.com',
  STORAGE_S3_BUCKET: 'tz-store',
  STORAGE_S3_ACCESS_KEY_ID: 'access-key-de-teste',
  STORAGE_S3_SECRET_ACCESS_KEY: 'secret-key-de-teste',
  SMTP_HOST: 'smtp.exemplo.com',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'senha-de-teste',
  SMTP_FROM: 'no-reply@exemplo.com',
  ADMIN_2FA_REQUIRED: 'true',
  KEY_ENCRYPTION_KEY: 'chave-de-teste-com-mais-de-32-caracteres',
} as NodeJS.ProcessEnv;

describe('validateEnv (fortalecido)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('produção completa passa sem problemas', () => {
    expect(validateEnv({ ...prodComplete })).toEqual([]);
  });

  it('produção sem REDIS_URL/storage completo/KEY falha listando tudo, sem vazar segredo', () => {
    const env = {
      ...prodComplete,
      REDIS_URL: undefined,
      STORAGE_S3_BUCKET: undefined,
      KEY_ENCRYPTION_KEY: undefined,
    } as NodeJS.ProcessEnv;
    let message = '';
    try {
      validateEnv(env);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/REDIS_URL/);
    expect(message).toMatch(/STORAGE_S3_BUCKET/);
    expect(message).toMatch(/KEY_ENCRYPTION_KEY/);
    expect(message).not.toContain('sk_live_teste');
    expect(message).not.toContain('senha-de-teste');
  });

  it('produção recusa placeholder, http, mock, EXPOSE_DEV_TOKENS e SMTP sem TLS', () => {
    expect(() =>
      validateEnv({ ...prodComplete, JWT_ACCESS_SECRET: 'change-me-change-me-change-me-123456' }),
    ).toThrow(/placeholder/);
    expect(() =>
      validateEnv({ ...prodComplete, WEB_ORIGIN: 'http://loja.exemplo.com' }),
    ).toThrow(/https/);
    expect(() =>
      validateEnv({ ...prodComplete, EXPOSE_DEV_TOKENS: 'true' }),
    ).toThrow(/EXPOSE_DEV_TOKENS/);
    expect(() =>
      validateEnv({ ...prodComplete, SMTP_STARTTLS: 'false' }),
    ).toThrow(/SMTP_STARTTLS/);
  });

  it('gateway/storage só exigem variáveis quando ligados', () => {
    const dev = {
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://u:p@host/db',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
    } as NodeJS.ProcessEnv;
    // mock + local + sem SMTP: nada exigido.
    expect(validateEnv({ ...dev })).toEqual([]);
    // Ligou pagarme sem chaves: problema (aviso em dev, sem throw).
    const problems = validateEnv({ ...dev, PAYMENT_PROVIDER: 'pagarme' });
    expect(problems.join(' ')).toMatch(/PAGARME_SECRET_KEY/);
    expect(problems.join(' ')).toMatch(/PAGARME_WEBHOOK_SECRET/);
    // Ligou r2 sem bucket/endpoint: problema.
    expect(
      validateEnv({ ...dev, STORAGE_PROVIDER: 'r2' }).join(' '),
    ).toMatch(/STORAGE_S3_BUCKET/);
    // SMTP com usuário sem senha: problema.
    expect(
      validateEnv({ ...dev, SMTP_HOST: 'smtp.exemplo.com', SMTP_USER: 'mailer' }).join(' '),
    ).toMatch(/SMTP_USER e SMTP_PASSWORD/);
  });

  it('valida formatos: URLs, booleanos, inteiros, DSN', () => {
    const dev = {
      NODE_ENV: 'development',
      DATABASE_URL: 'mysql://u:p@host/db',
      REDIS_URL: 'http://host',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      COOKIE_SECURE: 'sim',
      API_PORT: '99999',
      SENTRY_DSN: 'http://sem-chave@host/1',
      LOG_LEVEL: 'verbose',
    } as unknown as NodeJS.ProcessEnv;
    const joined = validateEnv(dev).join('\n');
    expect(joined).toMatch(/DATABASE_URL/);
    expect(joined).toMatch(/REDIS_URL/);
    expect(joined).toMatch(/COOKIE_SECURE/);
    expect(joined).toMatch(/API_PORT/);
    expect(joined).toMatch(/SENTRY_DSN/);
    expect(joined).toMatch(/LOG_LEVEL/);
  });

  it('envFeatureFlags devolve só booleanos', () => {
    const flags = envFeatureFlags(prodComplete);
    expect(Object.values(flags).every((value) => typeof value === 'boolean')).toBe(true);
    expect(flags.paymentsConfigured).toBe(true);
    expect(flags.errorTrackingConfigured).toBe(false);
    expect(JSON.stringify(flags)).not.toContain('sk_live');
  });
});

describe('observabilidade (redação, request-id, Sentry opcional)', () => {
  it('redactForLog esconde segredos, e-mail, query e token em path', () => {
    const out = redactForLog({
      password: 'super-secreta',
      nested: { apiKey: 'abc', ok: 'valor' },
      path: '/access/token123?email=a@b.com',
      message: 'falha para a@b.com Bearer abc.def',
    }) as any;
    expect(out.password).toBe('[redacted]');
    expect(out.nested.apiKey).toBe('[redacted]');
    expect(out.nested.ok).toBe('valor');
    expect(JSON.stringify(out)).not.toContain('super-secreta');
    expect(JSON.stringify(out)).not.toContain('a@b.com');
    expect(JSON.stringify(out)).not.toContain('token123');
  });

  it('resolveRequestId propaga id válido e gera novo para inválido', () => {
    expect(resolveRequestId('req-12345678')).toBe('req-12345678');
    expect(resolveRequestId('a b\ninjection')).not.toBe('a b\ninjection');
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('x'.repeat(500))).toHaveLength(36);
  });

  it('captureError sem DSN é no-op (nenhuma rede)', () => {
    const fetchImpl = jest.fn(async () => ({ ok: true }));
    expect(captureError(new Error('boom'), {}, {}, fetchImpl)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sentryTarget(undefined)).toBeNull();
    expect(sentryTarget('lixo')).toBeNull();
  });

  it('captureError com DSN envia evento sanitizado sem vazar a chave no corpo', async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true }));
    const sent = captureError(
      new Error('falha para a@b.com'),
      { requestId: 'req-12345678', token: 'segredo' },
      { SENTRY_DSN: 'https://chavepublica@o0.ingest.sentry.io/42', NODE_ENV: 'test' },
      fetchImpl,
    );
    expect(sent).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as any[];
    expect(url).toBe('https://o0.ingest.sentry.io/api/42/store/');
    expect(init.body).not.toContain('a@b.com');
    expect(init.body).not.toContain('segredo');
    expect(init.body).not.toContain('chavepublica');
  });
});

describe('HealthService (fakes)', () => {
  const okPrisma = { $queryRaw: jest.fn(async () => [{ '?column?': 1 }]) };
  const okRedis = { ping: jest.fn(async () => 'PONG') };
  const okJobs = {
    stats: jest.fn(async () => ({
      available: true, stream: 3, pending: 1, delayed: 2, deadLetter: 0,
      handlers: [], repeatables: [],
    })),
  };

  it('liveness não toca dependências', () => {
    const health = new HealthService(okPrisma as any, okRedis as any, okJobs as any);
    expect(health.liveness()).toMatchObject({ status: 'ok', service: 'tz-api' });
  });

  it('readiness ready com DB/Redis/fila ok e profundidade da fila', async () => {
    const health = new HealthService(okPrisma as any, okRedis as any, okJobs as any);
    const readiness = await health.readiness();
    expect(readiness.status).toBe('ready');
    expect(readiness.ready).toBe(true);
    expect(readiness.checks.queue.depth).toBe(3);
    expect(readiness.memory.rssMb).toBeGreaterThan(0);
  });

  it('readiness degraded (mas ready) sem Redis; not-ready sem DB', async () => {
    const downRedis = { ping: jest.fn(async () => { throw new Error('down'); }) };
    const degraded = await new HealthService(
      okPrisma as any, downRedis as any, okJobs as any,
    ).readiness();
    expect(degraded.status).toBe('degraded');
    expect(degraded.ready).toBe(true);

    const downPrisma = { $queryRaw: jest.fn(async () => { throw new Error('down'); }) };
    const notReady = await new HealthService(
      downPrisma as any, okRedis as any, okJobs as any,
    ).readiness();
    expect(notReady.status).toBe('not-ready');
    expect(notReady.ready).toBe(false);
  });

  it('runCheck respeita timeout sem lançar', async () => {
    const check = await runCheck(
      () => new Promise((resolve) => setTimeout(resolve, 5000)),
      20,
    );
    expect(check.status).toBe('timeout');
  });

  it('systemStatus expõe flags booleanas e nenhum segredo', async () => {
    const health = new HealthService(okPrisma as any, okRedis as any, okJobs as any);
    const status = await health.systemStatus();
    expect(Object.values(status.features).every((v) => typeof v === 'boolean')).toBe(true);
    expect(status.version).toBeDefined();
    expect(status.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });
});

describe('health HTTP (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    app.setGlobalPrefix('api/v1');
    await app.listen(0);
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /health e /health/live respondem liveness com x-request-id', async () => {
    for (const path of ['/api/v1/health', '/api/v1/health/live']) {
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { 'x-request-id': 'req-teste-1234' },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('x-request-id')).toBe('req-teste-1234');
      await expect(response.json()).resolves.toMatchObject({ status: 'ok' });
    }
  });

  it('GET /health/ready checa DB/Redis/fila', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health/ready`);
    expect([200, 503]).toContain(response.status);
    const body = (await response.json()) as any;
    expect(body.checks.db.status).toBeDefined();
    expect(body.checks.redis.status).toBeDefined();
    expect(body.checks.queue).toHaveProperty('depth');
    expect(body).toHaveProperty('uptimeSeconds');
    // Banco local de teste está de pé: readiness não pode ser 503.
    expect(response.status).toBe(200);
    expect(body.checks.db.status).toBe('ok');
  });

  it('GET /health/system-status exige autenticação admin', async () => {
    const response = await fetch(`${baseUrl}/api/v1/health/system-status`);
    expect(response.status).toBe(401);
  });
});
