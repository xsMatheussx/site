"use client";

import { useSyncExternalStore } from "react";
import { getSessionSnapshot } from "../../lib/api-session";

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getServerToken() {
  return "";
}

/**
 * Estado de sessão lido como fonte externa (sem setState em efeito).
 * O JWT vive em cookie httpOnly e nunca é lido pelo JS: com a flag
 * tz_session ativa, devolve o sentinela "cookie" (truthy = logado).
 * As telas montam `Authorization: Bearer <sentinela>`, que o wrapper
 * de fetch (lib/api-session) remove — quem autentica é o cookie.
 * Quem grava/remove a flag na mesma aba dispara o evento "storage"
 * (markSessionActive/clearSessionFlag já fazem isso).
 */
export function useStoredToken() {
  return useSyncExternalStore(subscribeToken, getSessionSnapshot, getServerToken);
}
