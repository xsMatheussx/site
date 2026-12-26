import { randomUUID } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';

/**
 * Observabilidade sem dependência nova:
 * - log estruturado JSON (uma linha por evento) com redação de
 *   segredos/PII antes de imprimir;
 * - request-id gerado/propagado (x-request-id validado);
 * - hook opcional de error tracking via SENTRY_DSN: sem DSN é no-op
 *   total (nenhuma rede); com DSN, envia evento mínimo e sanitizado
 *   direto na API store do Sentry usando o fetch nativo — sem SDK,
 *   sem pacote pago, e falha de envio nunca derruba a requisição.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function configuredLevel(env: NodeJS.ProcessEnv = process.env): LogLevel {
  const raw = (env.LOG_LEVEL ?? '').trim().toLowerCase();
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw;
  }
  return env.NODE_ENV === 'production' ? 'info' : 'debug';
}

const SENSITIVE_KEY =
  /(secret|token|password|passwd|authorization|cookie|dsn|api[-_]?key|access[-_]?key|private|credential|cpf|cnpj|document)/i;

/** Remove query string e tokens embutidos em path de URL. */
function sanitizeString(value: string): string {
  let out = value;
  // URL/path com query: a query pode carregar token/e-mail.
  out = out.replace(/(\/[^\s?]*)\?[^\s]*/g, '$1');
  out = out.replace(/\/access\/[^/\s]+/g, '/access/[token]');
  // E-mails e bearer tokens soltos em mensagens de erro.
  out = out.replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]');
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [token]');
  return out.length > 500 ? `${out.slice(0, 500)}…` : out;
}

/**
 * Cópia segura para log: chaves sensíveis viram [redacted], strings
 * são sanitizadas/truncadas, profundidade e tamanho limitados.
 */
export function redactForLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeString(value.message) };
  }
  if (depth >= 3) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactForLog(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redactForLog(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Uma linha JSON por evento: {ts, level, event, ...fields sanitizados}. */
export function logJson(
  level: LogLevel,
  event: string,
  fields: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[configuredLevel(env)]) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...(redactForLog(fields) as Record<string, unknown>),
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/** Logger do Nest em JSON (substitui o formato texto padrão). */
export class JsonLogger implements LoggerService {
  log(message: unknown, context?: string): void {
    logJson('info', 'nest', { context, message: String(message) });
  }
  error(message: unknown, stack?: string, context?: string): void {
    logJson('error', 'nest', {
      context,
      message: String(message),
      ...(stack ? { stack: sanitizeString(stack) } : {}),
    });
  }
  warn(message: unknown, context?: string): void {
    logJson('warn', 'nest', { context, message: String(message) });
  }
  debug(message: unknown, context?: string): void {
    logJson('debug', 'nest', { context, message: String(message) });
  }
  verbose(message: unknown, context?: string): void {
    logJson('debug', 'nest', { context, message: String(message) });
  }
}

/**
 * Aceita x-request-id do cliente só em formato seguro (sem espaço,
 * sem quebra de linha, tamanho limitado) — senão gera um novo.
 * Evita log injection e ids gigantes vindos de fora.
 */
export function resolveRequestId(header: unknown): string {
  if (typeof header === 'string' && /^[A-Za-z0-9._-]{8,128}$/.test(header)) {
    return header;
  }
  return randomUUID();
}

/** Versão reportada em health/status: APP_VERSION do deploy ou unknown. */
export function appVersion(env: NodeJS.ProcessEnv = process.env): string {
  return env.APP_VERSION?.trim() || env.npm_package_version?.trim() || 'unknown';
}

// ---- error tracking opcional (Sentry via DSN, sem SDK) -------------

export interface SentryTarget {
  endpoint: string;
  publicKey: string;
}

/** DSN https://<publicKey>@<host>/<projectId> -> endpoint store. */
export function sentryTarget(dsn: string | undefined): SentryTarget | null {
  if (!dsn?.trim()) return null;
  try {
    const url = new URL(dsn.trim());
    const projectId = url.pathname.replace(/\//g, '');
    if (url.protocol !== 'https:' || !url.username || !/^\d+$/.test(projectId)) {
      return null;
    }
    return {
      endpoint: `https://${url.host}/api/${projectId}/store/`,
      publicKey: decodeURIComponent(url.username),
    };
  } catch {
    return null;
  }
}

export function buildSentryEvent(
  error: unknown,
  context: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
) {
  const err = error instanceof Error ? error : new Error(String(error));
  return {
    event_id: randomUUID().replace(/-/g, ''),
    timestamp: new Date().toISOString(),
    platform: 'node',
    level: 'error',
    environment: env.SENTRY_ENVIRONMENT?.trim() || env.NODE_ENV || 'development',
    release: appVersion(env),
    exception: {
      values: [{ type: err.name, value: sanitizeString(err.message) }],
    },
    // Contexto já sanitizado (requestId/rota/status) — sem PII/segredo.
    extra: redactForLog(context) as Record<string, unknown>,
  };
}

type FetchLike = (
  url: string,
  init: Record<string, unknown>,
) => Promise<{ ok: boolean }>;

/**
 * Envia o erro ao Sentry se SENTRY_DSN estiver definido; senão no-op.
 * Fire-and-forget com timeout curto: nunca lança, nunca bloqueia a
 * requisição, nunca loga o DSN/chave.
 */
export function captureError(
  error: unknown,
  context: Record<string, unknown> = {},
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: FetchLike | undefined = typeof fetch === 'function'
    ? (fetch as unknown as FetchLike)
    : undefined,
): boolean {
  const target = sentryTarget(env.SENTRY_DSN);
  if (!target || !fetchImpl) return false;
  const event = buildSentryEvent(error, context, env);
  void fetchImpl(target.endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-sentry-auth':
        `Sentry sentry_version=7, sentry_client=tz-api/1.0, ` +
        `sentry_key=${target.publicKey}`,
    },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);
  return true;
}
