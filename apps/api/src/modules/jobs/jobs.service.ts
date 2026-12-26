import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import Redis from 'ioredis';

export interface JobContext {
  /** Id estável do job (uuid), o mesmo em retries e na DLQ. */
  jobId: string;
  name: string;
  /** Tentativas já feitas antes desta execução (0 na primeira). */
  attempts: number;
  dedupeKey: string | null;
  enqueuedAt: string;
}

export type JobHandler = (
  payload: any,
  ctx: JobContext,
) => Promise<void> | void;

export interface EnqueueOptions {
  /**
   * Idempotência: enquanto a chave existir (TTL), enfileirar de novo
   * com o mesmo nome+dedupeKey devolve null e não cria outro job.
   */
  dedupeKey?: string;
  /** Atraso antes do job ficar visível para o worker. */
  delayMs?: number;
  /** TTL da chave de dedupe (padrão JOBS_DEDUPE_TTL_MS, 24h). */
  dedupeTtlMs?: number;
  /** Máximo de execuções antes da DLQ (padrão JOBS_MAX_ATTEMPTS, 5). */
  maxAttempts?: number;
}

export interface RepeatableOptions {
  payload?: unknown;
  /**
   * true: o bucket atual já é elegível (roda na subida, uma vez por
   * bucket entre todas as instâncias). false (padrão): só a partir
   * do próximo bucket, como o setInterval antigo que esperava o
   * primeiro intervalo.
   */
  runImmediately?: boolean;
}

export interface JobsStats {
  available: boolean;
  stream: number | null;
  pending: number | null;
  delayed: number | null;
  deadLetter: number | null;
  handlers: string[];
  repeatables: string[];
}

interface Envelope {
  id: string;
  name: string;
  /** Payload já serializado em JSON (string), nunca objeto cru. */
  payload: string;
  attempts: number;
  dedupeKey: string;
  enqueuedAt: string;
  maxAttempts: number;
}

interface RepeatableEntry {
  name: string;
  intervalMs: number;
  payload: unknown;
  firstEligibleBucket: number;
  lastAttemptedBucket: number | null;
}

type EnqueueResult = { id: string | null; deduped: boolean; error?: Error };

/**
 * Enfileira com dedupe atômico: SET NX da chave de dedupe e o
 * XADD/ZADD acontecem no mesmo script, então não existe janela em
 * que a chave existe sem o job (nem job duplicado por corrida).
 * KEYS: [dedupeKey|'', stream, delayed]
 * ARGV: [id, name, payload, attempts, dedupeKey, enqueuedAt,
 *        delayMs, runAtMs, dedupeTtlMs, envelopeJson, streamMaxLen,
 *        maxAttempts]
 */
const ENQUEUE_SCRIPT = `
if KEYS[1] ~= '' then
  local ok = redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[9])
  if not ok then return {0, ''} end
end
if tonumber(ARGV[7]) > 0 then
  redis.call('ZADD', KEYS[3], ARGV[8], ARGV[10])
  return {1, ARGV[1]}
end
local maxlen = tonumber(ARGV[11])
if maxlen > 0 then
  redis.call('XADD', KEYS[2], 'MAXLEN', '~', maxlen, '*',
    'id', ARGV[1], 'name', ARGV[2], 'payload', ARGV[3],
    'attempts', ARGV[4], 'dedupeKey', ARGV[5], 'enqueuedAt', ARGV[6],
    'maxAttempts', ARGV[12])
else
  redis.call('XADD', KEYS[2], '*',
    'id', ARGV[1], 'name', ARGV[2], 'payload', ARGV[3],
    'attempts', ARGV[4], 'dedupeKey', ARGV[5], 'enqueuedAt', ARGV[6],
    'maxAttempts', ARGV[12])
end
return {1, ARGV[1]}
`;

/**
 * Promove jobs atrasados vencidos do sorted set para a stream,
 * atomicamente (quem promove remove do zset no mesmo script, então
 * duas instâncias nunca promovem o mesmo job).
 * KEYS: [delayed, stream]  ARGV: [nowMs, limit, streamMaxLen]
 */
