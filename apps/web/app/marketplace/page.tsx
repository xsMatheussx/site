"use client";

import Link from "next/link";
import Image from "next/image";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import styles from "./Marketplace.module.css";
import homeStyles from "../Home.module.css";
import FavoriteButton, { RatingStars } from "../components/FavoriteButton";
import CartButton from "../components/CartButton";
import { useStoredToken } from "../components/useStoredToken";
import { apiErrorMessage } from "../../lib/api-error";

const API =
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:3001/api/v1";

type Product = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  shortDescription?: string | null;
  category?: string | null;
  type?: string | null;
  coverUrl?: string | null;
  offers?: Array<{ price?: number }>;
  rating?: { average: number | null; count: number };
};

type Sort = "recent" | "price_asc" | "price_desc" | "name" | "rating_desc";
type ProducerResult = {
  id: string;
  name: string;
  bio?: string | null;
  avatarUrl?: string | null;
  productsCount?: number;
  followersCount?: number;
  rating?: { average: number | null; count: number };
};
type CategoryFacet = { name: string; total: number };

function MarketplaceContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<CategoryFacet[]>([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [loadedKey, setLoadedKey] = useState("");
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(searchParams.get("q") ?? "");
  const category = searchParams.get("category") ?? "";
  const onlyFavorites = searchParams.get("favorites") === "1";
  const sort = (searchParams.get("sort") as Sort) || "recent";
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const firstSync = useRef(true);
  const token = useStoredToken();
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const [producerResults, setProducerResults] = useState<{ term: string; data: ProducerResult[] }>({ term: "", data: [] });

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/favorites/ids`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (active && Array.isArray(data?.productIds)) setFavoriteIds(new Set(data.productIds)); })
      .catch(() => {});
    return () => { active = false; };
  }, [token]);

  const updateParams = useCallback((patch: Record<string, string>) => {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) params.set(key, value); else params.delete(key);
    }
    if (!("page" in patch)) params.delete("page");
    router.replace(`${pathname}${params.size ? `?${params}` : ""}`, { scroll: false });
  }, [pathname, router, searchParams]);

  // Busca com debounce: digitar não dispara uma chamada por tecla.
  useEffect(() => {
    if (firstSync.current) { firstSync.current = false; return; }
    const t = setTimeout(() => {
      if (q !== (searchParams.get("q") ?? "")) updateParams({ q });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const requestKey = [searchParams.get("q") ?? "", category, sort, page, retry, onlyFavorites ? "fav" : "", token ? "auth" : "anon"].join("|");
  const loading = loadedKey !== requestKey;

  useEffect(() => {
    const params = new URLSearchParams();
    const query = searchParams.get("q"); if (query) params.set("q", query);
    if (category) params.set("category", category);
    params.set("sort", sort); params.set("page", String(page)); params.set("limit", "24");
    if (onlyFavorites) params.set("favorites", "1");
    let active = true;
    fetch(`${API}/products?${params}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined)
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(apiErrorMessage(response.status, data, "Falha ao carregar produtos."));
        return data;
      })
      .then((data) => {
        if (!active) return;
        setError(null);
        setProducts(Array.isArray(data?.data) ? data.data : []);
        setTotal(data?.meta?.total ?? 0);
        setPages(data?.meta?.pages ?? 1);
        if (Array.isArray(data?.meta?.categories)) setCategories(data.meta.categories);
      })
      .catch((e) => { if (active) { setProducts([]); setError(e?.message || "Falha ao carregar produtos."); } })
      .finally(() => { if (active) setLoadedKey(requestKey); });
    return () => { active = false; };
  }, [category, onlyFavorites, page, requestKey, searchParams, sort, token]);
  const searchTerm = searchParams.get("q") ?? "";
  useEffect(() => {
    if (!searchTerm.trim()) return;
    let active = true;
    fetch(`${API}/producers/search?q=${encodeURIComponent(searchTerm)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active) setProducerResults({ term: searchTerm, data: Array.isArray(data?.data) ? data.data : [] });
      })
      .catch(() => { if (active) setProducerResults({ term: searchTerm, data: [] }); });
    return () => { active = false; };
  }, [searchTerm]);
  const producers = producerResults.term === searchTerm ? producerResults.data : [];
  const filtering = Boolean(searchParams.get("q") || category || onlyFavorites);

  return (
    <main className={styles.marketplace}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link
            href="/"
            aria-label="TZ Store — início"
          >
            <span className={homeStyles.brandCompact}>
              <span
                className={homeStyles.logoMark}
                aria-hidden="true"
              >
                <span>T</span>
                <span>Z</span>
              </span>

              <span className={homeStyles.wordmark}>
                <strong>TZ</strong>
                <span>STORE</span>
              </span>
            </span>
          </Link>

          <nav className={styles.nav} aria-label="Navegação principal">
            <Link
              href="/marketplace"
              className={styles.active}
              aria-current="page"
            >
              Marketplace
            </Link>

            <Link href="/producer">
              Vender
            </Link>

            <Link href="/affiliate">
              Afiliados
            </Link>

            <Link href="/account">
              Biblioteca
            </Link>

            <Link href="/account/favorites">
              Favoritos
            </Link>
          </nav>

          <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
            <CartButton />
            <Link
              href="/login"
              className={styles.login}
            >
              Entrar
            </Link>
          </span>
        </div>
      </header>

      <section className={styles.hero}>
        <div>
          <span className={styles.eyebrow}>
            <i />
            DESCUBRA
          </span>

          <h1>Marketplace</h1>

          <p>
            Encontre produtos digitais para aprender, usar
            e transformar conhecimento em resultado.
          </p>
        </div>

        <Link
          href="/producer"
          className={styles.heroButton}
        >
          Quero vender →
        </Link>
      </section>

      <section className={styles.content}>
        <div className={styles.sectionTop}>
          <div>
            <span>PRODUTOS</span>
            <h2>Escolha o próximo.</h2>
          </div>

          <div className={styles.count} role="status" aria-live="polite">
            {loading
              ? "Carregando..."
              : `${total} ${total === 1 ? "produto" : "produtos"}`}
          </div>
        </div>

        <form
          className={styles.toolbar}
          role="search"
          onSubmit={(e) => { e.preventDefault(); updateParams({ q }); }}
        >
          <label className={styles.field}>
            <span>Buscar</span>
            <input
              type="search" value={q} placeholder="Produto, descrição, categoria ou produtor"
              onChange={(e) => setQ(e.target.value)} aria-label="Buscar produtos"
            />
          </label>
          <label className={styles.field} id="categorias">
            <span>Categoria</span>
            <select value={category} onChange={(e) => updateParams({ category: e.target.value })} aria-label="Filtrar por categoria">
              <option value="">Todas</option>
              {categories.map((c) => (
                <option key={c.name} value={c.name}>{c.name} ({c.total})</option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            <span>Ordenar</span>
            <select value={sort} onChange={(e) => updateParams({ sort: e.target.value })} aria-label="Ordenar produtos">
              <option value="recent">Mais recentes</option>
              <option value="price_asc">Menor preço</option>
              <option value="price_desc">Maior preço</option>
              <option value="name">Nome (A–Z)</option>
              <option value="rating_desc">Melhor avaliação</option>
            </select>
          </label>
          <label className={styles.field}>
            <span>Favoritos</span>
            {token ? (
              <button
                type="button"
                className={styles.clearFilters}
                aria-pressed={onlyFavorites}
                onClick={() => updateParams({ favorites: onlyFavorites ? "" : "1" })}
              >
                {onlyFavorites ? "Mostrando só favoritos" : "Só os meus favoritos"}
              </button>
            ) : (
              <Link href="/login" className={styles.clearFilters}>Entre para ver favoritos</Link>
            )}
          </label>
          {filtering && (
            <button type="button" className={styles.clearFilters}
              onClick={() => { setQ(""); updateParams({ q: "", category: "", favorites: "" }); }}>
              Limpar filtros
            </button>
          )}
        </form>

        {producers.length > 0 ? (
          <section aria-labelledby="marketplace-producers">
            <h3 id="marketplace-producers">Produtores encontrados</h3>
            <div className={styles.grid}>
              {producers.map((producer) => (
                <article className={styles.card} key={producer.id}>
                  <div className={styles.cardBody}>
                    <div className={styles.badges}><span>Produtor</span></div>
                    <h3>{producer.name}</h3>
                    <RatingStars average={producer.rating?.average} count={producer.rating?.count} />
                    <p>{producer.bio?.trim() || "Produtor de produtos digitais na TZ Store."}</p>
                    <p>
                      {producer.productsCount ?? 0} {(producer.productsCount ?? 0) === 1 ? "produto publicado" : "produtos publicados"}
                      {" · "}
                      {producer.followersCount ?? 0} {(producer.followersCount ?? 0) === 1 ? "seguidor" : "seguidores"}
                    </p>
                    <div className={styles.cardFooter}>
                      <Link
                        href={`/produtor/${encodeURIComponent(producer.id)}`}
                        className={styles.productButton}
                        aria-label={`Ver vitrine de ${producer.name}`}
                      >
                        Ver vitrine
                      </Link>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {error && !loading ? (
          <div className={styles.empty} role="alert">
            <h3>Não deu para carregar os produtos.</h3>
            <p>{error}</p>
            <button type="button" className={styles.heroButton} onClick={() => setRetry((value) => value + 1)}>Tentar de novo</button>
          </div>
        ) : loading ? (
          <div className={styles.grid} aria-hidden="true">
            {[1, 2, 3].map((item) => (
              <div
                className={styles.skeletonCard}
                key={item}
              >
                <div className={styles.skeletonCover} />
                <div className={styles.skeletonLine} />
                <div
                  className={styles.skeletonLineSmall}
                />
              </div>
            ))}
          </div>
        ) : products.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyLogo}>
              <div
                className={homeStyles.logoMark}
                aria-hidden="true"
              >
                <span>T</span>
                <span>Z</span>
              </div>
            </div>

            <h3>{filtering ? "Nada encontrado com esses filtros." : "Nenhum produto disponível ainda."}</h3>
            <p>{filtering
              ? "Tente outro termo de busca ou limpe os filtros."
              : "Quando novos produtos forem publicados, eles aparecerão aqui."}</p>
            {filtering ? (
              <button type="button" className={styles.heroButton}
                onClick={() => { setQ(""); updateParams({ q: "", category: "", favorites: "" }); }}>
                Limpar filtros
              </button>
            ) : (
              <Link href="/producer" className={styles.heroButton}>Publicar produto →</Link>
            )}
          </div>
        ) : (
          <div className={styles.grid}>
            {products.map((product) => {
              const description =
                product.shortDescription ||
                product.description ||
                "Produto digital disponível na TZ Store.";

              const price =
                product.offers?.[0]?.price;

              return (
                <article
                  className={styles.card}
                  key={product.id}
                >
                  <div className={styles.cover}>
                    {product.coverUrl ? (
                      <Image
                        src={product.coverUrl}
                        alt={`Capa de ${product.name}`}
                        fill
                        sizes="(max-width: 640px) 100vw, 400px"
                        className={styles.coverImage}
                      />
                    ) : (
                      <span>{{ FILE: "Arquivo digital", COURSE: "Curso", CONTENT: "Conteúdo digital", COMMUNITY: "Comunidade" }[product.type ?? ""] || "Produto digital"}</span>
                    )}
                  </div>

                  <div className={styles.cardBody}>
                    <div className={styles.badges}>
                      {product.category && (
                        <span>
                          {product.category}
                        </span>
                      )}

                      <span>Digital</span>
                    </div>

                    <h3>{product.name}</h3>

                    <RatingStars average={product.rating?.average} count={product.rating?.count} />

                    <p>{description}</p>

                    <div className={styles.cardFooter}>
                      <strong>
                        {typeof price === "number"
                          ? `R$ ${(price / 100)
                              .toFixed(2)
                              .replace(".", ",")}`
                          : "Preço na página do produto"}
                      </strong>

                      <FavoriteButton
                        productId={product.id}
                        productName={product.name}
                        favorite={favoriteIds.has(product.id)}
                        onChange={(favorite) => setFavoriteIds((current) => {
                          const next = new Set(current);
                          if (favorite) next.add(product.id); else next.delete(product.id);
                          return next;
                        })}
                      />

                      <Link
                        href={`/product/${encodeURIComponent(
                          product.slug,
                        )}`}
                        className={styles.productButton}
                        aria-label={`Ver produto: ${product.name}`}
                      >
                        Ver produto
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
        {pages > 1 && !loading && !error && (
          <nav className={styles.pagination} aria-label="Páginas de produtos">
            <button type="button" disabled={page <= 1}
              onClick={() => updateParams({ page: String(page - 1) })}>← Anterior</button>
            <span>Página {page} de {pages}</span>
            <button type="button" disabled={page >= pages}
              onClick={() => updateParams({ page: String(page + 1) })}>Próxima →</button>
          </nav>
        )}
      </section>
    </main>
  );
}

export default function MarketplacePage() {
  return (
    <Suspense fallback={null}>
      <MarketplaceContent />
    </Suspense>
  );
}
