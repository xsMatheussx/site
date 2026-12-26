"use client";

import { useEffect } from "react";
import { installApiSession } from "../../lib/api-session";

/**
 * Instala o wrapper de sessão (cookie + CSRF + refresh em 401).
 * A chamada no corpo do componente roda na renderização do layout,
 * antes dos efeitos das páginas filhas dispararem fetch; o useEffect
 * é só garantia. installApiSession é idempotente.
 */
export default function ApiSessionInstaller() {
  installApiSession();
  useEffect(() => {
    installApiSession();
  }, []);
  return null;
}
