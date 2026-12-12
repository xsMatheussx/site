"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { DashboardShell } from "../../components/SiteShell";
import FavoriteButton, { RatingStars } from "../../components/FavoriteButton";
import styles from "../../components/Engagement.module.css";
import { useStoredToken } from "../../components/useStoredToken";
import { apiErrorMessage } from "../../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Favorite = {
  id: string;
  product: {
    id: string;
    name: string;
    slug: string;
    description?: string | null;
    category?: string | null;
    offers?: Array<{ price?: number }>;
    rating?: { average: number | null; count: number };
  };
};

function money(value?: number) {
  if (typeof value !== "number") return "Preço na página do produto";
  return `R$ ${(value / 100).toFixed(2).replace(".", ",")}`;
}

export default function FavoritesPage() {
  const token = useStoredToken();
  const [favorites, setFavorites] = useState<Favorite[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/favorites`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(apiErrorMessage(response.status, data, "Não foi possível carregar seus favoritos."));
        return data;
      })
      .then((data) => { if (active) setFavorites(Array.isArray(data?.data) ? data.data : []); })
      .catch((e) => { if (active) setError(e?.message || "Não foi possível carregar seus favoritos."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  return (
    <DashboardShell area="buyer" title="Favoritos" description="Produtos que você salvou para ver depois.">
      {!token ? (
        <div className={styles.empty}>
          <strong>Entre para ver seus favoritos.</strong>
          <p><Link href="/login">Faça login</Link> para salvar produtos do marketplace por aqui.</p>
        </div>
      ) : loading ? (
        <p role="status">Carregando favoritos...</p>
      ) : error ? (
        <div className={styles.empty} role="alert">
          <strong>Não deu para carregar seus favoritos.</strong>
          <p>{error}</p>
        </div>
      ) : favorites.length === 0 ? (
        <div className={styles.empty}>
          <strong>Nenhum favorito ainda.</strong>
          <p>Use o botão “Favoritar” em qualquer produto do marketplace e ele aparecerá aqui.</p>
          <p><Link href="/marketplace">Explorar o marketplace <span aria-hidden="true">→</span></Link></p>
        </div>
      ) : (
        <ul className={styles.reviewList}>
          {favorites.map(({ id, product }) => (
            <li key={id}>
            <article className={styles.adminRow}>
              <div className={styles.reviewHead}>
                <strong>{product.name}</strong>
                <strong>{money(product.offers?.[0]?.price)}</strong>
              </div>
              <RatingStars average={product.rating?.average} count={product.rating?.count} />
              <p className={styles.reviewComment}>
                {product.description || "Produto digital disponível na TZ Store."}
              </p>
              <div className={styles.actions}>
                <Link href={`/product/${encodeURIComponent(product.slug)}`} className={styles.favoriteButton} aria-label={`Ver produto: ${product.name}`}>
                  Ver produto
                </Link>
                <FavoriteButton
                  productId={product.id}
                  productName={product.name}
                  favorite
                  onChange={(favorite) => {
                    if (!favorite) setFavorites((current) => current.filter((item) => item.id !== id));
                  }}
                />
              </div>
            </article>
            </li>
          ))}
        </ul>
      )}
    </DashboardShell>
  );
}