const PROMOTE_SCRIPT = `
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
local maxlen = tonumber(ARGV[3])
for _, member in ipairs(due) do
  local env = cjson.decode(member)
  if maxlen > 0 then
    redis.call('XADD', KEYS[2], 'MAXLEN', '~', maxlen, '*',
      'id', env.id, 'name', env.name, 'payload', env.payload,
      'attempts', tostring(env.attempts), 'dedupeKey', env.dedupeKey or '',
      'enqueuedAt', env.enqueuedAt, 'maxAttempts', tostring(env.maxAttempts))
  else
    redis.call('XADD', KEYS[2], '*',
      'id', env.id, 'name', env.name, 'payload', env.payload,
      'attempts', tostring(env.attempts), 'dedupeKey', env.dedupeKey or '',
      'enqueuedAt', env.enqueuedAt, 'maxAttempts', tostring(env.maxAttempts))
  end
  redis.call('ZREM', KEYS[1], member)
end
return #due
`;


/**
 * Normaliza a resposta do XREADGROUP: o transformer do ioredis
 * devolve [stream, entries] achatado para uma stream, enquanto o
 * Redis cru devolve [[stream, entries], ...]. Aceita os dois.
 */
function parseReadGroupReply(reply: unknown): Array<[string, string[]]> {
  if (!Array.isArray(reply) || reply.length === 0) return [];
  if (typeof reply[0] === 'string') {
    return (reply[1] as Array<[string, string[]]>) ?? [];
  }
  return (reply as Array<[string, Array<[string, string[]]>]>).flatMap(
    (pair) => pair?.[1] ?? [],
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function fieldsToRecord(fields: string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) {
    record[fields[i]] = fields[i + 1];
  }
  return record;
}

/**
 * Fila de jobs real sobre Redis Streams (ioredis, sem dependência
 * nova), substituindo os setInterval internos dos services.
 *
 * Desenho:
 * - Stream `tz:jobs:stream` + consumer group `tz:jobs:workers`:
 *   cada job é entregue a uma única instância; XACK só após o
 *   handler terminar. Job de instância que morreu fica pending e é
 *   reivindicado via XAUTOCLAIM após JOBS_RECLAIM_IDLE_MS (5min).
 * - Atraso e retry com backoff exponencial + jitter vivem no
 *   sorted set `tz:jobs:delayed`, promovidos para a stream quando
 *   vencem (script Lua atômico).
 * - Após maxAttempts execuções com erro, o job vai para a
 *   dead-letter stream `tz:jobs:dlq` com o erro, e é ackado.
 * - Idempotência de enqueue: dedupeKey vira SET NX com TTL no mesmo
 *   script Lua do XADD. Entrega é at-least-once (crash entre handler
 *   e XACK reexecuta), então handlers precisam ser idempotentes —
 *   os 4 jobs atuais já são.
 * - Repeatables: bucket = floor(now / intervalMs); cada instância
 *   tenta enfileirar com dedupeKey `repeat:<nome>:<bucket>`, só uma
 *   vence por bucket. Sem líder fixo: se a vencedora morrer, o job
 *   já está na stream e outra instância executa.
 *
 * Degradação: sem Redis, enqueue devolve null (logado), o worker
 * fica tentando reconectar sem derrubar o app, e os métodos dos
 * jobs continuam chamáveis manualmente/sob demanda.
 * JOBS_WORKER=off desliga worker e o ticker de repeatables (testes),
 * mantendo enqueue/dedupe/processOnce/drain utilizáveis.
 *
 * Env: REDIS_URL, JOBS_WORKER, JOBS_PREFIX (tz:jobs), JOBS_GROUP,
 * JOBS_CONSUMER, JOBS_CONCURRENCY (1), JOBS_MAX_ATTEMPTS (5),
 * JOBS_RETRY_BASE_MS (5000), JOBS_RETRY_MAX_MS (300000),
 * JOBS_RECLAIM_IDLE_MS (300000), JOBS_STREAM_MAXLEN (10000),
 * JOBS_DEDUPE_TTL_MS (86400000), JOBS_BLOCK_MS (1000).
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private readonly repeatables = new Map<string, RepeatableEntry>();

  private readonly prefix: string;
  private readonly streamKey: string;
  private readonly dlqKey: string;
  private readonly delayedKey: string;
  private readonly group: string;
  private readonly consumer: string;
  private readonly concurrency: number;
  private readonly defaultMaxAttempts: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly reclaimIdleMs: number;
  private readonly streamMaxLen: number;
  private readonly dedupeTtlMs: number;
  private readonly blockMs: number;
  private readonly redisUrl: string;

  /** Cliente de comandos (enqueue/ack/promote/...). */
  private readonly client: Redis;
  /** Conexão dedicada do XREADGROUP bloqueante, criada no start. */
  private blockingClient: Redis | null = null;

  private workerDesired: boolean;
  private loopPromise: Promise<void> | null = null;
  private ticker: NodeJS.Timeout | null = null;
  private tickerIntervalMs = 0;
  private tickInFlight = false;
  private groupReady = false;
  private destroyed = false;
  private lastWorkerWarnAt = 0;

  constructor(@Optional() private readonly config?: ConfigService) {
    this.redisUrl = this.env('REDIS_URL', 'redis://localhost:6379');
    this.prefix = this.env('JOBS_PREFIX', 'tz:jobs');
    this.streamKey = `${this.prefix}:stream`;
    this.dlqKey = `${this.prefix}:dlq`;
    this.delayedKey = `${this.prefix}:delayed`;
    this.group = this.env('JOBS_GROUP', `${this.prefix}:workers`);
    this.consumer = this.env(
      'JOBS_CONSUMER',
      `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
    );
    this.concurrency = Math.min(20, Math.max(1, this.envInt('JOBS_CONCURRENCY', 1)));
    this.defaultMaxAttempts = Math.max(1, this.envInt('JOBS_MAX_ATTEMPTS', 5));
    this.retryBaseMs = Math.max(0, this.envInt('JOBS_RETRY_BASE_MS', 5000));
    this.retryMaxMs = Math.max(this.retryBaseMs, this.envInt('JOBS_RETRY_MAX_MS', 300000));
    this.reclaimIdleMs = Math.max(0, this.envInt('JOBS_RECLAIM_IDLE_MS', 300000));
    this.streamMaxLen = Math.max(0, this.envInt('JOBS_STREAM_MAXLEN', 10000));
    this.dedupeTtlMs = Math.max(1000, this.envInt('JOBS_DEDUPE_TTL_MS', 86400000));
    this.blockMs = Math.max(100, this.envInt('JOBS_BLOCK_MS', 1000));
    this.workerDesired = !['off', 'false', '0', 'no'].includes(
      this.env('JOBS_WORKER', 'on').toLowerCase(),
    );

    this.client = this.newClient(false);
    this.client.connect().catch(() => undefined);
  }

  // ------------------------------------------------------------ env

  private env(name: string, fallback: string): string {
    const fromConfig = this.config?.get<string>(name);
    if (fromConfig !== undefined && fromConfig !== null && fromConfig !== '') {
      return String(fromConfig);
    }
    return process.env[name] ?? fallback;
  }

  private envInt(name: string, fallback: number): number {
    const value = Number(this.env(name, String(fallback)));
    return Number.isFinite(value) ? Math.floor(value) : fallback;
  }

  private newClient(blocking: boolean): Redis {
    const client = new Redis(this.redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 2000,
      // Comando comum falha rápido sem Redis; o bloqueante espera a
      // reconexão porque o loop dele já trata erro e tenta de novo.
      maxRetriesPerRequest: blocking ? null : 2,
      ...(blocking ? {} : { commandTimeout: 5000 }),
      retryStrategy: (times: number) => Math.min(times * 200, 2000),
    });
    // Erro de conexão é tratado nos chamadores (degradação); sem
    // listener o ioredis derrubaria o processo com unhandled error.
    client.on('error', () => undefined);
    return client;
  }

  /**
   * Com enableOfflineQueue=false, comando antes do 'ready' rejeita.
   * Espera curta pela conexão para o enqueue da subida não falhar à
   * toa; sem Redis, devolve false e o chamador degrada.
   */
  private async ensureReady(client: Redis, timeoutMs = 1500): Promise<boolean> {
    if (client.status === 'ready') return true;
    if (client.status === 'end' || this.destroyed) return false;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        client.removeListener('ready', onReady);
        resolve(client.status === 'ready');
      }, timeoutMs);
      timer.unref?.();
      const onReady = () => {
        clearTimeout(timer);
        resolve(true);
      };
      client.once('ready', onReady);
    });
  }

  // ------------------------------------------------------- registro

  registerHandler(name: string, handler: JobHandler): void {
    if (!name?.trim()) throw new Error('Nome de job vazio.');
    if (typeof handler !== 'function') {
      throw new Error(`Handler do job "${name}" não é função.`);
    }
    if (this.handlers.has(name)) {
      this.logger.warn(`Handler do job "${name}" registrado de novo; substituindo.`);
    }
    this.handlers.set(name, handler);
  }

  hasHandler(name: string): boolean {
    return this.handlers.has(name);
  }

  /**
   * Agenda o job a cada intervalMs via bucket dedupado entre
   * instâncias. intervalMs <= 0/não-finito = desligado (devolve
   * false), preservando a semântica dos envs antigos.
   */
  scheduleRepeatable(
    name: string,
    intervalMs: number,
    options: RepeatableOptions = {},
  ): boolean {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;
    const interval = Math.floor(intervalMs);
    const currentBucket = Math.floor(Date.now() / interval);
    this.repeatables.set(name, {
      name,
      intervalMs: interval,
      payload: options.payload,
      firstEligibleBucket: options.runImmediately
        ? currentBucket
        : currentBucket + 1,
      lastAttemptedBucket: null,
    });
    if (this.workerDesired) {
      this.ensureTicker();
      // Tick imediato: runImmediately não espera o primeiro tick e,
      // se o Redis ainda estiver conectando, o ticker tenta de novo
      // dentro do mesmo bucket.
      void this.tickRepeatables().catch(() => undefined);
    }
    return true;
  }

  // -------------------------------------------------------- enqueue

  /**
   * Enfileira um job. Devolve o id, ou null se deduplicado pela
   * dedupeKey ou se o Redis estiver indisponível (logado; nunca
   * lança por falha de Redis). Payload não serializável é erro de
   * programação e lança.
   */
  async enqueue(
    name: string,
    payload?: unknown,
    options: EnqueueOptions = {},
  ): Promise<string | null> {
    const result = await this.enqueueInternal(name, payload, options);
    return result.id;
  }

  private async enqueueInternal(
    name: string,
    payload: unknown,
    options: EnqueueOptions,
  ): Promise<EnqueueResult> {
    if (!name?.trim()) throw new Error('Nome de job vazio.');
    const payloadJson = JSON.stringify(payload === undefined ? {} : payload);
    if (payloadJson === undefined) {
      throw new Error(`Payload do job "${name}" não é serializável em JSON.`);
    }
    const delayMs = Math.max(0, Math.floor(options.delayMs ?? 0));
    const dedupeKey = options.dedupeKey?.trim() ?? '';
    // TTL cobre o atraso + a janela de dedupe, senão a chave expira
    // com o job ainda esperando e um duplicado entra atrás dele.
    const dedupeTtlMs =
      Math.max(1000, Math.floor(options.dedupeTtlMs ?? this.dedupeTtlMs)) + delayMs;
    const envelope: Envelope = {
      id: randomUUID(),
      name,
      payload: payloadJson,
      attempts: 0,
      dedupeKey,
      enqueuedAt: new Date().toISOString(),
      maxAttempts: Math.max(
        1,
        Math.floor(options.maxAttempts ?? this.defaultMaxAttempts),
      ),
    };
    try {
      if (!(await this.ensureReady(this.client))) {
        throw new Error('Redis indisponível');
      }
      const reply = (await this.client.eval(
        ENQUEUE_SCRIPT,
        3,
        dedupeKey ? `${this.prefix}:dedupe:${name}:${dedupeKey}` : '',
        this.streamKey,
        this.delayedKey,
        envelope.id,
        envelope.name,
        envelope.payload,
        String(envelope.attempts),
        envelope.dedupeKey,
        envelope.enqueuedAt,
        String(delayMs),
        String(Date.now() + delayMs),
        String(dedupeTtlMs),
        JSON.stringify(envelope),
        String(this.streamMaxLen),
        String(envelope.maxAttempts),
      )) as [number, string];
      if (reply[0] === 0) return { id: null, deduped: true };
      return { id: envelope.id, deduped: false };
    } catch (err) {
      this.logger.warn(
        `Não foi possível enfileirar o job "${name}": ${(err as Error).message}. ` +
          'O job continua executável manualmente/sob demanda.',
      );
      return { id: null, deduped: false, error: err as Error };
    }
  }

  // ----------------------------------------------------- repeatables

  /**
   * Um tick do agendador de repeatables: tenta enfileirar o bucket
   * atual de cada repeatable elegível. Público para testes
   * determinísticos (aceita `now` injetado). Devolve quantos jobs
   * foram de fato enfileirados por esta instância.
   */
  async tickRepeatables(now: number = Date.now()): Promise<number> {
    if (this.tickInFlight || this.destroyed) return 0;
    this.tickInFlight = true;
    let enqueued = 0;
    try {
      for (const entry of this.repeatables.values()) {
        const bucket = Math.floor(now / entry.intervalMs);
        if (bucket < entry.firstEligibleBucket) continue;
        if (bucket === entry.lastAttemptedBucket) continue;
        const result = await this.enqueueInternal(entry.name, entry.payload, {
          dedupeKey: `repeat:${entry.name}:${bucket}`,
          // Cobre o bucket inteiro mesmo com skew de relógio entre
          // instâncias; o próximo bucket tem chave própria.
          dedupeTtlMs: Math.max(entry.intervalMs * 2, 60000),
        });
        if (result.error) {
          // Redis fora: não marca o bucket, o próximo tick tenta de
          // novo enquanto o bucket estiver vigente.
          continue;
        }
        entry.lastAttemptedBucket = bucket;
        if (result.id) enqueued += 1;
      }
      return enqueued;
    } finally {
      this.tickInFlight = false;
    }
  }

  private ensureTicker(): void {
    if (this.destroyed || this.repeatables.size === 0) return;
    const minInterval = Math.min(
      ...[...this.repeatables.values()].map((entry) => entry.intervalMs),
    );
    // Tick frequente o bastante para o bucket não atrasar, sem
    // martelar o Redis: entre 250ms e 5s.
    const tickMs = Math.min(5000, Math.max(250, Math.floor(minInterval / 2)));
    if (this.ticker && this.tickerIntervalMs === tickMs) return;
    if (this.ticker) clearInterval(this.ticker);
    this.tickerIntervalMs = tickMs;
    this.ticker = setInterval(() => {
      void this.tickRepeatables().catch(() => undefined);
    }, tickMs);
    this.ticker.unref?.();
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
    this.tickerIntervalMs = 0;
  }

  // --------------------------------------------------------- worker

  onApplicationBootstrap(): void {
    // Worker só sobe depois de todos os onModuleInit registrarem os
    // handlers; jobs enfileirados na subida esperam na stream.
    if (this.workerDesired) {
      this.startWorker();
    } else {
      this.logger.log(
        'Worker de jobs desligado (JOBS_WORKER=off); enqueue/dedupe/processOnce continuam ativos.',
      );
    }
  }

  /** Liga worker + ticker (também usado por testes). Idempotente. */
  startWorker(): void {
    if (this.destroyed) return;
    this.workerDesired = true;
    this.ensureTicker();
    if (this.loopPromise) return;
    if (!this.blockingClient) {
      this.blockingClient = this.newClient(true);
      this.blockingClient.connect().catch(() => undefined);
    }
    this.loopPromise = this.runLoop().finally(() => {
      this.loopPromise = null;
    });
  }

  /**
   * Desliga worker + ticker e espera o loop sair (handler em
   * andamento pode segurar até o timeout; o job dele fica pending e
   * é reivindicado depois, sem perda).
   */
  async stopWorker(timeoutMs = 5000): Promise<void> {
    this.workerDesired = false;
    this.stopTicker();
    // Disconnect interrompe o XREADGROUP bloqueante na hora.
    this.blockingClient?.disconnect();
    this.blockingClient = null;
    if (this.loopPromise) {
      await Promise.race([this.loopPromise, sleep(timeoutMs)]);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    await this.stopWorker();
    await Promise.race([
      this.client.quit().catch(() => undefined),
      sleep(2000),
    ]);
    this.client.disconnect();
  }

  private async runLoop(): Promise<void> {
    this.logger.log(
      `Worker de jobs ativo (stream=${this.streamKey}, grupo=${this.group}, consumer=${this.consumer}, concorrência=${this.concurrency}).`,
    );
    while (this.workerDesired && !this.destroyed) {
      try {
        if (!(await this.ensureReady(this.client))) {
          throw new Error('Redis indisponível');
        }
        await this.ensureGroup();
        await this.promoteDelayed();
        const reclaimed = await this.reclaimPending(this.reclaimIdleMs);
        if (reclaimed.length > 0) {
          await this.processBatch(reclaimed);
          continue;
        }
        const blocking = this.blockingClient;
        if (!blocking) break;
        if (!(await this.ensureReady(blocking))) {
          throw new Error('Redis indisponível');
        }
        const reply = (await blocking.call(
          'XREADGROUP',
          'GROUP',
          this.group,
          this.consumer,
          'COUNT',
          String(this.concurrency),
          'BLOCK',
          String(this.blockMs),
          'STREAMS',
          this.streamKey,
          '>',
        )) as unknown;
        const entries = parseReadGroupReply(reply);
        if (entries.length > 0) {
          await this.processBatch(entries);
        }
      } catch (err) {
        if (!this.workerDesired || this.destroyed) break;
        if ((err as Error).message.includes('NOGROUP')) {
          this.groupReady = false;
        }
        const now = Date.now();
        if (now - this.lastWorkerWarnAt > 30000) {
          this.lastWorkerWarnAt = now;
          this.logger.warn(
            `Worker de jobs aguardando Redis: ${(err as Error).message}`,
          );
        }
        await sleep(1000);
      }
    }
  }

  private async ensureGroup(): Promise<void> {
    if (this.groupReady) return;
    try {
      // Start em '0': jobs enfileirados antes da primeira criação do
      // grupo (ex.: repeatable da subida) não são pulados.
      await this.client.call(
        'XGROUP',
        'CREATE',
        this.streamKey,
        this.group,
        '0',
        'MKSTREAM',
      );
    } catch (err) {
      if (!(err as Error).message.includes('BUSYGROUP')) throw err;
    }
    this.groupReady = true;
  }

  private async promoteDelayed(limit = 100): Promise<number> {
    const promoted = (await this.client.eval(
      PROMOTE_SCRIPT,
      2,
      this.delayedKey,
      this.streamKey,
      String(Date.now()),
      String(limit),
      String(this.streamMaxLen),
    )) as number;
    return Number(promoted) || 0;
  }

  private async reclaimPending(
    idleMs: number,
  ): Promise<Array<[string, string[]]>> {
    const reply = (await this.client.call(
      'XAUTOCLAIM',
      this.streamKey,
      this.group,
      this.consumer,
      String(Math.max(0, Math.floor(idleMs))),
      '0-0',
      'COUNT',
      String(this.concurrency),
    )) as [string, Array<[string, string[]] | null>, string[]];
    return (reply?.[1] ?? []).filter(
      (entry): entry is [string, string[]] => entry !== null,
    );
  }

  private async processBatch(
    entries: Array<[string, string[]]>,
  ): Promise<void> {
    await Promise.all(
      entries.map(([streamId, fields]) => this.processEntry(streamId, fields)),
    );
  }

  /**
   * Executa um job e resolve seu destino: XACK no sucesso, retry
   * atrasado com backoff no erro, DLQ ao esgotar as tentativas.
   * Nunca lança: falha ao ackar/reagendar deixa o job pending para
   * reclaim (at-least-once; handler idempotente absorve).
   */
  private async processEntry(
    streamId: string,
    fields: string[],
  ): Promise<void> {
    const record = fieldsToRecord(fields);
    const envelope: Envelope = {
      id: record.id ?? streamId,
      name: record.name ?? '',
      payload: record.payload ?? 'null',
      attempts: Number(record.attempts) || 0,
      dedupeKey: record.dedupeKey ?? '',
      enqueuedAt: record.enqueuedAt ?? '',
      maxAttempts: Math.max(1, Number(record.maxAttempts) || this.defaultMaxAttempts),
    };
    try {
      const handler = this.handlers.get(envelope.name);
      if (!handler) {
        throw new Error(`Handler não registrado para o job "${envelope.name}".`);
      }
      let payload: unknown;
      try {
        payload = JSON.parse(envelope.payload);
      } catch {
        // Payload corrompido nunca vai funcionar: direto para a DLQ.
        await this.deadLetter(streamId, envelope, envelope.attempts + 1,
          new Error('Payload do job não é JSON válido.'));
        return;
      }
      await handler(payload, {
        jobId: envelope.id,
        name: envelope.name,
        attempts: envelope.attempts,
        dedupeKey: envelope.dedupeKey || null,
        enqueuedAt: envelope.enqueuedAt,
      });
      await this.client.call('XACK', this.streamKey, this.group, streamId);
    } catch (err) {
      const attemptsMade = envelope.attempts + 1;
      try {
        if (attemptsMade >= envelope.maxAttempts) {
          await this.deadLetter(streamId, envelope, attemptsMade, err as Error);
          this.logger.error(
            `Job "${envelope.name}" (${envelope.id}) foi para a DLQ após ${attemptsMade} tentativa(s): ${(err as Error).message}`,
          );
        } else {
          const backoff = Math.min(
            this.retryBaseMs * 2 ** (attemptsMade - 1),
            this.retryMaxMs,
          );
          const delayMs = backoff + Math.floor(Math.random() * backoff * 0.1);
          const retryEnvelope: Envelope = { ...envelope, attempts: attemptsMade };
          const multi = this.client.multi();
          multi.zadd(
            this.delayedKey,
            String(Date.now() + delayMs),
            JSON.stringify(retryEnvelope),
          );
          multi.xack(this.streamKey, this.group, streamId);
          await multi.exec();
          this.logger.warn(
            `Job "${envelope.name}" (${envelope.id}) falhou (tentativa ${attemptsMade}/${envelope.maxAttempts}); retry em ${Math.round(delayMs / 1000)}s: ${(err as Error).message}`,
          );
        }
      } catch (settleErr) {
        this.logger.warn(
          `Job "${envelope.name}" (${envelope.id}) ficou pending para reclaim: ${(settleErr as Error).message}`,
        );
      }
    }
  }

  private async deadLetter(
    streamId: string,
    envelope: Envelope,
    attemptsMade: number,
    error: Error,
  ): Promise<void> {
    const multi = this.client.multi();
    if (this.streamMaxLen > 0) {
      multi.xadd(
        this.dlqKey,
        'MAXLEN',
        '~',
        String(this.streamMaxLen),
        '*',
        'id', envelope.id,
        'name', envelope.name,
        'payload', envelope.payload,
        'attempts', String(attemptsMade),
        'dedupeKey', envelope.dedupeKey,
        'enqueuedAt', envelope.enqueuedAt,
        'failedAt', new Date().toISOString(),
        'error', error.message.slice(0, 1000),
        'streamId', streamId,
      );
    } else {
      multi.xadd(
        this.dlqKey,
        '*',
        'id', envelope.id,
        'name', envelope.name,
        'payload', envelope.payload,
        'attempts', String(attemptsMade),
        'dedupeKey', envelope.dedupeKey,
        'enqueuedAt', envelope.enqueuedAt,
        'failedAt', new Date().toISOString(),
        'error', error.message.slice(0, 1000),
        'streamId', streamId,
      );
    }
    multi.xack(this.streamKey, this.group, streamId);
    await multi.exec();
  }

  // ------------------------------------------------- testes / admin

  /**
   * Processa um lote agora, sem o worker em background: promove
   * atrasados vencidos, reivindica pending ocioso há reclaimIdleMs
   * (padrão JOBS_RECLAIM_IDLE_MS; testes usam 0 para simular crash)
   * ou lê jobs novos do grupo. Devolve quantos jobs executaram
   * (sucesso, retry ou DLQ). Sem Redis, devolve 0.
   * Usar com o worker desligado (JOBS_WORKER=off) para não competir
   * com o loop pelo mesmo consumer.
   */
  async processOnce(
    options: { reclaimIdleMs?: number; count?: number } = {},
  ): Promise<number> {
    const count = Math.max(1, Math.floor(options.count ?? this.concurrency));
    try {
      if (!(await this.ensureReady(this.client))) return 0;
      await this.ensureGroup();
      await this.promoteDelayed();
      const reclaimed = await this.reclaimPending(
        options.reclaimIdleMs ?? this.reclaimIdleMs,
      );
      if (reclaimed.length > 0) {
        await this.processBatch(reclaimed.slice(0, count));
        return Math.min(reclaimed.length, count);
      }
      const reply = (await this.client.call(
        'XREADGROUP',
        'GROUP',
        this.group,
        this.consumer,
        'COUNT',
        String(count),
        'STREAMS',
        this.streamKey,
        '>',
      )) as unknown;
      const entries = parseReadGroupReply(reply);
      if (entries.length > 0) await this.processBatch(entries);
      return entries.length;
    } catch (err) {
      if ((err as Error).message.includes('NOGROUP')) {
        this.groupReady = false;
      }
      this.logger.warn(`processOnce falhou: ${(err as Error).message}`);
      return 0;
    }
  }

  /**
   * processOnce em loop até a fila esvaziar (jobs com retry/atraso
   * futuro não são esperados). Devolve o total executado.
   */
  async drain(maxRounds = 100): Promise<number> {
    let total = 0;
    for (let round = 0; round < maxRounds; round += 1) {
      const processed = await this.processOnce();
      if (processed === 0) break;
      total += processed;
    }
    return total;
  }

  /** Contadores da fila; available=false quando o Redis não responde. */
  async stats(): Promise<JobsStats> {
    const base: JobsStats = {
      available: false,
      stream: null,
      pending: null,
      delayed: null,
      deadLetter: null,
      handlers: [...this.handlers.keys()],
      repeatables: [...this.repeatables.keys()],
    };
    try {
      if (!(await this.ensureReady(this.client))) return base;
      const [stream, deadLetter, delayed] = await Promise.all([
        this.client.xlen(this.streamKey),
        this.client.xlen(this.dlqKey),
        this.client.zcard(this.delayedKey),
      ]);
      let pending: number | null = null;
      try {
        const reply = (await this.client.call(
          'XPENDING',
          this.streamKey,
          this.group,
        )) as [number, ...unknown[]];
        pending = Number(reply?.[0]) || 0;
      } catch {
        pending = null;
      }
      return { ...base, available: true, stream, pending, delayed, deadLetter };
    } catch {
      return base;
    }
  }

  /**
   * Últimos jobs da DLQ (mais recentes primeiro). Lança se o Redis
   * não responder: é consulta explícita de diagnóstico.
   */
  async deadLetters(limit = 20): Promise<Array<Record<string, string>>> {
    const reply = (await this.client.call(
      'XREVRANGE',
      this.dlqKey,
      '+',
      '-',
      'COUNT',
      String(Math.max(1, Math.floor(limit))),
    )) as Array<[string, string[]]>;
    return (reply ?? []).map(([dlqId, fields]) => ({
      dlqId,
      ...fieldsToRecord(fields),
    }));
  }
}
