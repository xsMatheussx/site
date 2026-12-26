"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import styles from "../billing/Billing.module.css";
import keyStyles from "./Keys.module.css";
import { apiErrorMessage } from "../../../lib/api-error";
import { getSessionSnapshot } from "../../../lib/api-session";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Product = {
  id: string;
  name: string;
  slug: string;
  type?: string | null;
  platform?: string | null;
  status: string;
};

type Stock = {
  platformLabel?: string | null;
  counts: Record<string, number>;
  available: number;
  lowStockThreshold: number;
  lowStock: boolean;
  outOfStock: boolean;
};

type Unit = {
  id: string;
  status: string;
  maskedKey: string;
  batchRef?: string | null;
  supplierRef?: string | null;
  createdAt: string;
};

const STATUS_LABEL: Record<string, string> = {
  AVAILABLE: "Disponível",
  RESERVED: "Reservada",
  DELIVERED: "Entregue",
  REVOKED: "Revogada",
  CHARGEBACK: "Chargeback",
};

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

export default function ProducerKeysPage() {
  const token = useSyncExternalStore(
    subscribeToken,
    getSessionSnapshot,
    () => "",
  );
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState("");
  const [stock, setStock] = useState<Stock | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [keysText, setKeysText] = useState("");
  const [batchRef, setBatchRef] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const call = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`${API}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(init.headers ?? {}),
        },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiErrorMessage(res.status, json, "Algo deu errado. Tente novamente."));
      return json;
    },
    [token],
  );

  const reloadStock = useCallback(
    async (id: string) => {
      const [stockResult, unitsResult] = await Promise.all([
        call(`/products/${id}/keys/stock`),
        call(`/products/${id}/keys?limit=50`),
      ]);
      setStock(stockResult);
      setUnits(unitsResult.data ?? []);
    },
    [call],
  );

  useEffect(() => {
    if (!token) return;
    let active = true;
    call("/products/mine")
      .then(async (result) => {
        if (!active) return;
        const list: Product[] = (result.data ?? []).filter(
          (product: Product) => product.type === "GAME_KEY",
        );
        setProducts(list);
        if (list[0]) {
          setProductId(list[0].id);
          await reloadStock(list[0].id);
        }
      })
      .catch((err) => active && setError(err.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [token, call, reloadStock]);

  async function selectProduct(id: string) {
    setProductId(id);
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await reloadStock(id);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function importKeys() {
    if (!productId || !keysText.trim()) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await call(`/products/${productId}/keys/import`, {
        method: "POST",
        body: JSON.stringify({
          keys: keysText,
          batchRef: batchRef || undefined,
          supplierRef: supplierRef || undefined,
        }),
      });
      setMessage(
        `Importação concluída: ${result.imported} key(s) nova(s), ` +
          `${result.duplicates} duplicada(s) ignorada(s), ${result.invalid} inválida(s).`,
      );
      setKeysText("");
      await reloadStock(productId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(unit: Unit) {
    if (!window.confirm(`Revogar a key ${unit.maskedKey}? Ela sai do estoque para sempre.`)) return;
    setBusy(true);
    setError("");
    try {
      await call(`/products/${productId}/keys/${unit.id}/revoke`, { method: "POST", body: "{}" });
      await reloadStock(productId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const selected = products.find((product) => product.id === productId);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>TZ STORE · PRODUTOR</p>
        <h1>Estoque de keys</h1>
        <p className={styles.lead}>
          Importe keys de jogos, acompanhe o estoque e revogue unidades não
          utilizadas. As keys ficam criptografadas e nunca aparecem inteiras
          nesta tela — só o final mascarado.
        </p>
        <p>
          <Link href="/producer" className={styles.small}>← Voltar ao painel</Link>
        </p>
      </header>

      {error ? <div className={styles.alertError}>{error}</div> : null}
      {message ? <div className={styles.alertOk}>{message}</div> : null}

      {!token ? (
        <section className={styles.panel}>
          <p>Entre na sua conta de produtor para gerenciar o estoque.</p>
          <Link href="/login" className={styles.primary}>Entrar</Link>
        </section>
      ) : loading ? (
        <section className={styles.panel}><p className={styles.muted}>Carregando seus jogos…</p></section>
      ) : products.length === 0 ? (
        <section className={styles.panel}>
          <h2>Nenhum jogo com key ainda</h2>
          <p className={styles.muted}>
            Crie um produto do tipo “Key de jogo” escolhendo a plataforma
            (Steam ou Microsoft PC para Minecraft) e volte aqui para importar
            as keys.
          </p>
          <Link href="/producer" className={styles.primary}>Criar produto</Link>
        </section>
      ) : (
        <>
          <section className={styles.panel}>
            <div className={styles.rowBetween}>
              <h2>{selected?.name}</h2>
              {stock?.platformLabel ? (
                <span className={`${keyStyles.badge} ${keyStyles.badgeOk}`}>{stock.platformLabel}</span>
              ) : null}
            </div>
            <label className={keyStyles.field}>
              Jogo
              <select value={productId} onChange={(event) => selectProduct(event.target.value)}>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name} ({product.status})
                  </option>
                ))}
              </select>
            </label>
            {stock ? (
              <>
                <div className={styles.usage}>
                  {Object.entries(stock.counts).map(([status, count]) => (
                    <div className={styles.usageItem} key={status}>
                      <span>{STATUS_LABEL[status] ?? status}</span>
                      <strong>{count}</strong>
                    </div>
                  ))}
                </div>
                {stock.outOfStock ? (
                  <p><span className={`${keyStyles.badge} ${keyStyles.badgeBad}`}>
                    Sem estoque: a compra deste jogo está bloqueada até importar keys.
                  </span></p>
                ) : stock.lowStock ? (
                  <p><span className={`${keyStyles.badge} ${keyStyles.badgeWarn}`}>
                    Estoque baixo: {stock.available} disponível(is), alerta em {stock.lowStockThreshold}.
                  </span></p>
                ) : null}
              </>
            ) : (
              <p className={styles.muted}>Carregando estoque…</p>
            )}
          </section>

          <section className={styles.panel}>
            <h2>Importar keys</h2>
            <p className={styles.muted}>
              Cole uma key por linha ou envie um arquivo .txt/.csv. Duplicadas
              (no lote ou já no estoque) e formatos inválidos são ignorados e
              contados no resultado.
            </p>
            <label className={keyStyles.field}>
              Keys
              <textarea
                value={keysText}
                onChange={(event) => setKeysText(event.target.value)}
                placeholder={"AAAAA-BBBBB-CCCCC\nDDDDD-EEEEE-FFFFF"}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className={keyStyles.field}>
              Ou arquivo de keys
              <input
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  if (file) setKeysText(await file.text());
                }}
              />
            </label>
            <div className={keyStyles.grid2}>
              <label className={keyStyles.field}>
                Lote (opcional)
                <input value={batchRef} onChange={(event) => setBatchRef(event.target.value)} />
              </label>
              <label className={keyStyles.field}>
                Fornecedor (opcional)
                <input value={supplierRef} onChange={(event) => setSupplierRef(event.target.value)} />
              </label>
            </div>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || !keysText.trim()}
              onClick={importKeys}
            >
              {busy ? "Importando…" : "Importar keys"}
            </button>
          </section>

          <section className={styles.panel}>
            <h2>Unidades recentes</h2>
            {units.length === 0 ? (
              <p className={styles.muted}>Nenhuma key importada para este jogo ainda.</p>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr><th>Key</th><th>Status</th><th>Lote</th><th>Fornecedor</th><th /></tr>
                  </thead>
                  <tbody>
                    {units.map((unit) => (
                      <tr key={unit.id}>
                        <td className={keyStyles.mono}>{unit.maskedKey}</td>
                        <td>{STATUS_LABEL[unit.status] ?? unit.status}</td>
                        <td>{unit.batchRef || "—"}</td>
                        <td>{unit.supplierRef || "—"}</td>
                        <td>
                          {unit.status === "AVAILABLE" ? (
                            <button
                              type="button"
                              className={styles.danger}
                              disabled={busy}
                              onClick={() => revoke(unit)}
                            >
                              Revogar
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
