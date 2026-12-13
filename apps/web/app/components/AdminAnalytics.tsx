"use client";

import { useEffect, useState } from "react";
import styles from "./AdminMetrics.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type AnalyticsData = {
  days: number;
  totals: {
    PAGE_VIEW: number;
    PRODUCT_VIEW: number;
    CHECKOUT_START: number;
    PURCHASE: number;
    uniqueVisitors: number;
    checkoutConversionRate: number | null;
  };
  topPages: Array<{ path: string; views: number }>;
  topProducts: Array<{ productSlug: string | null; views: number }>;
  byDevice: Array<{ device: string; events: number }>;
  byUtmSource: Array<{ utmSource: string | null; events: number }>;
};

const DEVICE_LABEL: Record<string, string> = {
  mobile: "Celular",
  tablet: "Tablet",
  desktop: "Computador",
};

/**
 * Visitas do site (analytics próprio, só de quem aceitou cookies).
 * Números agregados; nenhum dado individual de visitante.
 */
export default function AdminAnalytics({ token }: { token: string }) {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API}/admin/analytics?days=30`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(apiErrorMessage(res.status, json, "Não foi possível carregar as visitas."));
        if (!cancelled) setData(json as AnalyticsData);
      } catch (err: any) {
        if (!cancelled) setError(err?.message || "Não foi possível carregar as visitas.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Carregando visitas…</p>;

  const cards = [
    { label: "Visitantes (30 dias)", value: data.totals.uniqueVisitors },
    { label: "Páginas vistas", value: data.totals.PAGE_VIEW },
    { label: "Produtos vistos", value: data.totals.PRODUCT_VIEW },
    { label: "Checkouts iniciados", value: data.totals.CHECKOUT_START },
    { label: "Compras", value: data.totals.PURCHASE },
    {
      label: "Conversão do checkout",
      value:
        data.totals.checkoutConversionRate === null
          ? "—"
          : `${(data.totals.checkoutConversionRate * 100).toFixed(1).replace(".", ",")}%`,
    },
  ];

  return (
    <section aria-label="Visitas do site">
      <h3>Visitas do site</h3>
      <p>Só de quem aceitou os cookies. Números somados, sem identificar ninguém.</p>
      <div className={styles.cards}>
        {cards.map((card) => (
          <div key={card.label} className={styles.card}>
            <span>{card.label}</span>
            <strong>{card.value}</strong>
          </div>
        ))}
      </div>
      {data.topProducts.length > 0 && (
        <>
          <h4>Produtos mais vistos</h4>
          <ul>
            {data.topProducts.map((row) => (
              <li key={row.productSlug ?? ""}>
                {row.productSlug} — {row.views} visita(s)
              </li>
            ))}
          </ul>
        </>
      )}
      {data.byUtmSource.length > 0 && (
        <>
          <h4>De onde vieram (UTM)</h4>
          <ul>
            {data.byUtmSource.map((row) => (
              <li key={row.utmSource ?? ""}>
                {row.utmSource} — {row.events} evento(s)
              </li>
            ))}
          </ul>
        </>
      )}
      {data.byDevice.length > 0 && (
        <>
          <h4>Aparelhos</h4>
          <ul>
            {data.byDevice.map((row) => (
              <li key={row.device}>
                {DEVICE_LABEL[row.device] ?? row.device} — {row.events} evento(s)
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
