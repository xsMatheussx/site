"use client";

import Link from "next/link";
import { useState } from "react";
import styles from "./Engagement.module.css";
import { useStoredToken } from "./useStoredToken";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export function RatingStars({ average, count }: { average?: number | null; count?: number }) {
  if (!count || average === null || average === undefined) {
    return <span className={`${styles.rating} ${styles.ratingMuted}`}>Sem avaliações ainda</span>;
  }
  const filled = Math.round(average);
  const stars = "★".repeat(filled) + "☆".repeat(Math.max(0, 5 - filled));
  const label = `Nota média ${average.toFixed(1).replace(".", ",")} de 5, em ${count} ${count === 1 ? "avaliação" : "avaliações"}`;
  return (
    <span className={styles.rating} role="img" aria-label={label}>
      <span className={styles.stars} aria-hidden="true">{stars}</span>
      <strong aria-hidden="true">{average.toFixed(1).replace(".", ",")}</strong>
      <span className={styles.ratingMuted} aria-hidden="true">({count} {count === 1 ? "avaliação" : "avaliações"})</span>
    </span>
  );
}

export default function FavoriteButton({
  productId,
  productName,
  favorite,
  onChange,
}: {
  productId: string;
  productName?: string;
  favorite: boolean;
  onChange?: (favorite: boolean) => void;
}) {
  const token = useStoredToken();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const suffix = productName ? `: ${productName}` : "";

  if (!token) {
    return (
      <Link href="/login" className={styles.favoriteButton} aria-label={`Entrar para favoritar este produto${suffix}`}>
        <span aria-hidden="true">♡</span> Favoritar
      </Link>
    );
  }

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/favorites/${encodeURIComponent(productId)}`, {
        method: favorite ? "DELETE" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: favorite ? undefined : "{}",
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(apiErrorMessage(response.status, data, "Não foi possível atualizar o favorito."));
      }
      onChange?.(!favorite);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível atualizar o favorito.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className={styles.favoriteButton}
        aria-pressed={favorite}
        aria-disabled={busy}
        aria-label={`${favorite ? "Remover dos favoritos" : "Favoritar"}${suffix}`}
        onClick={toggle}
      >
        <span aria-hidden="true">{favorite ? "♥" : "♡"}</span> {favorite ? "Favoritado" : "Favoritar"}
      </button>
      {error ? <span role="alert" className={styles.feedback}>{error}</span> : null}
    </>
  );
}
