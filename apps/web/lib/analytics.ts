/**
 * Analytics próprio da TZ Store (LGPD).
 *
 * Só envia evento depois que a pessoa aceita no banner de cookies.
 * Sem senha, sem e-mail, sem documento: página visitada, origem
 * (UTM/domínio de onde veio), tipo de aparelho e um id aleatório
 * guardado no navegador (apagável limpando os dados do site).
 */

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";
export const CONSENT_KEY = "tz_cookie_consent";
export const CONSENT_VERSION = "cookies-2026-12-13";
const VISITOR_KEY = "tz_visitor_id";

export type ConsentChoice = "accepted" | "rejected" | null;

export function consentChoice(): ConsentChoice {
  try {
    const raw = window.localStorage.getItem(CONSENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed?.version !== CONSENT_VERSION) return null;
    return parsed.choice === "accepted" ? "accepted" : "rejected";
  } catch {
    return null;
  }
}

export function saveConsent(choice: "accepted" | "rejected") {
  try {
    window.localStorage.setItem(
      CONSENT_KEY,
      JSON.stringify({ choice, version: CONSENT_VERSION, at: new Date().toISOString() }),
    );
    if (choice === "rejected") window.localStorage.removeItem(VISITOR_KEY);
  } catch {
    /* armazenamento indisponível: segue sem analytics */
  }
  window.dispatchEvent(new Event("tz-consent-change"));
}

function visitorId(): string {
  let id = window.localStorage.getItem(VISITOR_KEY);
  if (!id) {
    id = window.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.localStorage.setItem(VISITOR_KEY, id);
  }
  return id;
}

function device(): string {
  const width = window.innerWidth;
  if (width <= 640) return "mobile";
  if (width <= 1024) return "tablet";
  return "desktop";
}

export type AnalyticsEventType = "PAGE_VIEW" | "PRODUCT_VIEW" | "CHECKOUT_START" | "PURCHASE";

export function trackEvent(type: AnalyticsEventType, extra: { productSlug?: string } = {}) {
  try {
    if (consentChoice() !== "accepted") return;
    const params = new URLSearchParams(window.location.search);
    const referrerHost = document.referrer
      ? (() => {
          try {
            return new URL(document.referrer).hostname;
          } catch {
            return undefined;
          }
        })()
      : undefined;
    const body = {
      consent: true,
      consentVersion: CONSENT_VERSION,
      type,
      path: window.location.pathname,
      visitorId: visitorId(),
      device: device(),
      productSlug: extra.productSlug,
      referrerHost,
      utmSource: params.get("utm_source") ?? undefined,
      utmMedium: params.get("utm_medium") ?? undefined,
      utmCampaign: params.get("utm_campaign") ?? undefined,
    };
    void fetch(`${API}/analytics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* analytics nunca pode quebrar a navegação */
  }
}
