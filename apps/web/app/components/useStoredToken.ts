"use client";

import { useSyncExternalStore } from "react";

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getTokenSnapshot() {
  return localStorage.getItem("tz_access_token") || "";
}

function getServerToken() {
  return "";
}

/**
 * Token de acesso guardado no navegador, lido como fonte externa
 * (sem setState em efeito). Quem grava/remove o token na mesma aba
 * deve disparar `window.dispatchEvent(new Event("storage"))`.
 */
export function useStoredToken() {
  return useSyncExternalStore(subscribeToken, getTokenSnapshot, getServerToken);
}
