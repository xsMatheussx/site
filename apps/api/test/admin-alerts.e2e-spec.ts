import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer, Server, Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service';
import { MailService } from '../src/modules/mail/mail.service';
import { AppModule } from '../src/app.module';

// Alertas internos para admin: saque solicitado (afiliado e produtor),
// denúncia de avaliação (já existia; garante que continua) e e-mail
// que desiste na outbox (FAILED) geram notificação só para admins
// ativos, uma única vez por evento, com escopo por usuário.
// As asserções filtram pelo admin criado aqui e por ids únicos em
// metadata, pois outras suítes deixam admins no mesmo banco.
describe('TZ alertas internos para admin (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  let mail: MailService;
  let smtp: Server;
  let failNextData = 0;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let deletedAdminId: string;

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

  async function relogin(email: string) {
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  async function registerAndLogin(email: string, name: string) {
    expect((await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status).toBe(201);
    return relogin(email);
  }

  async function notifications(token: string) {
    const res = await req('/notifications?limit=100', { token });
    expect(res.status).toBe(200);
    return res.json.data as any[];
  }

  async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 15000) {
    const start = Date.now();
    for (;;) {
      if (await check()) return;
      if (Date.now() - start > timeoutMs) throw new Error('waitFor estourou o tempo');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  beforeAll(async () => {
    // SMTP falso que aceita tudo, exceto quando failNextData > 0
    // (mesma técnica de mail-outbox.e2e-spec.ts).
    smtp = createServer((socket: Socket) => {
      let buffer = '';
      let inData = false;
      socket.write('220 fake.smtp ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end < 0) break;
            buffer = buffer.slice(end + 5);
            inData = false;
            if (failNextData > 0) {
              failNextData -= 1;
              socket.write('451 Temporary local problem, try later\r\n');
            } else {
              socket.write('250 OK queued\r\n');
            }
            continue;
          }
          const idx = buffer.indexOf('\r\n');
          if (idx < 0) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const cmd = line.split(' ')[0].toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250 fake.smtp\r\n');
          else if (cmd === 'DATA') {
            inData = true;
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (cmd === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else socket.write('250 OK\r\n');
        }
      });
    });
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve));
    const port = (smtp.address() as any).port;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(port);
    process.env.SMTP_STARTTLS = 'false';
    process.env.SMTP_FROM = 'no-reply@tz.test';
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    process.env.MAIL_OUTBOX_INTERVAL_MS = '500';
    process.env.MAIL_OUTBOX_BASE_DELAY_MS = '100';
    process.env.MAIL_OUTBOX_BATCH = '50';
    process.env.MAIL_OUTBOX_MAX_ATTEMPTS = '2';

    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    mail = app.get(MailService);
    // Outras suítes deixam e-mails PENDING (sem SMTP); sem limpar, o
    // worker drenaria esse backlog e consumiria as falhas do SMTP
    // falso destinadas a este teste.
    await prisma.emailOutbox.deleteMany({ where: { status: { in: ['PENDING', 'SENDING'] } } });
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-alerts-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Alertas');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);

    // Admin excluído (deletedAt) não pode receber alerta nenhum.
    const deletedEmail = `admin-del-${suffix}@tz.test`;
    await registerAndLogin(deletedEmail, 'Admin Excluído');
    const deleted = await prisma.user.update({
      where: { email: deletedEmail },
      data: { roles: ['ADMIN'], deletedAt: new Date() },
      select: { id: true },
    });
    deletedAdminId = deleted.id;
  }, 90000);

  afterAll(async () => {
    for (const key of [
      'SMTP_HOST', 'SMTP_PORT', 'SMTP_STARTTLS', 'SMTP_FROM',
      'MAIL_OUTBOX_INTERVAL_MS', 'MAIL_OUTBOX_BASE_DELAY_MS',
      'MAIL_OUTBOX_BATCH', 'MAIL_OUTBOX_MAX_ATTEMPTS',
    ]) delete process.env[key];
    await app?.close();
    await new Promise<void>((resolve) => smtp?.close(() => resolve()));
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

  it('saque de afiliado e de produtor alertam o admin (e só ele)', async () => {
    // Produtor + produto + programa 50% + venda confirmada.
    const producerEmail = `prod-alerts-${suffix}@tz.test`;
    let producerToken = await registerAndLogin(producerEmail, 'Produtor Alertas');
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const slug = `alerts-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: 'Produto Alertas', slug, description: 'Produto para teste de alertas.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    const productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    const program = await req(`/affiliates/programs/${productId}`, {
      method: 'POST', token: producerToken,
      body: { commissionType: 'PERCENTAGE', commissionValue: 50, approvalMode: 'AUTO' },
    });

    const affiliateEmail = `afil-alerts-${suffix}@tz.test`;
    let affiliateToken = await registerAndLogin(affiliateEmail, 'Afiliado Alertas');
    await req('/affiliates/enable', { method: 'POST', token: affiliateToken, body: {} });
    affiliateToken = await relogin(affiliateEmail);
    await fillPayoutData(affiliateToken);
    await req(`/affiliates/programs/${program.json.id}/apply`, { method: 'POST', token: affiliateToken, body: {} });
    const link = await req(`/affiliates/programs/${program.json.id}/link`, { method: 'POST', token: affiliateToken, body: {} });

    const buyerEmail = `comp-alerts-${suffix}@tz.test`;
    const buyerToken = await registerAndLogin(buyerEmail, 'Comprador Alertas');
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Alertas', email: buyerEmail, method: 'pix', document: '52998224725', affiliateCode: link.json.code },
    });
    expect(order.status).toBe(201);
    expect([200, 201]).toContain((await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } })).status);

    // Garantia vencida: comissão liberada e saldo do produtor sacável.
    const past = new Date(Date.now() - 30 * 86400000);
    await prisma.sale.updateMany({ where: { orderId: order.json.orderId }, data: { createdAt: past } });
    await prisma.commission.updateMany({ where: { orderId: order.json.orderId }, data: { availableAt: past } });
    expect((await req('/admin/commissions/release-due', { method: 'POST', token: adminToken, body: {} })).status).toBe(200);

    // --- Saque do afiliado (comissão de 50% de R$ 100,00) ---
    const affiliatePayout = await req('/affiliates/payouts', { method: 'POST', token: affiliateToken, body: { pixKey: 'afil@pix' } });
    expect(affiliatePayout.status).toBe(201);

    const adminAfterAffiliate = await notifications(adminToken);
    const affiliateAlerts = adminAfterAffiliate.filter(
      (n) => n.type === 'payout.requested' && n.metadata?.payoutRequestId === affiliatePayout.json.id,
    );
    expect(affiliateAlerts).toHaveLength(1);
    expect(affiliateAlerts[0].link).toBe('/admin/payouts');
    expect(affiliateAlerts[0].title).toContain('afiliado');
    expect(affiliateAlerts[0].message).toContain('Afiliado Alertas');
    expect(affiliateAlerts[0].message).toContain(affiliateEmail);
    expect(affiliateAlerts[0].message).toContain('46,55');
    expect(affiliateAlerts[0].metadata).toMatchObject({ amount: 4655, kind: 'AFFILIATE' });

    // Solicitante e usuário comum não recebem o alerta de admin.
    for (const token of [affiliateToken, buyerToken, producerToken]) {
      const own = await notifications(token);
      expect(own.some((n) => n.metadata?.payoutRequestId === affiliatePayout.json.id)).toBe(false);
    }
    // Escopo: usuário comum não vê nem marca lida a notificação do admin.
    expect((await req(`/notifications/${affiliateAlerts[0].id}/read`, { method: 'PATCH', token: buyerToken })).status).toBe(404);

    // --- Saque do produtor (líquido: 10000 - 689 de taxa - 4655 de comissão) ---
    const producerPayout = await req('/producer/payouts', { method: 'POST', token: producerToken, body: { pixKey: 'prod@pix' } });
    expect(producerPayout.status).toBe(201);

    const adminAfterProducer = await notifications(adminToken);
    const producerAlerts = adminAfterProducer.filter(
      (n) => n.type === 'payout.requested' && n.metadata?.payoutRequestId === producerPayout.json.id,
    );
    expect(producerAlerts).toHaveLength(1);
    expect(producerAlerts[0].link).toBe('/admin/payouts');
    expect(producerAlerts[0].title).toContain('produtor');
    expect(producerAlerts[0].message).toContain('Produtor Alertas');
    expect(producerAlerts[0].message).toContain(producerEmail);
    expect(producerAlerts[0].message).toContain('46,56');
    expect(producerAlerts[0].metadata).toMatchObject({ amount: 4656, kind: 'PRODUCER' });

    for (const token of [producerToken, buyerToken]) {
      const own = await notifications(token);
      expect(own.some((n) => n.metadata?.payoutRequestId === producerPayout.json.id)).toBe(false);
    }

    // Admin com deletedAt ficou de fora dos dois alertas.
    expect(await prisma.notification.count({
      where: { userId: deletedAdminId, type: 'payout.requested' },
    })).toBe(0);

    // --- Denúncia de avaliação continua alertando o admin ---
    const review = await req(`/products/${productId}/reviews`, {
      method: 'POST', token: buyerToken, body: { rating: 5, comment: 'Produto ótimo.' },
    });
    expect(review.status).toBe(201);
    const strangerToken = await registerAndLogin(`estranho-alerts-${suffix}@tz.test`, 'Estranho Alertas');
    const list = await req(`/products/${productId}/reviews`);
    const reviewId = list.json.data[0].id;
    const reported = await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: strangerToken, body: { reason: 'SPAM' },
    });
    expect(reported.status).toBe(201);
    // Denúncia duplicada (409) não gera segundo alerta.
    expect((await req(`/reviews/${reviewId}/report`, {
      method: 'POST', token: strangerToken, body: { reason: 'SPAM' },
    })).status).toBe(409);

    const reportAlerts = (await notifications(adminToken)).filter(
      (n) => n.type === 'review.reported' && n.metadata?.reportId === reported.json.id,
    );
    expect(reportAlerts).toHaveLength(1);
    expect(reportAlerts[0].link).toBe('/admin/reviews');
    expect((await notifications(buyerToken)).some((n) => n.metadata?.reportId === reported.json.id)).toBe(false);
  }, 120000);

  it('e-mail que atinge o teto vira FAILED e alerta o admin uma única vez', async () => {
    const email = `failed-alerts-${suffix}@tz.test`;
    const subject = `Assunto falho ${suffix}`;
    // Corpo com segredo: nunca pode vazar para a notificação.
    const secret = `token-secreto-${suffix}`;
    failNextData = 100;
    try {
      expect(await mail.send(email, subject, `Recupere sua senha: https://exemplo.test/reset?token=${secret}`)).toBe(false);
      await waitFor(async () => {
        const row = await prisma.emailOutbox.findFirst({ where: { to: email } });
        return row?.status === 'FAILED';
      });
    } finally {
      failNextData = 0;
    }
    const row = await prisma.emailOutbox.findFirst({ where: { to: email } });
    expect(row!.attempts).toBe(2);
    expect(row!.lastError).toContain('451');

    const alertsFor = async () =>
      (await notifications(adminToken)).filter(
        (n) => n.type === 'email.failed' && n.metadata?.outboxId === row!.id,
      );
    const alerts = await alertsFor();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].link).toBe('/admin/logs');
    expect(alerts[0].message).toContain(email);
    expect(alerts[0].message).toContain(subject);
    expect(alerts[0].metadata).toMatchObject({ to: email, subject, attempts: 2 });
    expect(alerts[0].metadata.lastError).toContain('451');
    expect(JSON.stringify(alerts[0])).not.toContain(secret);

    // Worker rodando de novo não duplica: FAILED é terminal.
    await mail.processDue();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await mail.processDue();
    expect(await alertsFor()).toHaveLength(1);

    // Usuário comum não recebe nem marca lido o alerta.
    const commonToken = await registerAndLogin(`comum-alerts-${suffix}@tz.test`, 'Comum Alertas');
    expect((await notifications(commonToken)).some((n) => n.metadata?.outboxId === row!.id)).toBe(false);
    expect((await req(`/notifications/${alerts[0].id}/read`, { method: 'PATCH', token: commonToken })).status).toBe(404);

    // Admin com deletedAt também ficou de fora.
    expect(await prisma.notification.count({
      where: { userId: deletedAdminId, type: 'email.failed' },
    })).toBe(0);
  }, 60000);
});
