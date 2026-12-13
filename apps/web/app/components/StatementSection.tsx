"use client";

import { useCallback, useEffect, useState } from "react";
import { useStoredToken } from "./useStoredToken";
import PaginationControls from "./PaginationControls";
import styles from "./StatementSection.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type StatementLine = {
  id: string;
  date: string;
  type: string;
  description: string;
  amount: number;
  status: string;
  referenceType: string;
  referenceId: string;
  requestedAmount?: number;
  grossAmount?: number;
  commissionAmount?: number;
  platformFeeAmount?: number;
};

type StatementResponse = {
  data: StatementLine[];
  meta: { page: number; limit: number; total: number; pages: number };
  period: { from: string; to: string };
  summary: {
    byType: Record<string, { count: number; amount: number }>;
    credits: number;
    debits: number;
    netMovement: number;
    lines: number;
  };
};

const typeLabels: Record<string, string> = {
  SALE: "Venda (líquido)",
  COMMISSION: "Comissão",
  COMMISSION_REVERSED: "Comissão cancelada",
  REFUND: "Reembolso",
  CHARGEBACK: "Chargeback",
  PAYOUT_REQUESTED: "Saque solicitado",
  PAYOUT_APPROVED: "Saque aprovado",
  PAYOUT_PAID: "Saque pago",
  PAYOUT_REJECTED: "Saque recusado",
  PAYOUT_CANCELED: "Saque cancelado",
};

const statusLabels: Record<string, string> = {
  PENDING: "Em garantia",
  AVAILABLE: "Liberado",
  PAID: "Pago",
  CANCELED: "Cancelado",
  REFUNDED: "Reembolsado",
  CHARGEBACK: "Chargeback",
  REQUESTED: "Solicitado",
  APPROVED: "Aprovado",
  REJECTED: "Recusado",
};

