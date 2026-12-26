import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createServer, Server, Socket } from 'node:net';
import { PrismaService } from '../src/database/prisma.service';
import { MailService } from '../src/modules/mail/mail.service';
import { AppModule } from '../src/app.module';

// Outbox de e-mail: SMTP falso que recusa o DATA (451, não enfileira)
// nas primeiras tentativas e depois aceita. Prova que o cadastro não
// quebra com SMTP fora, que o worker interno reenvia com backoff e
// que retry/dedupe nunca duplicam a entrega. Também cobre a
// paginação de GET /producers/following.
describe('TZ outbox de e-mail + paginação de seguidos (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  let mail: MailService;
  let smtp: Server;
  const inbox: Array<{ to: string; data: string }> = [];
  let failNextData = 0;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';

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
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  function mailsTo(email: string) {
    return inbox.filter((m) => m.to === email);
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
            if (failNextData > 0) {
              failNextData -= 1;
              data = '';
              socket.write('451 Temporary local problem, try later\r\n');
            } else {
              inbox.push({ to, data });
              data = '';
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
    // Worker rápido e backoff curto só neste teste.
    process.env.MAIL_OUTBOX_INTERVAL_MS = '250';
    process.env.MAIL_OUTBOX_BASE_DELAY_MS = '100';
    process.env.MAIL_OUTBOX_BATCH = '50';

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
  }, 90000);

  afterAll(async () => {
    for (const key of [
      'SMTP_HOST', 'SMTP_PORT', 'SMTP_STARTTLS', 'SMTP_FROM',
      'MAIL_OUTBOX_INTERVAL_MS', 'MAIL_OUTBOX_BASE_DELAY_MS',
      'MAIL_OUTBOX_BATCH', 'MAIL_OUTBOX_MAX_ATTEMPTS',
    ]) delete process.env[key];
    await app?.close();
    await new Promise<void>((resolve) => smtp?.close(() => resolve()));
  }, 60000);

  it('SMTP recusando: cadastro funciona, worker reenvia e entrega uma única vez', async () => {
    const email = `outbox-${suffix}@tz.test`;
    failNextData = 2; // tentativa inline + 1 retry recusados; o seguinte aceita

    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name: 'Outbox Teste', password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);

    const row = await prisma.emailOutbox.findFirst({
      where: { to: email },
      orderBy: { createdAt: 'desc' },
    });
    expect(row).toBeTruthy();
    expect(row!.status).not.toBe('SENT');
    expect(mailsTo(email)).toHaveLength(0);

    await waitFor(() => mailsTo(email).length === 1);
    const sent = await prisma.emailOutbox.findUnique({ where: { id: row!.id } });
    expect(sent!.status).toBe('SENT');
    expect(sent!.attempts).toBeGreaterThanOrEqual(3);
    expect(sent!.sentAt).toBeTruthy();
    expect(mailsTo(email)[0].data).toContain(`Message-ID: <outbox-${row!.id}@tz-store>`);

    // Retry posterior não duplica: SENT é terminal.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(mailsTo(email)).toHaveLength(1);
  }, 30000);

  it('dedupeKey: mesmo evento repetido e concorrente gera um e-mail só', async () => {
    const email = `dedupe-${suffix}@tz.test`;
    const dedupeKey = `new-sale:test-${suffix}`;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        mail.send(email, 'Nova venda — TZ Store', 'corpo de teste', { dedupeKey }),
      ),
    );
    expect(results.filter(Boolean).length).toBeGreaterThanOrEqual(1);
    const rows = await prisma.emailOutbox.findMany({ where: { dedupeKey } });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('SENT');
    expect(mailsTo(email)).toHaveLength(1);

    // Repetir depois de enviado também não reenvia.
    expect(await mail.send(email, 'Nova venda — TZ Store', 'corpo de teste', { dedupeKey })).toBe(true);
    expect(mailsTo(email)).toHaveLength(1);
  }, 60000);

  it('teto de tentativas: SMTP sempre recusando vira FAILED, sem entregar', async () => {
    const email = `failed-${suffix}@tz.test`;
    process.env.MAIL_OUTBOX_MAX_ATTEMPTS = '2';
    failNextData = 100;
    try {
      expect(await mail.send(email, 'Assunto', 'corpo')).toBe(false);
      await waitFor(async () => {
        const row = await prisma.emailOutbox.findFirst({ where: { to: email } });
        return row?.status === 'FAILED';
      });
      const row = await prisma.emailOutbox.findFirst({ where: { to: email } });
      expect(row!.attempts).toBe(2);
      expect(row!.lastError).toContain('451');
      expect(mailsTo(email)).toHaveLength(0);
    } finally {
      failNextData = 0;
      delete process.env.MAIL_OUTBOX_MAX_ATTEMPTS;
    }
  }, 30000);

  it('GET /producers/following pagina, busca e valida a query', async () => {
    const fanToken = await registerAndLogin(`fan-page-${suffix}@tz.test`, 'Fã Página');
    const producerIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const email = `prod-page${i}-${suffix}@tz.test`;
      await registerAndLogin(email, `Produtora Página ${i} ${suffix}`);
      const user = await prisma.user.update({
        where: { email },
        data: { roles: ['BUYER', 'PRODUCER'] },
        select: { id: true },
      });
      producerIds.push(user.id);
      const followed = await req(`/producers/${user.id}/follow`, { method: 'POST', token: fanToken, body: {} });
      expect([200, 201]).toContain(followed.status);
    }

    const page1 = await req('/producers/following?page=1&limit=2', { token: fanToken });
    expect(page1.status).toBe(200);
    expect(page1.json.data).toHaveLength(2);
    expect(page1.json.meta).toMatchObject({ page: 1, limit: 2, total: 3, pages: 2 });

    const page2 = await req('/producers/following?page=2&limit=2', { token: fanToken });
    expect(page2.json.data).toHaveLength(1);
    const seen = [...page1.json.data, ...page2.json.data].map((p: any) => p.id);
    expect(new Set(seen).size).toBe(3);
    expect(seen.sort()).toEqual([...producerIds].sort());

    // Sem query, o padrão continua devolvendo a lista (limit 20).
    const all = await req('/producers/following', { token: fanToken });
    expect(all.json.data).toHaveLength(3);
    expect(all.json.meta).toMatchObject({ page: 1, total: 3, pages: 1 });

    const search = await req(`/producers/following?q=${encodeURIComponent('Página 2')}`, { token: fanToken });
    expect(search.json.meta.total).toBe(1);
    expect(search.json.data[0].name).toContain('Página 2');

    expect((await req('/producers/following?limit=0', { token: fanToken })).status).toBe(400);
    expect((await req('/producers/following?page=0', { token: fanToken })).status).toBe(400);
    expect((await req('/producers/following?limit=101', { token: fanToken })).status).toBe(400);
  }, 60000);
});
