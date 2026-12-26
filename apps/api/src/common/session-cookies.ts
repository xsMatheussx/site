import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CookieOptions, Request, Response } from 'express';

/**
 * Cookies da sessão web (double-submit CSRF):
 * - tz_access: JWT de acesso httpOnly (JS não lê), path /api/v1.
 * - tz_refresh: token de renovação httpOnly, path /api/v1/auth.
 * - tz_csrf: token aleatório legível pelo JS da loja; o front o devolve
 *   no header x-csrf-token em mutações autenticadas por cookie.
 *
 * COOKIE_DOMAIN (opcional): necessário quando web e API vivem em
 * subdomínios diferentes (ex.: loja.exemplo.com.br + api.exemplo.com.br)
 * para o JS da loja conseguir ler o tz_csrf; defina ".exemplo.com.br".
 * Sem ele, os cookies são host-only da API (dev localhost funciona,
 * porque cookie ignora a porta).
 */
export const ACCESS_COOKIE = 'tz_access';
export const REFRESH_COOKIE = 'tz_refresh';
export const CSRF_COOKIE = 'tz_csrf';
export const CSRF_HEADER = 'x-csrf-token';
export const SESSION_HEADER = 'x-tz-session';

const REFRESH_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// O CSRF acompanha o refresh (30d), não o access (15m): ele precisa
// continuar presente para o logout/checkout depois que o access expira
// e é renovado. Não é segredo para o JS da loja (double-submit).
const CSRF_MAX_AGE_MS = REFRESH_MAX_AGE_MS;
const DEFAULT_ACCESS_MAX_AGE_MS = 15 * 60 * 1000;

/** Converte JWT_ACCESS_EXPIRES_IN ("15m", "1h", "900", "7d") em ms. */
export function accessCookieMaxAgeMs(raw = process.env.JWT_ACCESS_EXPIRES_IN): number {
  if (!raw) return DEFAULT_ACCESS_MAX_AGE_MS;
  const value = String(raw).trim();
  // Número puro no jsonwebtoken é segundos.
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|y)$/i.exec(value);
  if (!match) return DEFAULT_ACCESS_MAX_AGE_MS;
  const amount = Number(match[1]);
  const unitMs: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
    y: 365 * 24 * 60 * 60 * 1000,
  };
  const ms = amount * unitMs[match[2].toLowerCase()];
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : DEFAULT_ACCESS_MAX_AGE_MS;
}

function baseOptions(): CookieOptions {
  const domain = process.env.COOKIE_DOMAIN?.trim();
  return {
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    ...(domain ? { domain } : {}),
  };
}

export function accessCookieOptions(): CookieOptions {
  return { ...baseOptions(), httpOnly: true, path: '/api/v1', maxAge: accessCookieMaxAgeMs() };
}

export function refreshCookieOptions(): CookieOptions {
  return { ...baseOptions(), httpOnly: true, path: '/api/v1/auth', maxAge: REFRESH_MAX_AGE_MS };
}

export function csrfCookieOptions(): CookieOptions {
  return { ...baseOptions(), httpOnly: false, path: '/', maxAge: CSRF_MAX_AGE_MS };
}

export function newCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Emite access + refresh + CSRF (rotação do CSRF a cada emissão). */
export function setSessionCookies(res: Response, accessToken: string, refreshToken: string) {
  res.cookie(ACCESS_COOKIE, accessToken, accessCookieOptions());
  res.cookie(REFRESH_COOKIE, refreshToken, refreshCookieOptions());
  res.cookie(CSRF_COOKIE, newCsrfToken(), csrfCookieOptions());
}

export function clearSessionCookies(res: Response) {
  const clear = (options: CookieOptions) => ({ ...options, maxAge: undefined });
  res.clearCookie(ACCESS_COOKIE, clear(accessCookieOptions()));
  res.clearCookie(REFRESH_COOKIE, clear(refreshCookieOptions()));
  res.clearCookie(CSRF_COOKIE, clear(csrfCookieOptions()));
}

/** Cliente web pede sessão só por cookie: accessToken fora do corpo. */
export function wantsCookieSession(req: Request): boolean {
  const header = req.headers[SESSION_HEADER];
  const value = Array.isArray(header) ? header[0] : header;
  return String(value ?? '').trim().toLowerCase() === 'cookie';
}

/** Comparação em tempo constante (via hash, p/ tamanhos diferentes). */
export function csrfTokensMatch(headerValue: unknown, cookieValue: unknown): boolean {
  if (typeof headerValue !== 'string' || typeof cookieValue !== 'string') return false;
  if (!headerValue || !cookieValue) return false;
  const a = createHash('sha256').update(headerValue).digest();
  const b = createHash('sha256').update(cookieValue).digest();
  return timingSafeEqual(a, b);
}
