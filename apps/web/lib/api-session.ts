/**
 * Sessão web por cookie httpOnly (tz_access/tz_refresh) + CSRF
 * double-submit (tz_csrf). O JWT nunca fica legível pelo JS: o
 * localStorage guarda só a flag não sensível `tz_session=1`, que as
 * telas usam como "está logado" (useStoredToken devolve o sentinela
 * "cookie"; o header Authorization montado pelas telas é removido
 * aqui e a autenticação vai pelo cookie).
 *
 * installApiSession() envolve window.fetch uma única vez: requisições
 * para a API ganham credentials:'include', x-tz-session: cookie e,
 * em mutações, x-csrf-token lido do cookie tz_csrf. Em 401 (fora dos
 * endpoints de credencial), tenta POST /auth/refresh uma vez e repete
 * a requisição original uma vez.
 */

export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1"
).replace(/\/$/, "");

const SESSION_FLAG = "tz_session";
const LEGACY_TOKEN_KEY = "tz_access_token";
const CSRF_COOKIE = "tz_csrf";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Endpoints de credencial não disparam refresh+retry (evita loop e
// mascarar erro de login). /auth/me e /auth/logout podem: access
// expirado renova e a chamada original é repetida.
const NO_REFRESH_PATHS = [
  "/auth/login",
  "/auth/login/2fa",
  "/auth/register",
  "/auth/refresh",
  "/auth/2fa-setup/start",
  "/auth/2fa-setup/enable",
];

export function hasSessionFlag(): boolean {
  try {
    return localStorage.getItem(SESSION_FLAG) === "1";
  } catch {
    return false;
  }
}

/** Sentinela p/ telas que esperavam o token: truthy = logado. */
export function getSessionSnapshot(): string {
  return hasSessionFlag() ? "cookie" : "";
}

export function markSessionActive() {
  try {
    localStorage.setItem(SESSION_FLAG, "1");
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // localStorage indisponível: a sessão por cookie segue valendo.
  }
  window.dispatchEvent(new Event("storage"));
}

export function clearSessionFlag() {
  try {
    localStorage.removeItem(SESSION_FLAG);
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // idem
  }
  window.dispatchEvent(new Event("storage"));
}

function readCsrfCookie(): string {
  const prefix = `${CSRF_COOKIE}=`;
  for (const part of document.cookie.split(";")) {
    const cookie = part.trim();
    if (cookie.startsWith(prefix)) {
      return decodeURIComponent(cookie.slice(prefix.length));
    }
  }
  return "";
}

/** Caminho relativo à base da API, ou null se não for chamada à API. */
function apiPath(url: URL): string | null {
  let base: URL;
  try {
    base = new URL(API_BASE, window.location.href);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  const basePath = base.pathname.replace(/\/$/, "");
  if (url.pathname === basePath) return "/";
  if (url.pathname.startsWith(`${basePath}/`)) {
    return url.pathname.slice(basePath.length);
  }
  return null;
}

let refreshInFlight: Promise<boolean> | null = null;

function refreshSession(originalFetch: typeof fetch): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const headers = new Headers({
          "Content-Type": "application/json",
          "x-tz-session": "cookie",
        });
        const csrf = readCsrfCookie();
        if (csrf) headers.set("x-csrf-token", csrf);
        const response = await originalFetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          credentials: "include",
          headers,
          body: "{}",
        });
        if (!response.ok) return false;
        // Sem refresh cookie a API responde 200 sem user: não é sessão.
        const data = await response.json().catch(() => null);
        if (!data?.user) return false;
        markSessionActive();
        return true;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

/** Monta a requisição da API já com cookie/CSRF e sem Authorization. */
function buildApiRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  headers.delete("Authorization");
  headers.set("x-tz-session", "cookie");
  if (MUTATING_METHODS.has(request.method.toUpperCase())) {
    const csrf = readCsrfCookie();
    if (csrf) headers.set("x-csrf-token", csrf);
    else headers.delete("x-csrf-token");
  }
  return new Request(request, { headers, credentials: "include" });
}

const INSTALLED = Symbol.for("tz.apiSessionInstalled");

export function installApiSession() {
  if (typeof window === "undefined") return;
  const holder = window as unknown as Record<symbol, boolean>;
  if (holder[INSTALLED]) return;
  holder[INSTALLED] = true;

  // Migração: token antigo em localStorage não vale mais (sessão é
  // por cookie); quem estava logado entra de novo uma vez.
  try {
    localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // sem localStorage, nada a limpar
  }

  const originalFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL;
    try {
      const raw =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      url = new URL(raw, window.location.href);
    } catch {
      return originalFetch(input, init);
    }

    const path = apiPath(url);
    if (path === null) return originalFetch(input, init);

    // Normaliza p/ Request p/ poder clonar o corpo p/ um eventual retry.
    const baseRequest = new Request(input, init);
    const retryClone = baseRequest.clone();
    const response = await originalFetch(buildApiRequest(baseRequest));

    if (response.status !== 401 || NO_REFRESH_PATHS.includes(path)) {
      return response;
    }
    // Visitante sem flag nem CSRF não tem sessão p/ renovar.
    if (!hasSessionFlag() && !readCsrfCookie()) return response;

    const refreshed = await refreshSession(originalFetch);
    if (!refreshed) {
      clearSessionFlag();
      return response;
    }
    // Retry único, relendo o tz_csrf (rotacionado no refresh).
    return originalFetch(buildApiRequest(retryClone));
  };
}

/**
 * Logout completo: revoga o refresh no servidor e limpa os cookies
 * (via wrapper: credentials + CSRF; access expirado renova e repete).
 * A flag local é limpa mesmo se a rede falhar.
 */
export async function logoutSession(): Promise<void> {
  try {
    await fetch(`${API_BASE}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    // Rede fora: limpa o estado local mesmo assim.
  } finally {
    clearSessionFlag();
  }
}
