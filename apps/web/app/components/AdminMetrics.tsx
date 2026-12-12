"use client";

import { useEffect, useState } from "react";
import styles from "./AdminMetrics.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export type AdminMetricsData = {
  timezone: string;
  days: number;
  period: { from: string; to: string };
  dailySales: Array<{ date: string; sales: number; revenue: number }>;
  totals: {
    sales: number;
    revenue: number;
    paidOrders: number;
    averageTicket: number | null;
    newProducts: number;
    newUsers: number;
  };
  affiliate: {
    clicks: number;
    affiliateSales: number;
    conversionRate: number | null;
  };
};

export const METRICS_PERIODS = [7, 30, 90] as const;

function formatMoney(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("pt-BR").format(value);
}

/** "2026-12-12" -> "12/12/2026" sem passar por Date (sem deslocar o dia). */
function formatDate(date: string) {
  const [year, month, day] = date.split("-");
  return `${day}/${month}/${year}`;
}

function formatShortDate(date: string) {
  const [, month, day] = date.split("-");
  return `${day}/${month}`;
}

export type AdminMetricsViewProps = {
  metrics: AdminMetricsData | null;
  days: number;
  loading: boolean;
  error: string;
  onDaysChange: (days: number) => void;
};

/**
 * Parte visual das métricas (testável sem rede): cards do período,
 * gráfico de barras em divs e tabela acessível com a mesma série.
 */
