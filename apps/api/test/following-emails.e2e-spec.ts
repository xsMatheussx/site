import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer, Server, Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';

// Página "Produtores que sigo" (GET /producers/following) e e-mails
// transacionais novos (produto novo p/ seguidor, venda nova, saque
// aprovado/pago) usando um SMTP falso local: servidor TCP mínimo que
// fala o protocolo e guarda as mensagens recebidas.
describe('TZ seguindo + e-mails transacionais (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  let smtp: Server;
  const inbox: Array<{ to: string; data: string }> = [];
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  const producerEmail = `prod-mail-${suffix}@tz.test`;
  const fanEmail = `fan-mail-${suffix}@tz.test`;
  const buyerEmail = `comp-mail-${suffix}@tz.test`;
  const adminEmail = `admin-mail-${suffix}@tz.test`;
  let producerToken: string;
  let producerId: string;
  let fanToken: string;
  let buyerToken: string;
  let adminToken: string;
  let productId: string;
  let slug: string;
  let orderId: string;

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

  function mailsTo(email: string, subjectPart: string) {
    // O assunto vai codificado em base64 no cabeçalho (UTF-8).
    return inbox.filter((m) => {
      if (m.to !== email) return false;
      const encoded = m.data.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)?.[1];
      const subject = encoded ? Buffer.from(encoded, 'base64').toString('utf8') : '';
      return subject.includes(subjectPart);
    });
  }

  beforeAll(async () => {
    // SMTP falso local (sem STARTTLS, sem auth).
    smtp = createServer((socket: Socket) => {
      let buffer = '';
      let to = '';
      let inData = false;
      let data = '';
      socket.write('220 fake.smtp ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        for (;;) {
          if (inData) {
            const end = buffer.indexOf('\r\n.\r\n');
            if (end < 0) break;
            data += buffer.slice(0, end);
            buffer = buffer.slice(end + 5);
            inData = false;
            inbox.push({ to, data });
            data = '';
            socket.write('250 OK queued\r\n');
            continue;
          }
          const idx = buffer.indexOf('\r\n');
          if (idx < 0) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const cmd = line.split(' ')[0].toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250 fake.smtp\r\n');
          else if (cmd === 'MAIL') socket.write('250 OK\r\n');
          else if (cmd === 'RCPT') {
            to = line.match(/<([^>]+)>/)?.[1] ?? '';
            socket.write('250 OK\r\n');
          } else if (cmd === 'DATA') {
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

    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    producerToken = await registerAndLogin(producerEmail, `Produtora Mail ${suffix}`);
    await req('/users/me/producer', { method: 'POST', token: producerToken, body: {} });
    producerToken = await relogin(producerEmail);
    await fillPayoutData(producerToken);
    const me = await req('/auth/me', { token: producerToken });
    producerId = me.json.id ?? me.json.user?.id;
    expect(producerId).toBeTruthy();

    slug = `mail-${suffix}`;
    const created = await req('/products', {
      method: 'POST', token: producerToken,
      body: { name: `Produto Mail ${suffix}`, slug, description: 'Produto para teste de e-mail.', category: 'Teste', type: 'FILE' },
    });
    expect(created.status).toBe(201);
    productId = created.json.id;
    await req(`/products/${productId}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 10000 } });

    fanToken = await registerAndLogin(fanEmail, 'Fã Mail');
    buyerToken = await registerAndLogin(buyerEmail, 'Comprador Mail');
    await registerAndLogin(adminEmail, 'Admin Mail');
    await prisma.user.update({ where: { email: adminEmail }, data: { roles: ['ADMIN'] } });
    adminToken = await relogin(adminEmail);
    inbox.length = 0; // ignora e-mails de verificação do cadastro
  }, 90000);

  afterAll(async () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_STARTTLS;
    delete process.env.SMTP_FROM;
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

  it('GET /producers/following lista quem o usuário segue, escopado e com login', async () => {
    expect((await req('/producers/following')).status).toBe(401);

    const empty = await req('/producers/following', { token: fanToken });
    expect(empty.status).toBe(200);
    expect(empty.json.data).toEqual([]);
    expect(empty.json.meta.total).toBe(0);

    const followed = await req(`/producers/${producerId}/follow`, { method: 'POST', token: fanToken, body: {} });
    expect([200, 201]).toContain(followed.status);

    const list = await req('/producers/following', { token: fanToken });
    expect(list.status).toBe(200);
    expect(list.json.meta.total).toBe(1);
    expect(list.json.data[0]).toMatchObject({
      id: producerId,
      productsCount: 0,
      followersCount: 1,
      rating: { average: null, count: 0 },
    });
    expect(list.json.data[0].name).toContain('Produtora Mail');
    expect(list.json.data[0].followedAt).toBeTruthy();

    // Escopo: outro usuário não vê a lista do fã.
    const other = await req('/producers/following', { token: buyerToken });
    expect(other.json.data).toEqual([]);
  });

  it('publicar produto envia e-mail ao seguidor uma única vez', async () => {
    const publish = await req(`/products/${productId}`, {
      method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
    });
    expect(publish.status).toBe(200);

    const mails = mailsTo(fanEmail, 'Produto novo');
    expect(mails).toHaveLength(1);
    expect(mails[0].data).toContain(`Produto Mail ${suffix}`);
    expect(mails[0].data).toContain(`/product/${slug}`);

    const list = await req('/producers/following', { token: fanToken });
    expect(list.json.data[0].productsCount).toBe(1);

    // Despublicar e republicar não avisa de novo.
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'DRAFT' } });
    await req(`/products/${productId}`, { method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' } });
    expect(mailsTo(fanEmail, 'Produto novo')).toHaveLength(1);
  });

  it('venda nova envia e-mail ao produtor uma única vez', async () => {
    const order = await req('/checkout/orders', {
      method: 'POST', token: buyerToken,
      body: { slug, name: 'Comprador Mail', email: buyerEmail, method: 'pix', document: '52998224725' },
    });
    expect(order.status).toBe(201);
    orderId = order.json.orderId;
    const confirm = await req(`/checkout/orders/${orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect([200, 201]).toContain(confirm.status);

    const mails = mailsTo(producerEmail, 'Nova venda');
    expect(mails).toHaveLength(1);
    expect(mails[0].data).toContain(`Produto Mail ${suffix}`);
    expect(mails[0].data).toContain('R$');
    expect(mails[0].data).toContain('/producer/orders');

    // Reconfirmar não duplica o e-mail.
    await req(`/checkout/orders/${orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
    expect(mailsTo(producerEmail, 'Nova venda')).toHaveLength(1);
  });

  it('saque aprovado e pago enviam e-mail ao dono', async () => {
    // Envelhece a venda para fora da janela de garantia.
    const past = new Date(Date.now() - 30 * 86400000);
    await prisma.sale.updateMany({ where: { orderId }, data: { createdAt: past } });

    const payout = await req('/producer/payouts', {
      method: 'POST', token: producerToken, body: { pixKey: 'prod@pix.test', amount: 2000 },
    });
    expect(payout.status).toBe(201);

    const approved = await req(`/admin/payouts/${payout.json.id}/approve`, {
      method: 'POST', token: adminToken, body: {},
    });
    expect(approved.json.status).toBe('APPROVED');
    const approvedMails = mailsTo(producerEmail, 'Saque aprovado');
    expect(approvedMails).toHaveLength(1);
    expect(approvedMails[0].data).toContain('/producer/payouts');

    const paid = await req(`/admin/payouts/${payout.json.id}/mark-paid`, {
      method: 'POST', token: adminToken, body: { note: 'Pix manual' },
    });
    expect(paid.json.status).toBe('PAID');
    const paidMails = mailsTo(producerEmail, 'Saque pago');
    expect(paidMails).toHaveLength(1);
    expect(paidMails[0].data).toContain('R$');
  });

  it('sem SMTP configurado, publicar e vender continuam funcionando', async () => {
    delete process.env.SMTP_HOST;
    try {
      const slug2 = `mail2-${suffix}`;
      const created = await req('/products', {
        method: 'POST', token: producerToken,
        body: { name: `Produto Sem SMTP ${suffix}`, slug: slug2, description: 'Produto publicado sem SMTP configurado.', category: 'Teste', type: 'FILE' },
      });
      expect(created.status).toBe(201);
      await req(`/products/${created.json.id}/offers`, { method: 'POST', token: producerToken, body: { name: 'Oferta', price: 5000 } });
      const publish = await req(`/products/${created.json.id}`, {
        method: 'PATCH', token: producerToken, body: { status: 'PUBLISHED' },
      });
      expect(publish.status).toBe(200);

      const order = await req('/checkout/orders', {
        method: 'POST', token: buyerToken,
        body: { slug: slug2, name: 'Comprador Mail', email: buyerEmail, method: 'pix', document: '52998224725' },
      });
      expect(order.status).toBe(201);
      const confirm = await req(`/checkout/orders/${order.json.orderId}/confirm`, { method: 'POST', body: { checkoutToken: order.json.checkoutToken } });
      expect([200, 201]).toContain(confirm.status);
      // Nenhum e-mail novo chegou ao SMTP falso.
      expect(mailsTo(fanEmail, 'Produto novo')).toHaveLength(1);
      expect(mailsTo(producerEmail, 'Nova venda')).toHaveLength(1);
    } finally {
      process.env.SMTP_HOST = '127.0.0.1';
    }
  });
});
