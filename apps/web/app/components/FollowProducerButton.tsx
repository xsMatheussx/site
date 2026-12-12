"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "./Engagement.module.css";
import { useStoredToken } from "./useStoredToken";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

/**
 * Seguir/deixar de seguir produtor na vitrine pública.
 * O estado inicial vem do servidor (following/followersCount/isSelf);
 * sem login, vira convite para entrar.
 */
export default function FollowProducerButton({
  producerId,
  producerName,
  initialFollowing,
  initialFollowersCount,
  isSelf,
  onChange,
}: {
  producerId: string;
  producerName: string;
  initialFollowing?: boolean;
  initialFollowersCount?: number;
  isSelf?: boolean;
  onChange?: (following: boolean, followersCount: number) => void;
}) {
  const token = useStoredToken();
  const [following, setFollowing] = useState(Boolean(initialFollowing));
  const [followersCount, setFollowersCount] = useState(initialFollowersCount ?? 0);
  const [self, setSelf] = useState(Boolean(isSelf));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // A vitrine é renderizada no servidor sem o token do navegador;
  // com login, confere o estado real (seguindo? é a própria página?).
  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/producers/${encodeURIComponent(producerId)}/public`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setFollowing(Boolean(data.following));
        setFollowersCount(data.followersCount ?? 0);
        setSelf(Boolean(data.isSelf));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [producerId, token]);

  const followersLabel = `${followersCount} ${followersCount === 1 ? "seguidor" : "seguidores"}`;

  if (self) {
    return (
      <p className={styles.feedback}>
        Esta é a sua vitrine · {followersLabel}. Quem te segue é avisado quando você publica um produto novo.
      </p>
    );
  }

  if (!token) {
    return (
      <span className={styles.actions}>
        <Link
          href="/login"
          className={styles.favoriteButton}
          aria-label={`Entrar para seguir ${producerName}`}
        >
          <span aria-hidden="true">＋</span> Seguir produtor
        </Link>
        <span className={styles.adminMeta}>{followersLabel}</span>
      </span>
    );
  }

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${API}/producers/${encodeURIComponent(producerId)}/follow`, {
        method: following ? "DELETE" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: following ? undefined : "{}",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, data, "Não foi possível atualizar o seguir."));
      }
      setFollowing(Boolean(data.following));
      setFollowersCount(data.followersCount ?? followersCount);
      onChange?.(Boolean(data.following), data.followersCount ?? followersCount);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível atualizar o seguir.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className={styles.actions}>
      <button
        type="button"
        className={styles.favoriteButton}
        aria-pressed={following}
        aria-disabled={busy}
        aria-label={`${following ? "Deixar de seguir" : "Seguir"} ${producerName}`}
        onClick={() => void toggle()}
      >
        <span aria-hidden="true">{following ? "✓" : "＋"}</span>{" "}
        {busy ? "Salvando..." : following ? "Seguindo" : "Seguir produtor"}
      </button>
      <span className={styles.adminMeta} role="status">{followersLabel}</span>
      {error ? <span role="alert" className={styles.feedback}>{error}</span> : null}
    </span>
  );
}
