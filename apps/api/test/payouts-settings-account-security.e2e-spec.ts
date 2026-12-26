import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { totpCode } from '../src/common/totp';
import { AppModule } from '../src/app.module';

// Payout de afiliado, configurações do admin, pagamentos do comprador,
// troca de e-mail, exclusão de conta e 2FA TOTP (banco de dev, mock).
process.env.EXPOSE_DEV_TOKENS = 'true';

describe('TZ payout/settings/conta-segurança (e2e)', () => {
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
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  async function registerAndLogin(email: string, name: string, pwd = password) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password: pwd, acceptedTerms: true } })).status).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password: pwd } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function relogin(email: string, pwd = password) {
    const login = await req('/auth/login', { method: 'POST', body: { email, password: pwd } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  /** Venda completa com comissão de 50% sobre o líquido após taxa Pix (9311) = 4655 centavos. */
  async function makeSale(tag: string) {
    const producerEmail = `prod-${tag}-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Payout');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `payout-${tag}-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto ${tag}`, slug, description: 'Produto para teste de payout.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    const affiliateEmail = `afil-${tag}-${suffix}@tz.test`;
    let affiliateToken = await registerAndLogin(affiliateEmail, 'Afiliado Payout');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });

    const buyerEmail = `comp-${tag}-${suffix}@tz.test`;
    const buyerToken = await registerAndLogin(buyerEmail, 'Comprador Payout');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Payout', email: buyerEmail, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    return { slug, productId, affiliateEmail, affiliateToken, buyerEmail, buyerToken, orderId: order.json.orderId as string };
  }

  async function backdateCommission(orderId: string) {
    await prisma.commission.updateMany({
      where: { orderId },
      data: { availableAt: new Date(Date.now() - 1000) },
    });
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Teste');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);
  }, 90000);

  afterAll(async () => {
    // Garante toggles restaurados mesmo se algum teste falhar no meio.
    await prisma.platformSetting.deleteMany({
      where: { key: { in: ['registrationsOpen', 'checkoutEnabled', 'affiliateApplicationsOpen'] } },
    });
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

  it('comissão nasce PENDING, libera após garantia e payout exige aprovação do admin', async () => {
    const sale = await makeSale('fluxo');

    const before = await req('/affiliates/balance', { token: sale.affiliateToken });
    expect(before.status).toBe(200);
    expect(before.json.pending).toBe(4655);
    expect(before.json.available).toBe(0);
    expect(before.json.guaranteeDays).toBeGreaterThanOrEqual(0);
    expect(before.json.nextReleaseAt).toBeTruthy();

    // Sem saldo disponível não dá para sacar.
    expect((await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: { pixKey: 'afil@pix.test' } })).status).toBe(400);

    // Garantia vencida -> liberação sob demanda, idempotente.
    await backdateCommission(sale.orderId);
    const released = await req('/affiliates/balance', { token: sale.affiliateToken });
    expect(released.json.available).toBe(4655);
    expect(released.json.pending).toBe(0);
    const again = await req('/admin/commissions/release-due', { method: 'POST', token: adminToken, body: {} });
    expect(again.status).toBe(200);
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json.available).toBe(4655);

    // Solicita saque: reserva, não paga nada sozinho.
    const payout = await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: { pixKey: 'afil@pix.test' } });
    expect(payout.status).toBe(201);
    expect(payout.json).toMatchObject({ amount: 4655, status: 'REQUESTED', pixKey: 'afil@pix.test' });
    const payoutId = payout.json.id;
    const reserved = await req('/affiliates/balance', { token: sale.affiliateToken });
    expect(reserved.json).toMatchObject({ available: 0, reserved: 4655, paid: 0 });
    // Segunda solicitação simultânea é recusada.
    expect((await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: {} })).status).toBe(409);

    // Admin vê na fila; marcar pago sem aprovar é recusado.
    const queue = await req('/admin/payouts?q=REQUESTED', { token: adminToken });
    expect(queue.status).toBe(200);
    expect(JSON.stringify(queue.json)).toContain(payoutId);
    expect((await req(`/admin/payouts/${payoutId}/mark-paid`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);
    // Afiliado não aprova o próprio saque.
    expect((await req(`/admin/payouts/${payoutId}/approve`, { method: 'POST', token: sale.affiliateToken, body: {} })).status).toBe(403);

    // Recusa devolve o saldo; nova solicitação pode ser aprovada e paga.
    const rejected = await req(`/admin/payouts/${payoutId}/reject`, { method: 'POST', token: adminToken, body: { reason: 'Chave Pix inválida' } });
    expect(rejected.json).toMatchObject({ status: 'REJECTED', rejectionReason: 'Chave Pix inválida' });
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json.available).toBe(4655);

    const second = await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: { pixKey: 'nova@pix.test' } });
    expect(second.status).toBe(201);
    const approved = await req(`/admin/payouts/${second.json.id}/approve`, { method: 'POST', token: adminToken, body: {} });
    expect(approved.json.status).toBe('APPROVED');
    const paid = await req(`/admin/payouts/${second.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: { note: 'Pix enviado manualmente' } });
    expect(paid.json.status).toBe('PAID');
    expect(paid.json.paidAt).toBeTruthy();
    expect((await req(`/admin/payouts/${second.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);

    const final = await req('/affiliates/balance', { token: sale.affiliateToken });
    expect(final.json).toMatchObject({ available: 0, reserved: 0, paid: 4655 });
    const mine = await req('/affiliates/payouts', { token: sale.affiliateToken });
    expect(mine.json.meta.total).toBe(2);
  }, 90000);

  it('reembolso cancela comissão e ajusta saque aberto; comprador vê histórico de pagamentos', async () => {
    const sale = await makeSale('refund');
    await backdateCommission(sale.orderId);
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json.available).toBe(4655);
    const payout = await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: { pixKey: 'x@pix.test' } });
    expect(payout.status).toBe(201);

    const payment = await prisma.payment.findUnique({ where: { orderId: sale.orderId } });
    const refund = await req(`/finance/payments/${payment!.id}/refund`, { method: 'POST', token: adminToken, body: { reason: 'teste' } });
    expect([200, 201]).toContain(refund.status);

    const commission = await prisma.commission.findFirst({ where: { orderId: sale.orderId } });
    expect(commission?.status).toBe('CANCELED');
    expect(commission?.payoutRequestId).toBeNull();
    const adjusted = await prisma.payoutRequest.findUnique({ where: { id: payout.json.id } });
    expect(adjusted).toMatchObject({ status: 'CANCELED', amount: 0 });
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json).toMatchObject({ available: 0, reserved: 0, paid: 0 });

    // Histórico de pagamentos do comprador, sem dados crus do gateway.
    const payments = await req('/account/payments', { token: sale.buyerToken });
    expect(payments.status).toBe(200);
    expect(payments.json.meta.total).toBe(1);
    expect(payments.json.data[0]).toMatchObject({ amount: 10000, method: 'pix', paymentStatus: 'REFUNDED' });
    expect(JSON.stringify(payments.json)).not.toContain('rawResponse');
    const search = await req(`/account/payments?q=${sale.slug}`, { token: sale.buyerToken });
    expect(search.json.meta.total).toBe(1);
    // Outro usuário não vê.
    const other = await registerAndLogin(`outro-${suffix}@tz.test`, 'Outro');
    expect((await req('/account/payments', { token: other })).json.meta.total).toBe(0);
  }, 90000);

  it('configurações do admin: ambiente somente leitura e toggles com efeito real', async () => {
    const settings = await req('/admin/settings', { token: adminToken });
    expect(settings.status).toBe(200);
    expect(settings.json.environment).toMatchObject({ paymentProvider: expect.any(String) });
    expect(JSON.stringify(settings.json)).not.toContain('SECRET');
    expect(settings.json.toggles).toMatchObject({ registrationsOpen: true, checkoutEnabled: true });

    const buyer = await registerAndLogin(`toggle-${suffix}@tz.test`, 'Toggle');
    expect((await req('/admin/settings', { token: buyer })).status).toBe(403);
    expect((await req('/admin/settings', { method: 'PUT', token: buyer, body: { registrationsOpen: false } })).status).toBe(403);

    try {
      const closed = await req('/admin/settings', { method: 'PUT', token: adminToken, body: { registrationsOpen: false } });
      expect(closed.json.toggles.registrationsOpen).toBe(false);
      const blocked = await req('/auth/register', {
        method: 'POST',
        body: { email: `fechado-${suffix}@tz.test`, name: 'Fechado', password, acceptedTerms: true },
      });
      expect(blocked.status).toBe(403);
    } finally {
      await req('/admin/settings', { method: 'PUT', token: adminToken, body: { registrationsOpen: true } });
    }
    expect((await req('/admin/settings', { token: adminToken })).json.toggles.registrationsOpen).toBe(true);
  }, 90000);

  it('troca de e-mail exige senha, confirma no novo endereço e troca o login', async () => {
    const email = `troca-${suffix}@tz.test`;
    const newEmail = `troca-novo-${suffix}@tz.test`;
    const token = await registerAndLogin(email, 'Troca Email');

    expect((await req('/account/email-change/request', {
      method: 'POST', token, body: { newEmail, currentPassword: 'errada-123' },
    })).status).toBe(401);
    expect((await req('/account/email-change/request', {
      method: 'POST', token, body: { newEmail: email, currentPassword: password },
    })).status).toBe(400);

    const requested = await req('/account/email-change/request', {
      method: 'POST', token, body: { newEmail, currentPassword: password },
    });
    expect(requested.status).toBe(200);
    expect(requested.json.pendingEmail).toBe(newEmail);
    expect(requested.json.devToken).toBeTruthy();
    // Antes de confirmar, o login continua sendo o e-mail antigo.
    expect((await req('/auth/login', { method: 'POST', body: { email: newEmail, password } })).status).toBe(401);

    const confirmed = await req('/account/email-change/confirm', {
      method: 'POST', body: { token: requested.json.devToken },
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.email).toBe(newEmail);
    // Token não reutiliza.
    expect((await req('/account/email-change/confirm', {
      method: 'POST', body: { token: requested.json.devToken },
    })).status).toBe(401);
    expect((await req('/auth/login', { method: 'POST', body: { email, password } })).status).toBe(401);
    const newToken = await relogin(newEmail);
    expect((await req('/account/me', { token: newToken })).json).toMatchObject({ email: newEmail, pendingEmail: null });
  }, 90000);

  it('2FA TOTP: ativa com código, login pede segundo fator, recuperação funciona uma vez', async () => {
    const email = `doisfatores-${suffix}@tz.test`;
    const token = await registerAndLogin(email, 'Dois Fatores');

    expect((await req('/account/2fa/status', { token })).json.enabled).toBe(false);
    expect((await req('/account/2fa/setup', { method: 'POST', token, body: { currentPassword: 'errada-123' } })).status).toBe(401);
    const setup = await req('/account/2fa/setup', { method: 'POST', token, body: { currentPassword: password } });
    expect(setup.status).toBe(200);
    expect(setup.json.secret).toBeTruthy();
    expect(setup.json.otpauthUrl).toContain('otpauth://totp/');

    expect((await req('/account/2fa/enable', { method: 'POST', token, body: { code: '000000' } })).status).toBe(401);
    const enabled = await req('/account/2fa/enable', {
      method: 'POST', token, body: { code: totpCode(setup.json.secret) },
    });
    expect(enabled.status).toBe(200);
    expect(enabled.json.recoveryCodes).toHaveLength(8);
    expect((await req('/account/2fa/status', { token })).json).toMatchObject({ enabled: true, recoveryCodesRemaining: 8 });

    // Login só com senha não emite tokens.
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    expect(login.json.requires2fa).toBe(true);
    expect(login.json.accessToken).toBeUndefined();
    expect((await req('/auth/login/2fa', {
      method: 'POST', body: { challengeToken: login.json.challengeToken, code: '000000' },
    })).status).toBe(401);
    const completed = await req('/auth/login/2fa', {
      method: 'POST', body: { challengeToken: login.json.challengeToken, code: totpCode(setup.json.secret) },
    });
    expect(completed.status).toBe(200);
    expect(completed.json.accessToken).toBeTruthy();

    // Código de recuperação entra uma vez só.
    const recovery = enabled.json.recoveryCodes[0];
    const login2 = await req('/auth/login', { method: 'POST', body: { email, password } });
    const viaRecovery = await req('/auth/login/2fa', {
      method: 'POST', body: { challengeToken: login2.json.challengeToken, code: recovery },
    });
    expect(viaRecovery.status).toBe(200);
    const login3 = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect((await req('/auth/login/2fa', {
      method: 'POST', body: { challengeToken: login3.json.challengeToken, code: recovery },
    })).status).toBe(401);

    // Desativar exige senha + código; depois o login volta ao normal.
    const activeToken = viaRecovery.json.accessToken;
    expect((await req('/account/2fa/disable', {
      method: 'POST', token: activeToken, body: { currentPassword: password, code: '000000' },
    })).status).toBe(401);
    expect((await req('/account/2fa/disable', {
      method: 'POST', token: activeToken, body: { currentPassword: password, code: totpCode(setup.json.secret) },
    })).status).toBe(200);
    const normal = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(normal.json.accessToken).toBeTruthy();
  }, 90000);

  it('excluir conta anonimiza, preserva pedidos e bloqueia com saldo de afiliado', async () => {
    const sale = await makeSale('excluir');
    await backdateCommission(sale.orderId);
    await req('/affiliates/balance', { token: sale.affiliateToken });
    // Afiliado com saldo disponível não exclui antes de sacar.
    expect((await req('/account/delete', {
      method: 'POST', token: sale.affiliateToken, body: { currentPassword: password, confirm: 'EXCLUIR' },
    })).status).toBe(409);

    expect((await req('/account/delete', {
      method: 'POST', token: sale.buyerToken, body: { currentPassword: password, confirm: 'sim' },
    })).status).toBe(400);
    expect((await req('/account/delete', {
      method: 'POST', token: sale.buyerToken, body: { currentPassword: 'errada-123', confirm: 'EXCLUIR' },
    })).status).toBe(401);
    const deleted = await req('/account/delete', {
      method: 'POST', token: sale.buyerToken, body: { currentPassword: password, confirm: 'EXCLUIR' },
    });
    expect(deleted.status).toBe(200);

    // Login e token antigo param de funcionar.
    expect((await req('/auth/login', { method: 'POST', body: { email: sale.buyerEmail, password } })).status).toBe(401);
    expect((await req('/account/me', { token: sale.buyerToken })).status).toBe(401);

    // Pedido preservado, dados pessoais anonimizados.
    const order = await prisma.order.findUnique({
      where: { id: sale.orderId },
      include: { customer: true, accesses: true },
    });
    expect(order).toBeTruthy();
    expect(order!.total).toBe(10000);
    expect(order!.customer.email).not.toContain(sale.buyerEmail);
    expect(order!.customer.name).toBe('Conta excluída');
    expect(order!.accesses[0]?.status).toBe('REVOKED');
    const user = await prisma.user.findFirst({ where: { email: { contains: 'deleted-' } }, orderBy: { createdAt: 'desc' } });
    expect(user?.status).toBe('DELETED');
  }, 90000);
});
