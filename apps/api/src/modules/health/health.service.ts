import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { MetricsService } from '../../common/observability/metrics.service';
import { envFeatureFlags } from '../../config/env.validation';
import { appVersion } from '../../config/observability';
import { RedisService } from '../redis/redis.service';
import { JobsService } from '../jobs/jobs.service';

/**
 * Liveness/readiness/métricas básicas e status do sistema (admin).
 *
 * - Liveness não toca dependência nenhuma: responde se o processo
 *   está de pé (orquestrador não deve reiniciar a API porque o banco
 *   caiu — isso é readiness).
 * - Readiness checa DB/Redis/fila com timeout curto por check.
 *   HTTP 503 só quando o DB está fora (sem banco a API não serve);
 *   Redis/fila fora = "degraded" com 200, porque jobs/rate-limit já
 *   degradam graciosamente sem Redis por desenho.
 * - Nenhuma resposta carrega segredo, URL de conexão ou PII: só
 *   status, latência, contadores e flags booleanas.
 */

export type CheckStatus = 'ok' | 'down' | 'timeout' | 'unknown';

export interface DependencyCheck {
  status: CheckStatus;
  latencyMs: number | null;
}

const CHECK_TIMEOUT_MS = 1500;

/** Roda o check com timeout; nunca lança. */
export async function runCheck(
  fn: () => Promise<unknown>,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<DependencyCheck> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const outcome = await Promise.race([
      fn().then(() => 'ok' as const),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
        timer.unref?.();
      }),
    ]);
    return { status: outcome, latencyMs: Date.now() - started };
  } catch {
    return { status: 'down', latencyMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Injectable()
export class HealthService {
  private readonly startedAt = Date.now();

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  private uptimeSeconds(): number {
    return Math.floor((Date.now() - this.startedAt) / 1000);
  }

  private memory() {
    const usage = process.memoryUsage();
    return {
      rssMb: Math.round(usage.rss / 1024 / 1024),
      heapUsedMb: Math.round(usage.heapUsed / 1024 / 1024),
    };
  }

  /** Liveness: processo de pé. Sem I/O. */
  liveness() {
    return {
      status: 'ok',
      service: 'tz-api',
      version: appVersion(),
      uptimeSeconds: this.uptimeSeconds(),
      timestamp: new Date().toISOString(),
    };
  }

  private async queueCheck(): Promise<
    DependencyCheck & {
      depth: number | null;
      pending: number | null;
      delayed: number | null;
      deadLetter: number | null;
    }
  > {
    const empty = { depth: null, pending: null, delayed: null, deadLetter: null };
    if (!this.jobs) return { status: 'unknown', latencyMs: null, ...empty };
    let stats: Awaited<ReturnType<JobsService['stats']>> | null = null;
    const check = await runCheck(async () => {
      stats = await this.jobs!.stats();
      if (!stats.available) throw new Error('queue unavailable');
    });
    if (check.status !== 'ok' || !stats) return { ...check, ...empty };
    const resolved = stats as Awaited<ReturnType<JobsService['stats']>>;
    return {
      ...check,
      depth: resolved.stream,
      pending: resolved.pending,
      delayed: resolved.delayed,
      deadLetter: resolved.deadLetter,
    };
  }

  /** Readiness + métricas básicas (uptime, memória, fila). */
  async readiness() {
    const [db, redis, queue] = await Promise.all([
      runCheck(() => this.prisma.$queryRaw`SELECT 1`),
      runCheck(() => this.redis.ping()),
      this.queueCheck(),
    ]);
    const dbOk = db.status === 'ok';
    const degraded = redis.status !== 'ok' || queue.status === 'down' || queue.status === 'timeout';
    return {
      status: !dbOk ? 'not-ready' : degraded ? 'degraded' : 'ready',
      ready: dbOk,
      service: 'tz-api',
      version: appVersion(),
      uptimeSeconds: this.uptimeSeconds(),
      memory: this.memory(),
      checks: { db, redis, queue },
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Status do sistema para o admin: flags de feature (booleanos),
   * dependências, versão/uptime e métricas de requisição.
   */
  async systemStatus() {
    const readiness = await this.readiness();
    return {
      service: 'tz-api',
      version: appVersion(),
      environment: process.env.NODE_ENV ?? 'development',
      uptimeSeconds: this.uptimeSeconds(),
      processUptimeSeconds: Math.floor(process.uptime()),
      memory: this.memory(),
      nodeVersion: process.version,
      features: envFeatureFlags(),
      checks: readiness.checks,
      status: readiness.status,
      requests: this.metrics?.snapshot() ?? null,
      timestamp: new Date().toISOString(),
    };
  }
}
