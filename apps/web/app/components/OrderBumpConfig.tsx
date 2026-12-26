"use client";

/**
 * Configuração de order bump de um produto do produtor:
 * GET/PUT/DELETE /products/:id/order-bump.
 * O produto ofertado precisa ser outro produto publicado do próprio
 * produtor; o desconto é aplicado pelo backend no checkout.
 */

import { FormEvent, useEffect, useState } from "react";
import { apiErrorMessage } from "../../lib/api-error";
import styles from "./OrderBumpConfig.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export type BumpConfigProduct = { id: string; name: string; slug: string; status: string };

type OrderBump = {
  id: string;
  productId: string;
  bumpProductId: string;
  bumpProduct?: { id: string; name: string; slug: string; status: string } | null;
  discountPercent: number;
  active: boolean;
};

export default function OrderBumpConfig({
  product,
  products,
  token,
}: {
  product: BumpConfigProduct;
  products: BumpConfigProduct[];
  token: string;
}) {
  const [bump, setBump] = useState<OrderBump | null>(null);
  const [loadedFor, setLoadedFor] = useState("");
  const [bumpProductId, setBumpProductId] = useState("");
  const [discountPercent, setDiscountPercent] = useState("20");
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const loading = loadedFor !== product.id;

  const candidates = products.filter(
    (candidate) =>
      candidate.id !== product.id && candidate.status.toUpperCase() === "PUBLISHED",
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetch(`${API}/products/${product.id}/order-bump`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, result, "Não foi possível carregar a oferta extra."),
          );
        }
        return (result?.orderBump ?? null) as OrderBump | null;
      })
      .then((current) => {
        if (cancelled) return;
        setBump(current);
        setBumpProductId(current?.bumpProductId || "");
        setDiscountPercent(current ? String(current.discountPercent) : "20");
        setActive(current ? current.active : true);
        setError("");
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || "Não foi possível carregar a oferta extra.");
      })
      .finally(() => {
        if (!cancelled) setLoadedFor(product.id);
      });
    return () => {
      cancelled = true;
    };
  }, [product.id, token]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!bumpProductId) {
      setError("Selecione o produto que será ofertado no checkout.");
      return;
    }
    const percent = Number(discountPercent);
    if (!Number.isFinite(percent) || percent < 1 || percent > 90) {
      setError("Informe um desconto entre 1% e 90%.");
      return;
    }
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`${API}/products/${product.id}/order-bump`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bumpProductId, discountPercent: percent, active }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          apiErrorMessage(response.status, result, "Não foi possível salvar a oferta extra."),
        );
      }
      const saved = (result?.orderBump ?? null) as OrderBump | null;
      setBump(saved);
      setMessage(
        saved?.active
          ? "Oferta extra ativa: ela aparece no checkout deste produto."
          : "Oferta extra salva e desativada.",
      );
    } catch (err: any) {
      setError(err?.message || "Erro ao salvar a oferta extra.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Remover a oferta extra de "${product.name}"?`)) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`${API}/products/${product.id}/order-bump`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(
          apiErrorMessage(response.status, result, "Não foi possível remover a oferta extra."),
        );
      }
      setBump(null);
      setBumpProductId("");
      setDiscountPercent("20");
      setActive(true);
      setMessage("Oferta extra removida.");
    } catch (err: any) {
      setError(err?.message || "Erro ao remover a oferta extra.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {loading ? (
        <p className={styles.note} role="status">Carregando oferta extra...</p>
      ) : bump ? (
        <p className={styles.current} role="status">
          Ofertando <strong>{bump.bumpProduct?.name || "produto selecionado"}</strong> com{" "}
          {bump.discountPercent}% de desconto · {bump.active ? "ativa" : "desativada"}
          {bump.bumpProduct && bump.bumpProduct.status.toUpperCase() !== "PUBLISHED"
            ? " · atenção: o produto ofertado não está publicado"
            : ""}
        </p>
      ) : (
        <p className={styles.note}>Nenhuma oferta extra configurada para este produto.</p>
      )}

      {candidates.length === 0 ? (
        <p className={styles.note}>
          Publique outro produto para poder ofertá-lo com desconto no checkout deste.
        </p>
      ) : (
        <form className={styles.form} onSubmit={save}>
          <label>
            Produto ofertado
            <select
              value={bumpProductId}
              onChange={(event) => setBumpProductId(event.target.value)}
              required
            >
              <option value="">Selecione um produto publicado</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Desconto (%)
            <input
              type="number"
              min="1"
              max="90"
              step="1"
              value={discountPercent}
              onChange={(event) => setDiscountPercent(event.target.value)}
              required
            />
          </label>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={active}
              onChange={(event) => setActive(event.target.checked)}
            />
            Oferta ativa no checkout
          </label>
          <div className={styles.actions}>
            <button type="submit" className={styles.save} disabled={busy || loading}>
              {busy ? "Salvando..." : bump ? "Salvar oferta extra" : "Criar oferta extra"}
            </button>
            {bump ? (
              <button type="button" className={styles.remove} disabled={busy} onClick={() => void remove()}>
                Remover
              </button>
            ) : null}
          </div>
        </form>
      )}

      {message ? <p className={styles.success} role="status">{message}</p> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </div>
  );
}
