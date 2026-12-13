"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { consentChoice, saveConsent, trackEvent } from "../../lib/analytics";

/**
 * Banner de consentimento (LGPD) + registro de páginas visitadas.
 * Sem aceite, nenhum evento de analytics é enviado. Botões grandes,
 * texto curto, funciona bem no celular e não cobre o conteúdo todo.
 */
export default function CookieConsent() {
  const pathname = usePathname();
  const visible = useSyncExternalStore(
    (onChange) => {
      window.addEventListener("tz-consent-change", onChange);
      return () => window.removeEventListener("tz-consent-change", onChange);
    },
    () => consentChoice() === null,
    () => false,
  );

  useEffect(() => {
    if (!pathname) return;
    trackEvent("PAGE_VIEW");
    const productMatch = pathname.match(/^\/product\/([^/]+)/);
    if (productMatch) trackEvent("PRODUCT_VIEW", { productSlug: productMatch[1] });
    if (pathname.startsWith("/checkout")) trackEvent("CHECKOUT_START");
  }, [pathname]);

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label="Consentimento de cookies"
      style={{
        position: "fixed",
        left: 12,
        right: 12,
        bottom: 12,
        zIndex: 60,
        maxWidth: 560,
        margin: "0 auto",
        padding: 16,
        borderRadius: 16,
        background: "var(--tz-surface, #121c26)",
        color: "var(--tz-text, #f2f6fa)",
        border: "1px solid var(--tz-border, rgba(255,255,255,0.16))",
        boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
      }}
    >
      <p style={{ margin: "0 0 6px", fontWeight: 700 }}>Cookies e visitas</p>
      <p style={{ margin: "0 0 14px", fontSize: 14, lineHeight: 1.5 }}>
        Usamos cookies necessários para o login e, só com o seu aceite,
        contamos visitas (páginas, origem e aparelho) para melhorar a
        loja. Sem senha, sem venda de dados.{" "}
        <a href="/cookies" style={{ color: "inherit", textDecoration: "underline" }}>
          Ver política de cookies
        </a>
        .
      </p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => saveConsent("accepted")}
          style={{
            flex: "1 1 140px",
            minHeight: 48,
            borderRadius: 12,
            border: "none",
            fontWeight: 700,
            fontSize: 16,
            cursor: "pointer",
            background: "var(--tz-accent, #2fbf71)",
            color: "#07130c",
          }}
        >
          Aceitar
        </button>
        <button
          type="button"
          onClick={() => saveConsent("rejected")}
          style={{
            flex: "1 1 140px",
            minHeight: 48,
            borderRadius: 12,
            fontWeight: 700,
            fontSize: 16,
            cursor: "pointer",
            background: "transparent",
            color: "inherit",
            border: "1px solid var(--tz-border, rgba(255,255,255,0.3))",
          }}
        >
          Recusar
        </button>
      </div>
    </div>
  );
}
