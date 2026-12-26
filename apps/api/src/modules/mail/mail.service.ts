import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { connect, Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { JobsService } from '../jobs/jobs.service';

export const MAIL_OUTBOX_JOB = 'mail.process-outbox';

export type MailSendOptions = {
  /**
   * Chave de idempotência do evento (ex.: `new-sale:<orderId>`).
   * Com ela, o mesmo evento nunca gera dois e-mails: a linha da
   * outbox é única por chave e reenvio só acontece via retry dela.
   */
  dedupeKey?: string;
};

/**
 * E-mail transacional via SMTP configurável por ambiente:
 * SMTP_HOST, SMTP_PORT (587 STARTTLS / 465 TLS), SMTP_USER,
 * SMTP_PASSWORD, SMTP_FROM, WEB_PUBLIC_URL.
 *
 * Outbox persistida (tabela EmailOutbox): todo envio é gravado antes
 * de tentar o SMTP e despachado na hora; se o SMTP falhar, a linha
 * volta para PENDING com backoff exponencial e o worker interno
 * tenta de novo até MAIL_OUTBOX_MAX_ATTEMPTS. O claim é atômico
 * (PENDING -> SENDING via updateMany condicional), então dois
 * workers/instâncias nunca enviam a mesma linha; SENT é terminal.
 * Sem SMTP_HOST (dev), a linha fica PENDING e nada é enviado — o
 * fluxo de negócio nunca quebra por causa de e-mail.
 *
 * Worker: job repetível na fila Redis (bucket dedupado entre
 * instâncias). MAIL_OUTBOX_WORKER_ENABLED (default ligado),
 * MAIL_OUTBOX_INTERVAL_MS (30000), MAIL_OUTBOX_BATCH (20),
 * MAIL_OUTBOX_BASE_DELAY_MS (60000), MAIL_OUTBOX_MAX_DELAY_MS
 * (3600000), MAIL_OUTBOX_MAX_ATTEMPTS (8).
 * Cliente SMTP mínimo (sem dependência externa): EHLO, STARTTLS,
 * AUTH LOGIN, MAIL/RCPT/DATA.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private processing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  get configured() {
    return Boolean(process.env.SMTP_HOST);
  }

  onModuleInit() {
    if (!this.jobs) {
      this.logger.error(
        'JobsService indisponível (JobsModule fora do AppModule?); worker da outbox desligado.',
      );
      return;
    }
    this.jobs.registerHandler(MAIL_OUTBOX_JOB, async () => {
      await this.processDue();
    });
    if (process.env.MAIL_OUTBOX_WORKER_ENABLED === 'false') return;
    const interval = this.envInt('MAIL_OUTBOX_INTERVAL_MS', 30000);
    this.jobs.scheduleRepeatable(MAIL_OUTBOX_JOB, interval);
  }

  /**
   * Enfileira na outbox e tenta despachar já. Devolve true só se o
   * SMTP aceitou agora; false = ficou na fila para retry (ou SMTP
   * não configurado). Nunca lança.
   */
  async send(to: string, subject: string, text: string, options: MailSendOptions = {}): Promise<boolean> {
    let row: { id: string; status: string } | null = null;
    try {
      row = options.dedupeKey
        ? await this.prisma.emailOutbox.upsert({
            where: { dedupeKey: options.dedupeKey },
            create: { dedupeKey: options.dedupeKey, to, subject, text },
            update: {},
            select: { id: true, status: true },
          })
        : await this.prisma.emailOutbox.create({
            data: { to, subject, text },
            select: { id: true, status: true },
          });
    } catch (err) {
      // Corrida no dedupeKey: outra chamada criou a linha primeiro
      // (P2002 no upsert concorrente). Reaproveita a linha existente
      // em vez de enviar direto e duplicar o e-mail.
      if (options.dedupeKey && (err as { code?: string })?.code === 'P2002') {
        row = await this.prisma.emailOutbox
          .findUnique({
            where: { dedupeKey: options.dedupeKey },
            select: { id: true, status: true },
          })
          .catch(() => null);
      }
      if (!row) {
        // Banco indisponível: tenta enviar direto para não perder o
        // e-mail (ex.: verificação de conta). Sem linha, sem retry.
        this.logger.error(`Outbox indisponível para ${to}: ${(err as Error).message}`);
        if (!this.configured) return false;
        try {
          await this.deliver(to, subject, text);
          return true;
        } catch (sendErr) {
          this.logger.error(`Falha ao enviar e-mail para ${to}: ${(sendErr as Error).message}`);
          return false;
        }
      }
    }
    if (!row) return false;
    if (row.status === 'SENT') return true;
    if (!this.configured) {
      this.logger.warn(`SMTP não configurado; e-mail para ${to} ficou na outbox: ${subject}`);
      return false;
    }
    return (await this.dispatchRow(row.id)) === 'sent';
  }

  /**
   * Processa as linhas vencidas (worker). Reivindica linhas presas
   * em SENDING há mais de 10 min (processo morreu no meio; o timeout
   * SMTP é 20s, então não há envio vivo por trás) e limpa SENT
   * antigos. Devolve contadores para log/teste.
   */
  async processDue(limit = this.envInt('MAIL_OUTBOX_BATCH', 20)) {
    const result = { claimed: 0, sent: 0, retried: 0, failed: 0 };
    if (!this.configured || this.processing) return result;
    this.processing = true;
    try {
      const now = new Date();
      await this.prisma.emailOutbox.updateMany({
        where: { status: 'SENDING', lockedAt: { lt: new Date(now.getTime() - 10 * 60 * 1000) } },
        data: { status: 'PENDING', nextAttemptAt: now, lockedAt: null },
      });
      const due = await this.prisma.emailOutbox.findMany({
        where: { status: 'PENDING', nextAttemptAt: { lte: now } },
        orderBy: [{ nextAttemptAt: 'asc' }, { createdAt: 'asc' }],
        take: limit,
        select: { id: true },
      });
      // Concorrência limitada: o claim atômico garante que nenhuma
      // linha é enviada duas vezes, mesmo com despachos em paralelo.
      const queue = [...due];
      const workers = Array.from({ length: Math.min(5, queue.length) }, async () => {
        for (;;) {
          const next = queue.shift();
          if (!next) return;
          const outcome = await this.dispatchRow(next.id);
          if (outcome === 'skipped') continue;
          result.claimed += 1;
          if (outcome === 'sent') result.sent += 1;
          else if (outcome === 'failed') result.failed += 1;
          else result.retried += 1;
        }
      });
      await Promise.all(workers);
      // Retenção: SENT com mais de 90 dias sai da tabela.
      await this.prisma.emailOutbox.deleteMany({
        where: { status: 'SENT', sentAt: { lt: new Date(now.getTime() - 90 * 86400000) } },
      });
      return result;
    } finally {
      this.processing = false;
    }
  }

  /** Claim atômico + uma tentativa de envio. Nunca lança. */
  private async dispatchRow(id: string): Promise<'sent' | 'retried' | 'failed' | 'skipped'> {
    const claim = await this.prisma.emailOutbox.updateMany({
      where: { id, status: 'PENDING', nextAttemptAt: { lte: new Date() } },
      data: { status: 'SENDING', lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claim.count === 0) {
      const row = await this.prisma.emailOutbox.findUnique({ where: { id }, select: { status: true } });
      return row?.status === 'SENT' ? 'sent' : 'skipped';
    }
    const row = await this.prisma.emailOutbox.findUniqueOrThrow({ where: { id } });
    try {
      await this.deliver(row.to, row.subject, row.text, `<outbox-${row.id}@tz-store>`);
      await this.prisma.emailOutbox.update({
        where: { id },
        data: { status: 'SENT', sentAt: new Date(), lockedAt: null, lastError: null },
      });
      return 'sent';
    } catch (err) {
      const message = (err as Error).message.slice(0, 500);
      const maxAttempts = this.envInt('MAIL_OUTBOX_MAX_ATTEMPTS', 8);
      if (row.attempts >= maxAttempts) {
        this.logger.error(`E-mail para ${row.to} desistiu após ${row.attempts} tentativas: ${message}`);
        // Transição condicional SENDING -> FAILED: só quem de fato
        // transiciona alerta os admins, então worker/retry repetido
        // (FAILED é terminal) nunca gera alerta duplicado.
        const transitioned = await this.prisma.emailOutbox.updateMany({
          where: { id, status: 'SENDING' },
          data: { status: 'FAILED', lockedAt: null, lastError: message },
        });
        if (transitioned.count === 1) {
          await this.alertAdminsEmailFailed(row, message);
        }
        return 'failed';
      } else {
        const base = this.envInt('MAIL_OUTBOX_BASE_DELAY_MS', 60000);
        const maxDelay = this.envInt('MAIL_OUTBOX_MAX_DELAY_MS', 3600000);
        const backoff = Math.min(base * 2 ** (row.attempts - 1), maxDelay);
        const jitter = Math.floor(Math.random() * backoff * 0.1);
        this.logger.warn(
          `E-mail para ${row.to} falhou (tentativa ${row.attempts}/${maxAttempts}); retry em ${Math.round((backoff + jitter) / 1000)}s: ${message}`,
        );
        await this.prisma.emailOutbox.update({
          where: { id },
          data: {
            status: 'PENDING',
            lockedAt: null,
            lastError: message,
            nextAttemptAt: new Date(Date.now() + backoff + jitter),
          },
        });
        return 'retried';
      }
    }
  }

  /**
   * Alerta interno quando um e-mail desiste de vez. Nunca lança:
   * falha ao notificar só loga, sem quebrar o worker da outbox.
   * Metadata leva só destino/assunto/erro resumido — nunca o corpo
   * (que pode conter link de reset/verificação). Não há tela de
   * outbox no admin; o link aponta para /admin/logs, a seção
   * existente mais próxima para investigar a falha.
   */
  private async alertAdminsEmailFailed(
    row: { id: string; to: string; subject: string; attempts: number },
    lastError: string,
  ) {
    try {
      await this.notifications.notifyAdmins(this.prisma, {
        type: 'email.failed',
        title: 'E-mail não entregue',
        message: `O e-mail "${row.subject}" para ${row.to} falhou após ${row.attempts} tentativa(s) e não será reenviado.`,
        link: '/admin/logs',
        metadata: {
          outboxId: row.id,
          to: row.to,
          subject: row.subject,
          attempts: row.attempts,
          lastError: lastError.slice(0, 200),
        },
      });
    } catch (err) {
      this.logger.error(`Falha ao alertar admins sobre e-mail FAILED ${row.id}: ${(err as Error).message}`);
    }
  }

  private envInt(name: string, fallback: number) {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  async sendEmailVerification(to: string, token: string) {
    const url = `${this.webUrl()}/account/verify-email?token=${encodeURIComponent(token)}`;
    return this.send(to, 'Confirme seu e-mail — TZ Store',
      `Bem-vindo à TZ Store!\n\nConfirme seu e-mail acessando:\n${url}\n\nO link vale por 24 horas. Se não foi você, ignore esta mensagem.`);
  }

  async sendEmailChange(to: string, token: string) {
    const url = `${this.webUrl()}/account/confirm-email?token=${encodeURIComponent(token)}`;
    return this.send(to, 'Confirme seu novo e-mail — TZ Store',
      `Você pediu para trocar o e-mail da sua conta TZ Store para este endereço.\n\nConfirme acessando:\n${url}\n\nO link vale por 24 horas. Se não foi você, ignore esta mensagem e sua conta continua com o e-mail atual.`);
  }

  async sendPasswordReset(to: string, token: string) {
    const url = `${this.webUrl()}/account/reset-password?token=${encodeURIComponent(token)}`;
    return this.send(to, 'Recuperação de senha — TZ Store',
      `Recebemos um pedido para redefinir sua senha.\n\nAcesse:\n${url}\n\nO link vale por 30 minutos. Se não foi você, ignore esta mensagem.`);
  }

  /** Aviso para quem segue o produtor quando ele publica produto novo. */
  async sendNewProductToFollower(to: string, producerName: string, productName: string, productSlug: string, dedupeKey?: string) {
    const url = `${this.webUrl()}/product/${encodeURIComponent(productSlug)}`;
    return this.send(to, `Produto novo de ${producerName} — TZ Store`,
      `${producerName} acabou de publicar "${productName}" na TZ Store.\n\nVeja o produto:\n${url}\n\nVocê recebe este aviso porque segue ${producerName}. Para parar, deixe de seguir o produtor na página dele.`, { dedupeKey });
  }

  /** Aviso de venda nova para o produtor (valor já formatado em R$). */
  async sendNewSale(to: string, productName: string, amountLabel: string, dedupeKey?: string) {
    const url = `${this.webUrl()}/producer/orders`;
    return this.send(to, `Nova venda: ${productName} — TZ Store`,
      `Você vendeu "${productName}" por ${amountLabel}.\n\nAcompanhe suas vendas e o saldo no painel do produtor:\n${url}`, { dedupeKey });
  }

  /** Saque aprovado ou pago (produtor ou afiliado). */
  async sendPayoutStatus(to: string, status: 'approved' | 'paid', amountLabel: string, panelPath: string, dedupeKey?: string) {
    const url = `${this.webUrl()}${panelPath}`;
    if (status === 'approved') {
      return this.send(to, 'Saque aprovado — TZ Store',
        `Seu saque de ${amountLabel} foi aprovado e aguarda o pagamento.\n\nAcompanhe pelo painel:\n${url}`, { dedupeKey });
    }
    return this.send(to, 'Saque pago — TZ Store',
      `Seu saque de ${amountLabel} foi pago.\n\nConfira o histórico no painel:\n${url}`, { dedupeKey });
  }

  private webUrl() {
    return (process.env.WEB_PUBLIC_URL ?? process.env.WEB_ORIGIN?.split(',')[0] ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  private deliver(to: string, subject: string, text: string, messageId?: string): Promise<void> {
    const host = process.env.SMTP_HOST!;
    const port = Number(process.env.SMTP_PORT ?? 587);
    const from = process.env.SMTP_FROM ?? 'no-reply@tzstore.local';
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASSWORD;

    return new Promise((resolve, reject) => {
      let socket: Socket = port === 465
        ? tlsConnect({ host, port, servername: host })
        : connect({ host, port });
      let buffer = '';
      const queue: Array<{ resolve: (line: string) => void; reject: (e: Error) => void }> = [];
      const timer = setTimeout(() => fail(new Error('Timeout SMTP')), 20000);

      const fail = (err: Error) => { clearTimeout(timer); socket.destroy(); reject(err); };
      socket.on('error', fail);
      const onData = (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let idx: number;
        while ((idx = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          // Respostas multilinha: "250-..." continua, "250 ..." encerra.
          if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
            queue.shift()?.resolve(line);
          }
        }
      };
      socket.on('data', onData);

      const read = () => new Promise<string>((res, rej) => queue.push({ resolve: res, reject: rej }));
      const cmd = async (line: string, expect = /^[23]/) => {
        socket.write(line + '\r\n');
        const reply = await read();
        if (!expect.test(reply)) throw new Error(`SMTP recusou "${line.split(' ')[0]}": ${reply}`);
        return reply;
      };

      (async () => {
        await read(); // greeting 220
        await cmd(`EHLO tz-store`);
        if (port !== 465 && process.env.SMTP_STARTTLS !== 'false') {
          await cmd('STARTTLS', /^220/);
          socket.removeListener('data', onData);
          socket = tlsConnect({ socket, servername: host });
          socket.on('error', fail);
          socket.on('data', onData);
          await new Promise<void>((res) => socket.once('secureConnect', res));
          await cmd('EHLO tz-store');
        }
        if (user && pass) {
          await cmd('AUTH LOGIN', /^334/);
          await cmd(Buffer.from(user).toString('base64'), /^334/);
          await cmd(Buffer.from(pass).toString('base64'), /^235/);
        }
        await cmd(`MAIL FROM:<${from}>`);
        await cmd(`RCPT TO:<${to}>`);
        await cmd('DATA', /^354/);
        const headers = [
          `From: TZ Store <${from}>`,
          `To: <${to}>`,
          `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
          ...(messageId ? [`Message-ID: ${messageId}`] : []),
          `Date: ${new Date().toUTCString()}`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=utf-8',
          '',
        ].join('\r\n');
        const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
        await cmd(`${headers}\r\n${body}\r\n.`);
        await cmd('QUIT').catch(() => undefined);
        clearTimeout(timer);
        socket.end();
        resolve();
      })().catch(fail);
    });
  }
}
