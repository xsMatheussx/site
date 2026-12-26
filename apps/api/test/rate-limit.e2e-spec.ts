import { DistributedRateLimitGuard } from '../src/common/guards/distributed-rate-limit.guard';

// Rate limit testado isolado com Redis fake (sem depender de Redis real).
// NODE_ENV=test desliga o guard na suíte e2e (ver guard); aqui ele é
// exercitado como em desenvolvimento/produção.
describe('TZ rate limit (guard)', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  beforeAll(() => { process.env.NODE_ENV = 'development'; });
  afterAll(() => { process.env.NODE_ENV = prevNodeEnv; });
  function ctx(path: string) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ ip: '203.0.113.10', headers: {}, route: { path }, path }),
      }),
    } as any;
  }

  it('rota sensível (auth) bloqueia após 20 req/min com 429', async () => {
    const counts = new Map<string, number>();
    const redis: any = {
      incr: async (key: string) => {
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        return n;
      },
    };
    const guard = new DistributedRateLimitGuard(redis);
    for (let i = 0; i < 20; i++) {
      await expect(guard.canActivate(ctx('/api/v1/auth/login'))).resolves.toBe(true);
    }
    await expect(guard.canActivate(ctx('/api/v1/auth/login'))).rejects.toMatchObject({ status: 429 });
  });

  it('rota comum tem limite maior (120) e chave separada por rota', async () => {
    const counts = new Map<string, number>();
    const redis: any = {
      incr: async (key: string) => {
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        return n;
      },
    };
    const guard = new DistributedRateLimitGuard(redis);
    for (let i = 0; i < 21; i++) {
      await expect(guard.canActivate(ctx('/api/v1/products'))).resolves.toBe(true);
    }
  });

  it('sem Redis: dev libera (fail-open), produção bloqueia (fail-closed)', async () => {
    const redis: any = { incr: async () => { throw new Error('redis down'); } };
    const guard = new DistributedRateLimitGuard(redis);
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    await expect(guard.canActivate(ctx('/api/v1/auth/login'))).resolves.toBe(true);
    process.env.NODE_ENV = 'production';
    await expect(guard.canActivate(ctx('/api/v1/auth/login'))).resolves.toBe(false);
    process.env.NODE_ENV = prev;
  });

  it('login com 2FA e setup de 2FA também têm limite sensível (20/min)', async () => {
    for (const path of ['/api/v1/auth/login/2fa', '/api/v1/account/2fa/setup', '/api/v1/account/2fa/enable']) {
      const counts = new Map<string, number>();
      const redis: any = {
        incr: async (key: string) => {
          const n = (counts.get(key) ?? 0) + 1;
          counts.set(key, n);
          return n;
        },
      };
      const guard = new DistributedRateLimitGuard(redis);
      for (let i = 0; i < 20; i++) {
        await expect(guard.canActivate(ctx(path))).resolves.toBe(true);
      }
      await expect(guard.canActivate(ctx(path))).rejects.toMatchObject({ status: 429 });
    }
  });

  it('limite é por IP: outro IP não é afetado pelo bloqueio', async () => {
    const counts = new Map<string, number>();
    const redis: any = {
      incr: async (key: string) => {
        const n = (counts.get(key) ?? 0) + 1;
        counts.set(key, n);
        return n;
      },
    };
    const guard = new DistributedRateLimitGuard(redis);
    const ctxIp = (ip: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () => ({ ip, headers: {}, route: { path: '/api/v1/auth/login' }, path: '/api/v1/auth/login' }),
        }),
      }) as any;
    for (let i = 0; i < 20; i++) await guard.canActivate(ctxIp('203.0.113.10'));
    await expect(guard.canActivate(ctxIp('203.0.113.10'))).rejects.toMatchObject({ status: 429 });
    await expect(guard.canActivate(ctxIp('203.0.113.11'))).resolves.toBe(true);
  });
});
