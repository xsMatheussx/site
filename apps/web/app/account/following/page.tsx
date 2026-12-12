"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DashboardShell } from "../../components/SiteShell";
import { RatingStars } from "../../components/FavoriteButton";
import FollowProducerButton from "../../components/FollowProducerButton";
import styles from "../../components/Engagement.module.css";
import { useStoredToken } from "../../components/useStoredToken";
import { apiErrorMessage } from "../../../lib/api-error";
import PaginationControls from "../../components/PaginationControls";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type FollowedProducer = {
  id: string;
  name: string;
  bio?: string | null;
  productsCount: number;
  followersCount: number;
  rating?: { average: number | null; count: number };
  followedAt?: string;
};

export default function FollowingPage() {
  const token = useStoredToken();
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    producers: FollowedProducer[];
    pages: number;
    total: number;
    error: string;
  } | null>(null);

  const requestKey = `${page}:${reloadKey}`;
  const loading = Boolean(token) && result?.key !== requestKey;
  const producers = result?.producers ?? [];
  const pages = result?.pages ?? 1;
  const total = result?.total ?? 0;
  const error = result?.key === requestKey ? result.error : "";

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/producers/following?page=${page}&limit=20`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(apiErrorMessage(response.status, data, "Não foi possível carregar os produtores que você segue."));
        }
        return data;
      })
      .then((data) => {
        if (!active) return;
        setResult({
          key: requestKey,
          producers: Array.isArray(data?.data) ? data.data : [],
          pages: Number(data?.meta?.pages) || 1,
          total: Number(data?.meta?.total) || 0,
          error: "",
        });
      })
      .catch((e) => {
        if (!active) return;
        setResult({
          key: requestKey,
          producers: [],
          pages: 1,
          total: 0,
          error: e?.message || "Não foi possível carregar os produtores que você segue.",
        });
      });
    return () => { active = false; };
  }, [token, page, requestKey]);

  return (
    <DashboardShell
      area="buyer"
      title="Produtores que sigo"
      description="Quem você segue é avisado aqui e por e-mail quando publica produto novo."
    >
      {!token ? (
        <div className={styles.empty}>
          <strong>Entre para ver quem você segue.</strong>
          <p><Link href="/login">Faça login</Link> para acompanhar produtores e receber aviso de produto novo.</p>
        </div>
      ) : loading ? (
        <p role="status">Carregando produtores...</p>
      ) : error ? (
        <div className={styles.empty} role="alert">
          <strong>Não deu para carregar os produtores que você segue.</strong>
          <p>{error}</p>
        </div>
      ) : total === 0 ? (
        <div className={styles.empty}>
          <strong>Você ainda não segue nenhum produtor.</strong>
          <p>Na página de um produto ou na vitrine do produtor, use “Seguir produtor” e ele aparecerá aqui.</p>
          <p><Link href="/marketplace">Explorar o marketplace <span aria-hidden="true">→</span></Link></p>
        </div>
      ) : (
        <ul className={styles.reviewList}>
          {producers.map((producer) => (
            <li key={producer.id}>
              <article className={styles.adminRow}>
                <div className={styles.reviewHead}>
                  <strong>{producer.name}</strong>
                  <span className={styles.adminMeta}>
                    {producer.productsCount} {producer.productsCount === 1 ? "produto publicado" : "produtos publicados"}
                  </span>
                </div>
                <RatingStars average={producer.rating?.average} count={producer.rating?.count} />
                {producer.bio ? <p className={styles.reviewComment}>{producer.bio}</p> : null}
                <div className={styles.actions}>
                  <Link
                    href={`/produtor/${encodeURIComponent(producer.id)}`}
                    className={styles.favoriteButton}
                    aria-label={`Ver vitrine de ${producer.name}`}
                  >
                    Ver vitrine
                  </Link>
                  <FollowProducerButton
                    producerId={producer.id}
                    producerName={producer.name}
                    initialFollowing
                    initialFollowersCount={producer.followersCount}
                    onChange={(following) => {
                      if (!following) {
                        // Recarrega a página: total/páginas mudam e o
                        // próximo produtor entra no lugar do removido.
                        if (producers.length === 1 && page > 1) setPage(page - 1);
                        else setReloadKey((key) => key + 1);
                      }
                    }}
                  />
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
      {!loading && !error && total > 0 ? (
        <PaginationControls
          page={page}
          pages={pages}
          total={total}
          label="produtores que sigo"
          onPage={setPage}
        />
      ) : null}
    </DashboardShell>
  );
}
