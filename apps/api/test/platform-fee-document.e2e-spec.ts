import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import {
  calculatePlatformFee,
  calculateSaleSplit,
  platformFeeConfig,
  platformFeeReversal,
} from '../src/common/platform-fee';
import { isValidCnpj, isValidCpf, maskDocument, parseDocument } from '../src/common/document';
import { missingPayoutData } from '../src/common/payout-data';

// Taxa da plataforma + CPF/CNPJ obrigatórios (decisão do dono,
// 2026-12-13). Padrões: Pix 4,9% + R$ 1,99; cartão/boleto
// 8,9% + R$ 1,99. Comissão do afiliado sobre o líquido após a taxa.

describe('taxa da plataforma (unitário)', () => {
  it('Pix: 4,9% + 199 sobre o total pago', () => {
    expect(calculatePlatformFee(10000, 'pix')).toBe(689);
    expect(calculatePlatformFee(1490, 'pix')).toBe(272);
  });

  it('cartão e boleto: 8,9% + 199', () => {
    expect(calculatePlatformFee(10000, 'credit_card')).toBe(1089);
    expect(calculatePlatformFee(10000, 'boleto')).toBe(1089);
  });

  it('taxa nunca passa do valor da venda', () => {
    expect(calculatePlatformFee(100, 'credit_card')).toBe(100);
    expect(calculatePlatformFee(0, 'pix')).toBe(0);
  });

  it('configurável por ambiente', () => {
    const config = platformFeeConfig({
      PLATFORM_FEE_PIX_PERCENT: '0',
      PLATFORM_FEE_PIX_FIXED_CENTS: '249',
    } as NodeJS.ProcessEnv);
    expect(calculatePlatformFee(10000, 'pix', config)).toBe(249);
  });

  it('split: comissão sobre o líquido após a taxa, produtor com o resto', () => {
    expect(calculateSaleSplit(10000, 'pix', 'PERCENTAGE', 50)).toEqual({
      total: 10000, platformFee: 689, commission: 4655, producerNet: 4656,
    });
    expect(calculateSaleSplit(10000, 'credit_card', 'PERCENTAGE', 50)).toEqual({
      total: 10000, platformFee: 1089, commission: 4455, producerNet: 4456,
    });
    // Sem afiliado: produtor recebe total - taxa.
    expect(calculateSaleSplit(10000, 'pix')).toEqual({
      total: 10000, platformFee: 689, commission: 0, producerNet: 9311,
    });
    // Comissão fixa é limitada ao líquido (produtor nunca negativo).
    const fixed = calculateSaleSplit(1000, 'pix', 'FIXED', 99999);
    expect(fixed.producerNet).toBe(0);
    expect(fixed.platformFee + fixed.commission).toBe(1000);
  });

  it('reembolso reverte a taxa proporcionalmente', () => {
    expect(platformFeeReversal(10000, 689, 10000)).toBe(689);
    expect(platformFeeReversal(10000, 689, 5000)).toBe(345);
    expect(platformFeeReversal(10000, 689, 0)).toBe(0);
  });
});

describe('CPF/CNPJ (unitário)', () => {
  it('valida dígitos verificadores', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224726')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11222333000182')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
  });

  it('normaliza e mascara', () => {
    expect(parseDocument('529.982.247-25')).toEqual({ digits: '52998224725', type: 'CPF' });
    expect(parseDocument('123')).toBeNull();
    expect(maskDocument('52998224725')).toBe('***.***.247-25');
    expect(maskDocument('11222333000181')).toBe('**.***.333/0001-81');
  });

  it('dados de saque: lista o que falta', () => {
    expect(missingPayoutData(null).map((m) => m.field)).toContain('document');
    const complete = {
      legalName: 'Pessoa Teste', document: '52998224725', birthDate: new Date('1990-01-01'),
      zipCode: '90010000', street: 'Rua Teste', addressNumber: '123',
      neighborhood: 'Centro', city: 'Porto Alegre', state: 'RS', pixKey: 'a@pix.test',
    };
    expect(missingPayoutData(complete)).toEqual([]);
    // CNPJ não exige data de nascimento.
    expect(missingPayoutData({ ...complete, document: '11222333000181', birthDate: null })).toEqual([]);
  });
});

