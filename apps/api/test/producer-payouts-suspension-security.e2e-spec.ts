import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Payout de produtor + saque parcial (afiliado e produtor), suspensão de
// usuário pelo admin, acesso cruzado entre papéis e concorrência de cupom.
describe('TZ payout produtor/suspensão/segurança (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let adminEmail: string;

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

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    return relogin(email);
  }

  async function relogin(email: string) {
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  /** Venda Pix de R$ 100: taxa 689, comissão 50% do líquido = 4655, produtor = 4656. */
  async function makeSale(tag: string) {
    const producerEmail = `prod2-${tag}-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Saque');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `saque-${tag}-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto ${tag}`, slug, description: 'Produto para teste de saque.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    const affiliateEmail = `afil2-${tag}-${suffix}@tz.test`;
    let affiliateToken = await registerAndLogin(affiliateEmail, 'Afiliado Saque');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });

    const buyerEmail = `comp2-${tag}-${suffix}@tz.test`;
    const buyerToken = await registerAndLogin(buyerEmail, 'Comprador Saque');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Saque', email: buyerEmail, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);
    return {
      slug, productId, producerEmail, producerToken,
      affiliateEmail, affiliateToken, buyerEmail, buyerToken,
      orderId: order.json.orderId as string,
    };
  }

  /** Envelhece venda e comissão para fora da janela de garantia. */
  async function backdateSale(orderId: string) {
    const past = new Date(Date.now() - 30 * 86400000);
    await prisma.sale.updateMany({ where: { orderId }, data: { createdAt: past } });
    await prisma.commission.updateMany({ where: { orderId }, data: { availableAt: past } });
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    adminEmail = `admin2-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Saque');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);
  }, 90000);

  afterAll(async () => {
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

  it('produtor: saldo em garantia, saque parcial, aprovação manual e recusa devolve', async () => {
    const sale = await makeSale('produtor');

    const pending = await req('/producer/balance', { token: sale.producerToken });
    expect(pending.status).toBe(200);
    expect(pending.json).toMatchObject({ pending: 4656, available: 0, reserved: 0, paid: 0 });
    expect(pending.json.nextReleaseAt).toBeTruthy();
    // Sem saldo liberado, saque é recusado.
    expect((await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: {} })).status).toBe(400);

    await backdateSale(sale.orderId);
    const released = await req('/producer/balance', { token: sale.producerToken });
    expect(released.json).toMatchObject({ pending: 0, released: 4656, available: 4656 });

    // Parcial acima do saldo e valor inválido são recusados.
    expect((await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: { amount: 4657 } })).status).toBe(400);
    expect((await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: { amount: -100 } })).status).toBe(400);

    const partial = await req('/producer/payouts', {
      method: 'POST', token: sale.producerToken, body: { pixKey: 'prod@pix.test', amount: 2000 },
    });
    expect(partial.status).toBe(201);
    expect(partial.json).toMatchObject({ kind: 'PRODUCER', amount: 2000, status: 'REQUESTED' });
    // Segunda solicitação aberta é conflito.
    expect((await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: { amount: 100 } })).status).toBe(409);
    expect((await req('/producer/balance', { token: sale.producerToken })).json)
      .toMatchObject({ available: 2656, reserved: 2000, paid: 0 });

    // Marcar pago sem aprovar é conflito; fluxo manual completo funciona.
    expect((await req(`/admin/payouts/${partial.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);
    expect((await req(`/admin/payouts/${partial.json.id}/approve`, { method: 'POST', token: adminToken, body: {} })).json.status).toBe('APPROVED');
    const paid = await req(`/admin/payouts/${partial.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: { note: 'Pix manual' } });
    expect(paid.json).toMatchObject({ status: 'PAID' });
    expect(paid.json.paidAt).toBeTruthy();
    expect((await req('/producer/balance', { token: sale.producerToken })).json)
      .toMatchObject({ available: 2656, reserved: 0, paid: 2000 });

    // Restante: recusa devolve o saldo integralmente.
    const rest = await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: {} });
    expect(rest.json).toMatchObject({ amount: 2656, status: 'REQUESTED' });
    const rejected = await req(`/admin/payouts/${rest.json.id}/reject`, {
      method: 'POST', token: adminToken, body: { reason: 'Chave Pix inválida' },
    });
    expect(rejected.json).toMatchObject({ status: 'REJECTED', rejectionReason: 'Chave Pix inválida' });
    expect((await req('/producer/balance', { token: sale.producerToken })).json)
      .toMatchObject({ available: 2656, reserved: 0, paid: 2000 });
    expect((await req('/producer/payouts', { token: sale.producerToken })).json.meta.total).toBe(2);

    // Audit log registra solicitação e pagamento do produtor.
    const logs = await prisma.auditLog.findMany({
      where: { entity: 'PayoutRequest', entityId: partial.json.id },
      select: { action: true },
    });
    expect(logs.map((l) => l.action).sort()).toEqual(['payout.approved', 'payout.paid', 'payout.requested']);
  }, 90000);

  it('afiliado: saque parcial baixa só o valor pago e o resto volta ao saldo', async () => {
    const sale = await makeSale('parcial');
    await backdateSale(sale.orderId);
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json.available).toBe(4655);

    const partial = await req('/affiliates/payouts', {
      method: 'POST', token: sale.affiliateToken, body: { pixKey: 'afil@pix.test', amount: 2000 },
    });
    expect(partial.status).toBe(201);
    expect(partial.json).toMatchObject({ kind: 'AFFILIATE', amount: 2000, status: 'REQUESTED' });
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json)
      .toMatchObject({ available: 2655, reserved: 2000, paid: 0 });

    await req(`/admin/payouts/${partial.json.id}/approve`, { method: 'POST', token: adminToken, body: {} });
    const paid = await req(`/admin/payouts/${partial.json.id}/mark-paid`, { method: 'POST', token: adminToken, body: {} });
    expect(paid.json.status).toBe('PAID');
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json)
      .toMatchObject({ available: 2655, reserved: 0, paid: 2000 });

    // O restante continua sacável (total).
    const rest = await req('/affiliates/payouts', { method: 'POST', token: sale.affiliateToken, body: {} });
    expect(rest.json).toMatchObject({ amount: 2655, status: 'REQUESTED' });
    await req(`/admin/payouts/${rest.json.id}/reject`, { method: 'POST', token: adminToken, body: { reason: 'teste' } });
    expect((await req('/affiliates/balance', { token: sale.affiliateToken })).json)
      .toMatchObject({ available: 2655, reserved: 0, paid: 2000 });
  }, 90000);

  it('reembolso após solicitação reduz saldo e admin não aprova saque sem cobertura', async () => {
    const sale = await makeSale('cobertura');
    await backdateSale(sale.orderId);
    const payout = await req('/producer/payouts', { method: 'POST', token: sale.producerToken, body: {} });
    expect(payout.json.amount).toBe(4656);

    const payment = await prisma.payment.findUnique({ where: { orderId: sale.orderId } });
    const refund = await req(`/finance/payments/${payment!.id}/refund`, {
      method: 'POST', token: adminToken, body: { reason: 'teste cobertura' },
    });
    expect([200, 201]).toContain(refund.status);

    expect((await req('/producer/balance', { token: sale.producerToken })).json)
      .toMatchObject({ released: 0, available: 0, reserved: 4656, paid: 0 });
    expect((await req(`/admin/payouts/${payout.json.id}/approve`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);
    // Recusar continua possível e limpa a reserva.
    const rejected = await req(`/admin/payouts/${payout.json.id}/reject`, {
      method: 'POST', token: adminToken, body: { reason: 'Venda reembolsada' },
    });
    expect(rejected.json.status).toBe('REJECTED');
    expect((await req('/producer/balance', { token: sale.producerToken })).json)
      .toMatchObject({ available: 0, reserved: 0, paid: 0 });
  }, 90000);

  it('acesso cruzado entre papéis nas rotas novas é negado', async () => {
    const sale = await makeSale('papeis');
    const buyer = sale.buyerToken;
    // Comprador não entra em área de produtor/afiliado/admin.
    expect((await req('/producer/balance', { token: buyer })).status).toBe(403);
    expect((await req('/producer/payouts', { method: 'POST', token: buyer, body: {} })).status).toBe(403);
    expect((await req('/affiliates/balance', { token: buyer })).status).toBe(403);
    expect((await req('/admin/payouts', { token: buyer })).status).toBe(403);
    expect((await req('/admin/users', { token: buyer })).status).toBe(403);
    // Produtor e afiliado não administram saques nem usuários.
    for (const token of [sale.producerToken, sale.affiliateToken]) {
      expect((await req('/admin/payouts', { token })).status).toBe(403);
      expect((await req('/admin/users', { token })).status).toBe(403);
      expect((await req('/admin/users/qualquer/suspend', { method: 'POST', token, body: {} })).status).toBe(403);
    }
    // Afiliado não vê saldo de produtor e vice-versa o produtor não saca comissão alheia.
    expect((await req('/producer/balance', { token: sale.affiliateToken })).status).toBe(403);
    // Sem token: 401.
    expect((await req('/producer/balance')).status).toBe(401);
    expect((await req('/admin/users')).status).toBe(401);
  }, 90000);

  it('suspensão bloqueia login, token e refresh; reativação devolve acesso e preserva dados', async () => {
    const sale = await makeSale('suspensao');
    const producer = await prisma.user.findUnique({ where: { email: sale.producerEmail } });
    expect(producer).toBeTruthy();

    // Admin não suspende a si mesmo nem outro admin.
    const admin = await prisma.user.findUnique({ where: { email: adminEmail } });
    expect((await req(`/admin/users/${admin!.id}/suspend`, { method: 'POST', token: adminToken, body: {} })).status).toBe(400);

    const suspended = await req(`/admin/users/${producer!.id}/suspend`, {
      method: 'POST', token: adminToken, body: { reason: 'Teste de suspensão' },
    });
    expect(suspended.status).toBe(200);
    expect(suspended.json).toMatchObject({ status: 'SUSPENDED', suspensionReason: 'Teste de suspensão' });
    expect(suspended.json.suspendedAt).toBeTruthy();
    // Suspender de novo é conflito.
    expect((await req(`/admin/users/${producer!.id}/suspend`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);

    // Token já emitido para de funcionar, login e refresh também.
    expect((await req('/auth/me', { token: sale.producerToken })).status).toBe(401);
    expect((await req('/producer/balance', { token: sale.producerToken })).status).toBe(401);
    const login = await req('/auth/login', { method: 'POST', body: { email: sale.producerEmail, password } });
    expect(login.status).toBe(401);
    const sessions = await prisma.refreshSession.findMany({ where: { userId: producer!.id, revokedAt: null } });
    expect(sessions.length).toBe(0);

    // Dados preservados: produto e venda continuam existindo.
    expect(await prisma.product.findUnique({ where: { id: sale.productId } })).toBeTruthy();
    expect(await prisma.sale.findFirst({ where: { orderId: sale.orderId } })).toBeTruthy();
    const listed = await req(`/admin/users?q=${encodeURIComponent(sale.producerEmail)}`, { token: adminToken });
    expect(listed.json.data[0]).toMatchObject({ status: 'SUSPENDED' });

    const reactivated = await req(`/admin/users/${producer!.id}/reactivate`, { method: 'POST', token: adminToken, body: {} });
    expect(reactivated.json).toMatchObject({ status: 'ACTIVE', suspendedAt: null, suspensionReason: null });
    const token = await relogin(sale.producerEmail);
    expect((await req('/producer/balance', { token })).status).toBe(200);
    // Reativar quem já está ativo é conflito.
    expect((await req(`/admin/users/${producer!.id}/reactivate`, { method: 'POST', token: adminToken, body: {} })).status).toBe(409);

    const logs = await prisma.auditLog.findMany({
      where: { entity: 'User', entityId: producer!.id },
      select: { action: true },
    });
    expect(logs.map((l) => l.action).sort()).toEqual(['user.reactivated', 'user.suspended']);
  }, 90000);

  it('concorrência: cupom de uso único só é consumido uma vez em checkouts paralelos', async () => {
    const producerEmail = `prod2-cupom-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Cupom');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `cupom-concorrencia-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Cupom', slug, description: 'Concorrência de cupom.', category: 'Teste', type: 'FILE' },
    });
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const coupon = await req(`/products/${productId}/coupons`, {
      method: 'POST', token: producerToken,
      body: { code: 'UNICO50', percentOff: 50, maxUses: 1 },
    });
    expect([200, 201]).toContain(coupon.status);

    const attempts = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        req('/checkout/orders', {
          method: 'POST',
          body: {
            slug,
            name: `Comprador ${i}`,
            email: `cupom-${i}-${suffix}@tz.test`,
            method: 'pix', document: '52998224725',
            couponCode: 'UNICO50',
          },
        }),
      ),
    );
    const succeeded = attempts.filter((a) => a.status === 201);
    const failed = attempts.filter((a) => a.status !== 201);
    expect(succeeded.length).toBe(1);
    expect(failed.length).toBe(7);
    for (const failure of failed) expect([400, 409]).toContain(failure.status);

    const stored = await prisma.coupon.findFirst({ where: { productId, code: 'UNICO50' } });
    // Reserva não consome: usedCount só sobe no pagamento confirmado.
    expect(stored?.usedCount).toBe(0);
    const discounted = await prisma.order.findMany({ where: { productId, couponCode: 'UNICO50' } });
    expect(discounted.length).toBe(1);
    expect(discounted[0].total).toBe(5000);
  }, 90000);
});