function money(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function signedMoney(cents: number) {
  if (cents === 0) return "—";
  return `${cents > 0 ? "+" : "−"} ${money(Math.abs(cents))}`;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function isoDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

/**
 * Extrato financeiro unificado (produtor/afiliado): vendas/comissões,
 * reembolsos e saques num só lugar, com filtro de período, totais do
 * período e exportação CSV. Padrão: últimos 90 dias.
 */
export default function StatementSection({ kind }: { kind: "producer" | "affiliate" }) {
  const token = useStoredToken();
  const [from, setFrom] = useState(() => isoDate(new Date(Date.now() - 90 * 86400000)));
  const [to, setTo] = useState(() => isoDate(new Date()));
  const [applied, setApplied] = useState(() => ({
    from: isoDate(new Date(Date.now() - 90 * 86400000)),
    to: isoDate(new Date()),
  }));
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<StatementResponse | null>(null);
  const [error, setError] = useState("");
  const [loadedKey, setLoadedKey] = useState("");
  const [downloading, setDownloading] = useState(false);
  const requestKey = `${kind}|${applied.from}|${applied.to}|${page}|${token ? "auth" : "anon"}`;
  const loading = Boolean(token) && loadedKey !== requestKey;

  const load = useCallback(async () => {
    if (!token) return;
    const params = new URLSearchParams({ from: applied.from, to: applied.to, page: String(page), limit: "20" });
    const response = await fetch(`${API}/finance/statement/${kind}?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(apiErrorMessage(response.status, json, "Não foi possível carregar o extrato."));
    return json as StatementResponse;
  }, [token, kind, applied, page]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    load()
      .then((data) => {
        if (!active || !data) return;
        setResult(data);
        setError("");
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Não foi possível carregar o extrato.");
      })
      .finally(() => {
        if (active) setLoadedKey(requestKey);
      });
    return () => {
      active = false;
    };
  }, [load, token, requestKey]);

  async function downloadCsv() {
    if (!token || downloading) return;
    setDownloading(true);
    setError("");
    try {
      const params = new URLSearchParams({ from: applied.from, to: applied.to });
      const response = await fetch(`${API}/finance/statement/${kind}.csv?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        throw new Error(apiErrorMessage(response.status, json, "Não foi possível gerar o CSV."));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = kind === "producer" ? "tz-extrato-produtor.csv" : "tz-extrato-afiliado.csv";
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Não foi possível gerar o CSV.");
    } finally {
      setDownloading(false);
    }
  }

  if (!token) return null;

  const summary = result?.summary;
  return (
    <section className={styles.section} aria-label="Extrato financeiro">
      <div className={styles.header}>
        <div>
          <span className={styles.kicker}>Financeiro</span>
          <h2 className={styles.title}>Extrato</h2>
          <p className={styles.description}>
            {kind === "producer"
              ? "Vendas pelo valor líquido (já abatida a comissão do afiliado), reembolsos e saques."
              : "Comissões, cancelamentos por reembolso e saques."}{" "}
            Saque só movimenta o saldo quando é pago.
          </p>
        </div>
        <button type="button" className={styles.csvButton} onClick={() => void downloadCsv()} disabled={downloading}>
          {downloading ? "Gerando..." : "Baixar CSV"}
        </button>
      </div>

      <form
        className={styles.filters}
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setApplied({ from, to });
        }}
      >
        <label className={styles.field}>
          <span>De</span>
          <input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} required />
        </label>
        <label className={styles.field}>
          <span>Até</span>
          <input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} required />
        </label>
        <button type="submit" className={styles.applyButton}>
          Filtrar
        </button>
      </form>

      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}

      {summary && (
        <div className={styles.totals}>
          <div className={styles.totalCard}>
            <span>Créditos no período</span>
            <strong className={styles.positive}>{signedMoney(summary.credits)}</strong>
          </div>
          <div className={styles.totalCard}>
            <span>Débitos no período</span>
            <strong className={styles.negative}>{signedMoney(summary.debits)}</strong>
          </div>
          <div className={styles.totalCard}>
            <span>Movimentação líquida</span>
            <strong>{signedMoney(summary.netMovement)}</strong>
          </div>
          {Object.entries(summary.byType).map(([type, total]) => (
            <div className={styles.totalCard} key={type}>
              <span>
                {typeLabels[type] || type} · {total.count}
              </span>
              <strong>{signedMoney(total.amount)}</strong>
            </div>
          ))}
        </div>
      )}

      {loading ? (
        <div className={styles.loading} aria-busy="true">
          Carregando extrato...
        </div>
      ) : !result || result.data.length === 0 ? (
        <div className={styles.empty}>Nenhuma movimentação no período selecionado.</div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Data</th>
                <th>Movimentação</th>
                <th>Status</th>
                <th className={styles.amountCell}>Valor</th>
              </tr>
            </thead>
            <tbody>
              {result.data.map((line) => (
                <tr key={line.id}>
                  <td className={styles.dateCell}>{formatDate(line.date)}</td>
                  <td>
                    <strong>{typeLabels[line.type] || line.type}</strong>
                    <span className={styles.lineDescription}>
                      {line.description}
                      {line.amount === 0 && line.requestedAmount !== undefined
                        ? ` · valor solicitado ${money(line.requestedAmount)}`
                        : ""}
                      {line.grossAmount !== undefined && line.type === "SALE"
                        ? ` · bruto ${money(line.grossAmount)} · taxa da plataforma ${money(line.platformFeeAmount ?? 0)} · comissão do afiliado ${money(line.commissionAmount ?? 0)}`
                        : ""}
                    </span>
                  </td>
                  <td>
                    <span className={styles.status}>{statusLabels[line.status] || line.status}</span>
                  </td>
                  <td className={`${styles.amountCell} ${line.amount > 0 ? styles.positive : line.amount < 0 ? styles.negative : ""}`}>
                    {signedMoney(line.amount)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {result && result.meta.pages > 1 && (
        <PaginationControls label="extrato" page={result.meta.page} pages={result.meta.pages} total={result.meta.total} onPage={setPage} />
      )}
    </section>
  );
}