describe('taxa + documento no fluxo real (e2e)', () => {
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
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text };
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function fillPayoutData(token: string) {
    const res = await req('/account/payout-data', {
      method: 'PATCH', token,
      body: {
        legalName: 'Pessoa Teste da Silva', document: '529.982.247-25',
        birthDate: '1990-05-10', zipCode: '90010000', street: 'Rua Teste',
        addressNumber: '123', neighborhood: 'Centro', city: 'Porto Alegre',
        state: 'RS', pixKey: 'receber@pix.test',
      },
    });
    expect(res.status).toBe(200);
    expect(res.json.complete).toBe(true);
    // Documento volta mascarado, nunca completo.
    expect(res.json.documentMasked).toBe('***.***.247-25');
    expect(JSON.stringify(res.json)).not.toContain('52998224725');
  }

  async function makeProduct(tag: string, price = 10000) {
    const producerEmail = `taxa-prod-${tag}-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Taxa');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = (await req('/auth/login', { method: 'POST', body: { email: producerEmail, password } })).json.accessToken;
    const slug = `taxa-${tag}-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Taxa ${tag}`, slug, description: 'Produto do teste de taxa.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    await req(`/products/${created.json.id}/offers`, {
      method: 'POST', token: producerToken, body: { name: 'Oferta única', price },
    });
    await req(`/products/${created.json.id}`, {
      method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
    });
    return { producerEmail, producerToken, slug, productId: created.json.id as string };
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
    prisma = app.get(PrismaService);
    const adminEmail = `taxa-admin-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Taxa');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;
  }, 90000);

  afterAll(async () => { await app?.close(); });

  it('checkout exige CPF/CNPJ válido e valor mínimo', async () => {
    const { slug } = await makeProduct('doc');
    const semDoc = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador', email: `sem-doc-${suffix}@tz.test`, method: 'pix' },
    });
    expect(semDoc.status).toBe(400);
    expect(JSON.stringify(semDoc.json)).toContain('CPF ou CNPJ');

    const docInvalido = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador', email: `doc-inv-${suffix}@tz.test`, method: 'pix', document: '529.982.247-26' },
    });
    expect(docInvalido.status).toBe(400);

    const barato = await makeProduct('barato', 300);
    const abaixoDoMinimo = await req('/checkout/orders', {
      method: 'POST',
      body: { slug: barato.slug, name: 'Comprador', email: `barato-${suffix}@tz.test`, method: 'pix', document: '52998224725' },
    });
    expect(abaixoDoMinimo.status).toBe(400);
    expect(JSON.stringify(abaixoDoMinimo.json)).toContain('mínimo');
  }, 90000);

  it('venda Pix grava taxa, líquido do produtor e lançamento FEE; extrato e admin mostram', async () => {
    const { producerToken, slug } = await makeProduct('venda');
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador Taxa', email: `comp-taxa-${suffix}@tz.test`, method: 'pix', document: '11.222.333/0001-81' },
    });
    expect(order.status).toBe(201);
    // Comprador paga o preço cheio: taxa não é somada.
    expect(order.json.total).toBe(10000);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    expect([200, 201]).toContain(confirm.status);

    const sale = await prisma.sale.findFirst({ where: { orderId: order.json.orderId } });
    expect(sale).toMatchObject({ amount: 10000, platformFee: 689, producerNet: 9311 });

    const feeEntry = await prisma.financialEntry.findFirst({
      where: { orderId: order.json.orderId, type: 'FEE' },
    });
    expect(feeEntry?.amount).toBe(689);

    const statement = await req('/finance/statement/producer', { token: producerToken });
    const line = statement.json.data.find((l: any) => l.type === 'SALE');
    expect(line).toMatchObject({
      amount: 9311, grossAmount: 10000, platformFeeAmount: 689, commissionAmount: 0,
    });

    const metrics = await req('/admin/metrics?days=7', { token: adminToken });
    expect(metrics.status).toBe(200);
    expect(metrics.json.totals.platformFees).toBeGreaterThanOrEqual(689);
  }, 90000);

  it('reembolso reverte a taxa proporcionalmente no lançamento FEE', async () => {
    const { slug } = await makeProduct('reembolso');
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador Reembolso', email: `comp-reemb-${suffix}@tz.test`, method: 'pix', document: '52998224725' },
    });
    await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    const payment = await prisma.payment.findUnique({ where: { orderId: order.json.orderId } });
    const refund = await req(`/finance/payments/${payment!.id}/refund`, {
      method: 'POST', token: adminToken, body: { amount: 5000, reason: 'reembolso parcial teste' },
    });
    expect([200, 201]).toContain(refund.status);
    const entries = await prisma.financialEntry.findMany({
      where: { orderId: order.json.orderId, type: 'FEE' },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => e.amount)).toEqual([689, -345]);
  }, 90000);

  it('saque bloqueado sem dados de recebimento; liberado depois de preencher', async () => {
    const { producerToken, slug } = await makeProduct('saque');
    const order = await req('/checkout/orders', {
      method: 'POST',
      body: { slug, name: 'Comprador Saque', email: `comp-saque-${suffix}@tz.test`, method: 'pix', document: '52998224725' },
    });
    await req(`/checkout/orders/${order.json.orderId}/confirm`, {
      method: 'POST', body: { checkoutToken: order.json.checkoutToken },
    });
    // Garantia vencida.
    await prisma.sale.updateMany({
      where: { orderId: order.json.orderId },
      data: { createdAt: new Date(Date.now() - 30 * 86400000) },
    });

    const blocked = await req('/producer/payouts', {
      method: 'POST', token: producerToken, body: { pixKey: 'prod@pix.test' },
    });
    expect(blocked.status).toBe(400);
    expect(JSON.stringify(blocked.json)).toContain('complete seus dados de recebimento');
    expect(JSON.stringify(blocked.json)).toContain('CPF ou CNPJ');

    const balance = await req('/producer/balance', { token: producerToken });
    expect(balance.json.payoutDataComplete).toBe(false);
    expect(balance.json.available).toBe(9311);

    // Documento inválido não salva.
    const invalid = await req('/account/payout-data', {
      method: 'PATCH', token: producerToken, body: { document: '12345678901' },
    });
    expect(invalid.status).toBe(400);

    await fillPayoutData(producerToken);
    const payout = await req('/producer/payouts', {
      method: 'POST', token: producerToken, body: {},
    });
    expect(payout.status).toBe(201);
    expect(payout.json).toMatchObject({ amount: 9311, pixKey: 'receber@pix.test' });

    // Admin vê nome e documento mascarado, nunca o documento completo.
    const queue = await req('/admin/payouts?limit=50', { token: adminToken });
    const mine = queue.json.data.find((p: any) => p.id === payout.json.id);
    expect(mine.payeeDocumentMasked).toBe('***.***.247-25');
    expect(JSON.stringify(queue.json)).not.toContain('52998224725');
  }, 90000);
});
