import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import { validateEnv } from '../src/config/env.validation';
import { totpCode } from '../src/common/totp';

// Extrato unificado (produtor/afiliado) + 2FA obrigatório p/ admin
// (ADMIN_2FA_REQUIRED). Dados únicos por execução (suffix).
import { jest } from '@jest/globals';
jest.setTimeout(60000);
describe('TZ extrato unificado + 2FA admin (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* CSV */
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function register(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
  }

  async function login(email: string) {
    const res = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(res.status).toBe(200);
    return res;
  }

  async function relogin(email: string) {
    return (await login(email)).json.accessToken as string;
  }

  /** Venda Pix de R$ 100: taxa 689, comissão 4655, produtor 4656. */
  async function makeSale(tag: string) {
    const producerEmail = `ext-prod-${tag}-${suffix}@tz.test`;
    await register(producerEmail, 'Produtor Extrato');
    let producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `extrato-${tag}-${suffix}`;
    const created = await req('/products', {
      method: 'POST',
      token: producerToken,
      body: { name: `Produto Extrato ${tag}`, slug, description: 'Produto para teste de extrato.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST',
      token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    const affiliateEmail = `ext-afil-${tag}-${suffix}@tz.test`;
    await register(affiliateEmail, 'Afiliado Extrato');
    let affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });

    const buyerEmail = `ext-comp-${tag}-${suffix}@tz.test`;
    await register(buyerEmail, 'Comprador Extrato');
    const buyerToken = await relogin(buyerEmail);
    const order = await req('/checkout/orders', {
      method: 'POST',
      token: buyerToken,
      body: { slug, name: 'Comprador Extrato', email: buyerEmail, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    const producer = await prisma.user.findUnique({ where: { email: producerEmail } });
    const affiliateUser = await prisma.user.findUnique({ where: { email: affiliateEmail } });
    const affiliate = await prisma.affiliate.findUnique({ where: { userId: affiliateUser!.id } });
    return {
      slug, productId, producerEmail, producerToken, producerId: producer!.id,
      affiliateEmail, affiliateToken, affiliateId: affiliate!.id,
      buyerEmail, buyerToken, orderId: order.json.orderId as string,
    };
  }

  beforeAll(async () => {
    delete process.env.ADMIN_2FA_REQUIRED;
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `ext-admin-${suffix}@tz.test`;
    await register(adminEmail, 'Admin Extrato');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);
  }, 90000);

  afterAll(async () => {
    delete process.env.ADMIN_2FA_REQUIRED;
    await app?.close();
  });


  async function fillPayoutData(token: string) {
    const res = await req('/account/payout-data', {
      method: 'PATCH', token,
      body: {
        legalName: 'Pessoa Teste da Silva', document: '52998224725',
        birthDate: '1990-05-10', zipCode: '90010000', street: 'Rua Teste',
        addressNumber: '123', neighborhood: 'Centro', city: 'Porto Alegre',
        state: 'RS', pixKey: 'receber@pix.test',
      },
    });
    expect(res.status).toBe(200);
    expect(res.json.complete).toBe(true);
  }

  it('extrato do produtor: venda líquida, saque pago/recusado, resumo e período', async () => {
    const sale = await makeSale('produtor');
    // Envelhece a venda p/ fora da garantia (saldo liberado p/ saque).
    const past = new Date(Date.now() - 30 * 86400000);
    await prisma.sale.updateMany({ where: { orderId: sale.orderId }, data: { createdAt: past } });

    const payout = await req('/producer/payouts', {
      method: 'POST', token: sale.producerToken, body: { pixKey: 'prod@tz.test', amount: 2000 },
    });
    expect([200, 201]).toContain(payout.status);
    await prisma.payoutRequest.update({
      where: { id: payout.json.id },
      data: { status: 'PAID', paidAt: new Date(), reviewedAt: new Date() },
    });
    await prisma.payoutRequest.create({
      data: {
        kind: 'PRODUCER', producerId: sale.producerId, amount: 1000, status: 'REJECTED',
        rejectionReason: 'chave pix inválida', reviewedAt: new Date(),
      },
    });

    const statement = await req('/finance/statement/producer', { token: sale.producerToken });
    expect(statement.status).toBe(200);
    const lines = statement.json.data;
    // Ordenado desc por data.
    const dates = lines.map((l: any) => new Date(l.date).getTime());
    expect(dates).toEqual([...dates].sort((a, b) => b - a));

    const saleLine = lines.find((l: any) => l.type === 'SALE');
    expect(saleLine).toMatchObject({
      amount: 4656, grossAmount: 10000, commissionAmount: 4655, platformFeeAmount: 689,
      status: 'AVAILABLE', referenceType: 'order', referenceId: sale.orderId,
    });
    // Sem dupla contagem: nenhuma linha de comissão p/ o produtor.
    expect(lines.some((l: any) => l.type === 'COMMISSION')).toBe(false);
    expect(lines.find((l: any) => l.type === 'PAYOUT_PAID')).toMatchObject({ amount: -2000, requestedAmount: 2000 });
    expect(lines.find((l: any) => l.type === 'PAYOUT_REJECTED')).toMatchObject({ amount: 0, requestedAmount: 1000 });
    expect(statement.json.summary).toMatchObject({ credits: 4656, debits: -2000, netMovement: 2656 });
    expect(statement.json.summary.byType.SALE).toEqual({ count: 1, amount: 4656 });
    expect(statement.json.meta.total).toBe(lines.length);

    // Filtro por período: janela que só contém a venda (30 dias atrás).
    const from = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
    const filtered = await req(`/finance/statement/producer?from=${from}&to=${to}`, { token: sale.producerToken });
    expect(filtered.status).toBe(200);
    expect(filtered.json.data.map((l: any) => l.type)).toEqual(['SALE']);
    expect(filtered.json.summary.netMovement).toBe(4656);

    // Período futuro: vazio. Datas inválidas: 400.
    const future = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const futureTo = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const empty = await req(`/finance/statement/producer?from=${future}&to=${futureTo}`, { token: sale.producerToken });
    expect(empty.json.data).toEqual([]);
    expect((await req('/finance/statement/producer?from=banana', { token: sale.producerToken })).status).toBe(400);
    expect((await req(`/finance/statement/producer?from=${to}&to=${from}`, { token: sale.producerToken })).status).toBe(400);

    // Paginação.
    const page1 = await req('/finance/statement/producer?page=1&limit=2', { token: sale.producerToken });
    expect(page1.json.data).toHaveLength(2);
    expect(page1.json.meta).toMatchObject({ page: 1, limit: 2, total: 3, pages: 2 });
    // Resumo é do período inteiro, não só da página.
    expect(page1.json.summary.netMovement).toBe(2656);
  });

  it('extrato do afiliado: comissão liberada e saque pago', async () => {
    const sale = await makeSale('afiliado');
    await prisma.commission.updateMany({
      where: { orderId: sale.orderId },
      data: { status: 'AVAILABLE', availableAt: new Date(Date.now() - 86400000) },
    });
    await prisma.payoutRequest.create({
      data: {
        kind: 'AFFILIATE', affiliateId: sale.affiliateId, amount: 1500,
        status: 'PAID', paidAt: new Date(), reviewedAt: new Date(),
      },
    });

    const statement = await req('/finance/statement/affiliate', { token: sale.affiliateToken });
    expect(statement.status).toBe(200);
    const commission = statement.json.data.find((l: any) => l.type === 'COMMISSION');
    expect(commission).toMatchObject({ amount: 4655, status: 'AVAILABLE', orderId: sale.orderId });
    expect(statement.json.data.find((l: any) => l.type === 'PAYOUT_PAID')).toMatchObject({ amount: -1500 });
    expect(statement.json.summary).toMatchObject({ credits: 4655, debits: -1500, netMovement: 3155 });
  });

  it('reembolso: reversão no extrato do produtor e comissão cancelada no do afiliado', async () => {
    const sale = await makeSale('reembolso');
    const payment = await prisma.payment.findFirst({ where: { orderId: sale.orderId } });
    const refund = await req(`/finance/payments/${payment!.id}/refund`, {
      method: 'POST', token: adminToken, body: { reason: 'teste extrato' },
    });
    expect([200, 201]).toContain(refund.status);

    const producer = await req('/finance/statement/producer', { token: sale.producerToken });
    expect(producer.json.data.find((l: any) => l.type === 'SALE')).toMatchObject({ amount: 4656, status: 'REFUNDED' });
    expect(producer.json.data.find((l: any) => l.type === 'REFUND')).toMatchObject({ amount: -4656, orderId: sale.orderId });
    expect(producer.json.summary.netMovement).toBe(0);

    const affiliate = await req('/finance/statement/affiliate', { token: sale.affiliateToken });
    expect(affiliate.json.data.find((l: any) => l.type === 'COMMISSION')).toMatchObject({ amount: 4655 });
    expect(affiliate.json.data.find((l: any) => l.type === 'COMMISSION_REVERSED')).toMatchObject({ amount: -4655 });
    expect(affiliate.json.summary.netMovement).toBe(0);
  });

  it('CSV do extrato (produtor e afiliado) e escopo por usuário', async () => {
    const sale = await makeSale('csv');

    const producerCsv = await req('/finance/statement/producer.csv', { token: sale.producerToken });
    expect(producerCsv.status).toBe(200);
    expect(producerCsv.headers.get('content-type')).toContain('text/csv');
    expect(producerCsv.headers.get('content-disposition')).toContain('tz-extrato-produtor.csv');
    expect(producerCsv.text).toContain('data,tipo,descricao,valor_brl');
    expect(producerCsv.text).toContain('SALE');
    expect(producerCsv.text).toContain('46.56');
    expect(producerCsv.text).toContain('taxa_plataforma_brl');
    expect(producerCsv.text).toContain('6.89');
    expect(producerCsv.text).toContain(sale.orderId);

    const affiliateCsv = await req('/finance/statement/affiliate.csv', { token: sale.affiliateToken });
    expect(affiliateCsv.status).toBe(200);
    expect(affiliateCsv.headers.get('content-type')).toContain('text/csv');
    expect(affiliateCsv.text).toContain('COMMISSION');
    expect(affiliateCsv.text).toContain(sale.orderId);

    // Escopo: outro produtor não vê a venda; comprador não tem acesso;
    // admin vê só o próprio extrato (sem dados de terceiros).
    const otherEmail = `ext-outro-${suffix}@tz.test`;
    await register(otherEmail, 'Outro Produtor');
    let otherToken = await relogin(otherEmail);
    await req('/users/me/producer', { method: 'POST', token: otherToken, body: {} });
    otherToken = await relogin(otherEmail);
    const other = await req('/finance/statement/producer', { token: otherToken });
    expect(other.status).toBe(200);
    expect(JSON.stringify(other.json)).not.toContain(sale.orderId);

    expect((await req('/finance/statement/producer', { token: sale.buyerToken })).status).toBe(403);
    expect((await req('/finance/statement/affiliate', { token: sale.buyerToken })).status).toBe(403);
    expect((await req('/finance/statement/producer')).status).toBe(401);

    const adminProducer = await req('/finance/statement/producer', { token: adminToken });
    expect(adminProducer.status).toBe(200);
    expect(JSON.stringify(adminProducer.json)).not.toContain(sale.orderId);
    const adminAffiliate = await req('/finance/statement/affiliate', { token: adminToken });
    expect(adminAffiliate.status).toBe(200);
    expect(JSON.stringify(adminAffiliate.json)).not.toContain(sale.orderId);
  });

  it('validateEnv: produção exige ADMIN_2FA_REQUIRED=true', () => {
    const prod = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://u:p@host:5432/db',
      JWT_ACCESS_SECRET: 'x'.repeat(40),
      WEB_ORIGIN: 'https://loja.exemplo.com',
      COOKIE_SECURE: 'true',
      PAYMENT_PROVIDER: 'pagarme',
      PAGARME_SECRET_KEY: 'sk_test_x',
      PAGARME_WEBHOOK_SECRET: 'whsec_test_x',
      STORAGE_PROVIDER: 'r2',
      REDIS_URL: 'redis://localhost:6379',
      STORAGE_S3_ENDPOINT: 'https://conta.r2.cloudflarestorage.com',
      STORAGE_S3_BUCKET: 'tz-store',
      STORAGE_S3_ACCESS_KEY_ID: 'access-key-de-teste',
      STORAGE_S3_SECRET_ACCESS_KEY: 'secret-key-de-teste',
      SMTP_HOST: 'smtp.exemplo.com',
      KEY_ENCRYPTION_KEY: 'chave-de-teste-com-mais-de-32-caracteres',
    } as NodeJS.ProcessEnv;
    expect(() => validateEnv({ ...prod })).toThrow(/ADMIN_2FA_REQUIRED/);
    expect(() => validateEnv({ ...prod, ADMIN_2FA_REQUIRED: 'false' })).toThrow(/ADMIN_2FA_REQUIRED/);
    expect(validateEnv({ ...prod, ADMIN_2FA_REQUIRED: 'true' })).toEqual([]);
    // Dev: padrão desligado sem aviso; false explícito avisa; valor inválido é problema.
    const dev = { NODE_ENV: 'development', DATABASE_URL: 'postgresql://u:p@host/db', JWT_ACCESS_SECRET: 'x'.repeat(40) } as NodeJS.ProcessEnv;
    expect(validateEnv({ ...dev })).toEqual([]);
    expect(validateEnv({ ...dev, ADMIN_2FA_REQUIRED: 'false' }).join(' ')).toMatch(/ADMIN_2FA_REQUIRED=false/);
    expect(validateEnv({ ...dev, ADMIN_2FA_REQUIRED: 'talvez' }).join(' ')).toMatch(/deve ser "true" ou "false"/);
  });

  it('ADMIN_2FA_REQUIRED: admin sem TOTP só configura 2FA; com TOTP usa desafio; não-admin unaffected', async () => {
    // Admin com sessão emitida ANTES da exigência (p/ testar token antigo + refresh).
    const legacyEmail = `ext-admin-legado-${suffix}@tz.test`;
    await register(legacyEmail, 'Admin Legado');
    await prisma.user.update({ where: { email: legacyEmail }, data: { roles: ['ADMIN'] } });
    const legacyLogin = await login(legacyEmail);
    const legacyToken = legacyLogin.json.accessToken;
    const legacyCookie = ((legacyLogin.headers as any).getSetCookie?.() ?? [legacyLogin.headers.get('set-cookie') || '']).map((c: string) => c.split(';')[0]).find((c: string) => c.startsWith('tz_refresh=')) || '';
    expect(legacyToken).toBeTruthy();
    expect(legacyCookie).toContain('tz_refresh=');

    const adminEmail = `ext-admin-2fa-${suffix}@tz.test`;
    await register(adminEmail, 'Admin 2FA');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    const buyerEmail = `ext-comprador-2fa-${suffix}@tz.test`;
    await register(buyerEmail, 'Comprador 2FA');

    process.env.ADMIN_2FA_REQUIRED = 'true';
    try {
      // Token antigo e refresh de admin sem 2FA não valem como sessão plena.
      expect((await req('/auth/me', { token: legacyToken })).status).toBe(401);
      expect((await req('/auth/refresh', { method: 'POST', cookie: legacyCookie, body: {} })).status).toBe(401);

      // Login do admin sem TOTP: sem tokens plenos, só setup restrito.
      const blocked = await login(adminEmail);
      expect(blocked.json.requires2faSetup).toBe(true);
      expect(blocked.json.accessToken).toBeUndefined();
      expect(blocked.json.setupToken).toBeTruthy();
      expect(blocked.headers.get('set-cookie') || '').not.toContain('tz_refresh=');
      const setupToken = blocked.json.setupToken;

      // Setup exige a senha e um código válido.
      expect(
        (await req('/auth/2fa-setup/start', { method: 'POST', body: { setupToken, password: 'errada-123' } })).status,
      ).toBe(401);
      const start = await req('/auth/2fa-setup/start', { method: 'POST', body: { setupToken, password } });
      expect(start.status).toBe(200);
      expect(start.json.secret).toBeTruthy();
      expect(start.json.otpauthUrl).toContain('otpauth://');
      expect(
        (await req('/auth/2fa-setup/enable', { method: 'POST', body: { setupToken, code: '000000' } })).status,
      ).toBe(401);

      const enable = await req('/auth/2fa-setup/enable', {
        method: 'POST', body: { setupToken, code: totpCode(start.json.secret) },
      });
      expect(enable.status).toBe(200);
      expect(enable.json.accessToken).toBeTruthy();
      expect(enable.json.recoveryCodes.length).toBeGreaterThan(0);
      expect((await req('/auth/me', { token: enable.json.accessToken })).status).toBe(200);
      // Token de setup é de uso único.
      expect(
        (await req('/auth/2fa-setup/start', { method: 'POST', body: { setupToken, password } })).status,
      ).toBe(401);

      // Admin com TOTP: desafio normal no login.
      const challenge = await login(adminEmail);
      expect(challenge.json.requires2fa).toBe(true);
      expect(challenge.json.accessToken).toBeUndefined();
      const secondFactor = await req('/auth/login/2fa', {
        method: 'POST',
        body: { challengeToken: challenge.json.challengeToken, code: totpCode(start.json.secret) },
      });
      expect(secondFactor.status).toBe(200);
      expect(secondFactor.json.accessToken).toBeTruthy();

      // Não-admin não é afetado pela exigência.
      const buyer = await login(buyerEmail);
      expect(buyer.json.accessToken).toBeTruthy();
      expect(buyer.json.requires2faSetup).toBeUndefined();
    } finally {
      delete process.env.ADMIN_2FA_REQUIRED;
    }
  });
});