export function AdminMetricsView({ metrics, days, loading, error, onDaysChange }: AdminMetricsViewProps) {
  const maxRevenue = metrics ? Math.max(0, ...metrics.dailySales.map((day) => day.revenue)) : 0;
  const hasSales = Boolean(metrics && metrics.totals.sales > 0);

  return (
    <section className={styles.section} aria-label="Métricas do período">
      <div className={styles.header}>
        <div>
          <div className={styles.kicker}>Métricas</div>
          <h2 className={styles.title}>Últimos {days} dias</h2>
          <p className={styles.periodNote}>
            {metrics
              ? `De ${formatDate(metrics.period.from)} a ${formatDate(metrics.period.to)} (horário de São Paulo).`
              : "Vendas, receita e conversão de afiliados no período."}
          </p>
        </div>
        <div className={styles.periodPicker} role="group" aria-label="Período das métricas">
          {METRICS_PERIODS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={days === option}
              className={`${styles.periodButton} ${days === option ? styles.periodButtonActive : ""}`}
              onClick={() => onDaysChange(option)}
            >
              {option} dias
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className={`${styles.state} ${styles.stateError}`} role="alert">
          {error}
        </div>
      ) : loading && !metrics ? (
        <div className={styles.state} role="status">
          Carregando métricas...
        </div>
      ) : !metrics ? (
        <div className={styles.state}>Sem métricas para mostrar.</div>
      ) : (
        <div aria-busy={loading}>
          <div className={styles.cards}>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Receita no período</div>
              <div className={styles.cardValue}>{formatMoney(metrics.totals.revenue)}</div>
              <div className={styles.cardNote}>
                {formatNumber(metrics.totals.sales)} {metrics.totals.sales === 1 ? "venda" : "vendas"} ·{" "}
                {formatNumber(metrics.totals.paidOrders)}{" "}
                {metrics.totals.paidOrders === 1 ? "pedido pago" : "pedidos pagos"}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Ticket médio</div>
              <div className={styles.cardValue}>
                {metrics.totals.averageTicket === null ? "—" : formatMoney(metrics.totals.averageTicket)}
              </div>
              <div className={styles.cardNote}>
                {metrics.totals.averageTicket === null ? "Sem vendas no período." : "Receita dividida pelas vendas."}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Conversão de afiliados</div>
              <div className={styles.cardValue}>
                {metrics.affiliate.conversionRate === null
                  ? "—"
                  : new Intl.NumberFormat("pt-BR", {
                      style: "percent",
                      maximumFractionDigits: 1,
                    }).format(metrics.affiliate.conversionRate)}
              </div>
              <div className={styles.cardNote}>
                {metrics.affiliate.conversionRate === null
                  ? "Sem cliques de afiliado no período."
                  : `${formatNumber(metrics.affiliate.affiliateSales)} ${metrics.affiliate.affiliateSales === 1 ? "venda" : "vendas"} de afiliado em ${formatNumber(metrics.affiliate.clicks)} ${metrics.affiliate.clicks === 1 ? "clique" : "cliques"}.`}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Produtos novos</div>
              <div className={styles.cardValue}>{formatNumber(metrics.totals.newProducts)}</div>
              <div className={styles.cardNote}>Criados no período, qualquer status.</div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Usuários novos</div>
              <div className={styles.cardValue}>{formatNumber(metrics.totals.newUsers)}</div>
              <div className={styles.cardNote}>Contas criadas no período, sem as excluídas.</div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Cliques de afiliado</div>
              <div className={styles.cardValue}>{formatNumber(metrics.affiliate.clicks)}</div>
              <div className={styles.cardNote}>
                {formatNumber(metrics.affiliate.affiliateSales)}{" "}
                {metrics.affiliate.affiliateSales === 1 ? "venda atribuída" : "vendas atribuídas"} a afiliado.
              </div>
            </div>
          </div>

          <div className={styles.chartCard}>
            <h3 className={styles.chartTitle}>Receita por dia</h3>
            {hasSales ? (
              <>
                <div className={styles.chart} aria-hidden="true">
                  {metrics.dailySales.map((day) => (
                    <div
                      key={day.date}
                      title={`${formatDate(day.date)}: ${formatMoney(day.revenue)} em ${formatNumber(day.sales)} ${day.sales === 1 ? "venda" : "vendas"}`}
                      className={`${styles.bar} ${day.revenue === 0 ? styles.barEmpty : ""}`}
                      style={{ height: `${maxRevenue > 0 ? Math.max(2, (day.revenue / maxRevenue) * 100) : 2}%` }}
                    />
                  ))}
                </div>
                <div className={styles.chartAxis} aria-hidden="true">
                  <span>{formatShortDate(metrics.period.from)}</span>
                  <span>{formatShortDate(metrics.period.to)}</span>
                </div>
              </>
            ) : (
              <p className={styles.periodNote}>Sem vendas no período selecionado.</p>
            )}
            <details className={styles.tableDetails}>
              <summary className={styles.tableSummary}>Ver tabela de vendas por dia</summary>
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <caption>
                    Vendas e receita por dia, de {formatDate(metrics.period.from)} a{" "}
                    {formatDate(metrics.period.to)} (horário de São Paulo)
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Data</th>
                      <th scope="col">Vendas</th>
                      <th scope="col">Receita</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.dailySales.map((day) => (
                      <tr key={day.date}>
                        <td>{formatDate(day.date)}</td>
                        <td>{formatNumber(day.sales)}</td>
                        <td>{formatMoney(day.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        </div>
      )}
    </section>
  );
}

export default function AdminMetrics({ token }: { token: string }) {
  const [days, setDays] = useState<number>(30);
  // Resultado etiquetado pela chave (token+período) que o gerou: o
  // "carregando" é derivado da chave atual ainda não ter resultado,
  // sem setState síncrono dentro do efeito.
  const [result, setResult] = useState<{
    key: string;
    metrics: AdminMetricsData | null;
    error: string;
  } | null>(null);
  const key = `${token}:${days}`;
  const loading = Boolean(token) && result?.key !== key;
  const metrics = result?.metrics ?? null;
  const error = result?.key === key ? result.error : "";

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/admin/metrics?days=${days}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (response) => {
        const json = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(apiErrorMessage(response.status, json, "Não foi possível carregar as métricas."));
        }
        return json as AdminMetricsData;
      })
      .then((data) => {
        if (active) setResult({ key, metrics: data, error: "" });
      })
      .catch((err) => {
        if (active) {
          setResult((previous) => ({
            key,
            metrics: previous?.metrics ?? null,
            error: err?.message || "Não foi possível carregar as métricas.",
          }));
        }
      });
    return () => {
      active = false;
    };
  }, [token, days, key]);

  return (
    <AdminMetricsView
      metrics={metrics}
      days={days}
      loading={loading}
      error={error}
      onDaysChange={setDays}
    />
  );
}
