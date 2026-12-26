/**
 * Contratos estáveis das integrações da organização.
 * Scopes de API key e eventos de webhook são códigos públicos:
 * renomear quebra integração de cliente — só adicionar.
 */

export const API_KEY_SCOPES = ['read:organization', 'read:products', 'read:sales'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const WEBHOOK_EVENTS = [
  'sale.paid',
  'subscription.changed',
  'subscription.invoice_paid',
  'key.delivered',
  'payout.paid',
  'ping',
] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

/** '*' assina todos os eventos (inclusive os futuros). */
export const WEBHOOK_EVENT_WILDCARD = '*';

/** Tentativas por entrega (1 imediata + retries com backoff). */
export const WEBHOOK_MAX_ATTEMPTS = 5;

/** Espera antes do próximo retry, indexada pela tentativa que falhou. */
export const WEBHOOK_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 43_200_000];

export const WEBHOOK_TIMEOUT_MS = 5_000;
