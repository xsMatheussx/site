import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PublicHeader } from "../../components/SiteShell";
import { RatingStars } from "../../components/FavoriteButton";
import FollowProducerButton from "../../components/FollowProducerButton";
import { apiUrl } from "../../../lib/site";
import styles from "./ProducerPublic.module.css";

type ProducerProduct = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  category?: string | null;
  coverUrl?: string | null;
  type?: string | null;
  offers?: Array<{ price?: number }>;
  rating?: { average: number | null; count: number };
};

type Producer = {
  id: string;
  name: string;
  bio?: string | null;
  avatarUrl?: string | null;
  memberSince?: string;
  rating?: { average: number | null; count: number };
  productsCount?: number;
  followersCount?: number;
  following?: boolean;
  isSelf?: boolean;
  products?: ProducerProduct[];
};

function money(cents?: number) {
  if (typeof cents !== "number") return "Preço na página do produto";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function typeLabel(type?: string | null) {
  switch (type) {
    case "FILE": return "Arquivo digital";
    case "COURSE": return "Curso";
    case "CONTENT": return "Conteúdo digital";
    case "COMMUNITY": return "Comunidade";
    default: return "Produto digital";
  }
}

/** Vitrine pública do produtor: produtos publicados e média geral. */
export default async function ProducerPublicPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let producer: Producer | null = null;
  try {
    const res = await fetch(`${apiUrl}/producers/${encodeURIComponent(id)}/public`, {
      next: { revalidate: 300 },
    });
    if (res.ok) producer = (await res.json()) as Producer;
  } catch {
    producer = null;
  }
  if (!producer) notFound();

  const products = producer.products ?? [];
  const since = producer.memberSince
    ? new Date(producer.memberSince).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })
    : null;

  return (
    <main className={styles.page}>
      <PublicHeader />
      <div className={styles.content}>
        <Link href="/marketplace" className={styles.back}>
          <span aria-hidden="true">←</span> Marketplace
        </Link>

        <section className={styles.hero} aria-labelledby="producer-name">
          {producer.avatarUrl ? (
            <Image
              src={producer.avatarUrl}
              alt={`Foto de ${producer.name}`}
              width={84}
              height={84}
              className={styles.avatar}
            />
          ) : (
            <span className={styles.avatarFallback} aria-hidden="true">
              {producer.name.trim().charAt(0).toUpperCase() || "T"}
            </span>
          )}
          <div className={styles.heroText}>
            <span className={styles.eyebrow}>PRODUTOR NA TZ STORE</span>
            <h1 id="producer-name" className={styles.name}>{producer.name}</h1>
            <RatingStars average={producer.rating?.average} count={producer.rating?.count} />
            {producer.bio ? <p className={styles.bio}>{producer.bio}</p> : null}
            <p className={styles.meta}>
              {products.length} {products.length === 1 ? "produto publicado" : "produtos publicados"}
              {typeof producer.followersCount === "number"
                ? <> · {producer.followersCount} {producer.followersCount === 1 ? "seguidor" : "seguidores"}</>
                : null}
              {since ? <> · na TZ Store desde {since}</> : null}
            </p>
            <FollowProducerButton
              producerId={producer.id}
              producerName={producer.name}
              initialFollowing={producer.following}
              initialFollowersCount={producer.followersCount}
              isSelf={producer.isSelf}
            />
          </div>
        </section>

        <section aria-labelledby="producer-products">
          <h2 id="producer-products">Produtos de {producer.name}</h2>
          {products.length === 0 ? (
            <div className={styles.empty}>
              <strong>Nenhum produto publicado no momento.</strong>
              <p>Quando {producer.name} publicar algo, aparecerá aqui. Veja outros produtos no marketplace.</p>
              <Link href="/marketplace" className={styles.button}>Ver marketplace</Link>
            </div>
          ) : (
            <ul className={styles.grid}>
              {products.map((product) => (
                <li key={product.id}>
                  <article className={styles.card}>
                    {product.coverUrl ? (
                      <Image
                        src={product.coverUrl}
                        alt={`Capa de ${product.name}`}
                        width={640}
                        height={360}
                        className={styles.cover}
                      />
                    ) : null}
                    <div className={styles.badges}>
                      {product.category ? <span>{product.category}</span> : null}
                      <span>{typeLabel(product.type)}</span>
                    </div>
                    <h3>{product.name}</h3>
                    <RatingStars average={product.rating?.average} count={product.rating?.count} />
                    <p>{product.description?.trim() || "Produto digital disponível na TZ Store."}</p>
                    <div className={styles.footer}>
                      <strong className={styles.price}>{money(product.offers?.[0]?.price)}</strong>
                      <Link
                        href={`/product/${encodeURIComponent(product.slug)}`}
                        className={styles.button}
                        aria-label={`Ver produto: ${product.name}`}
                      >
                        Ver produto
                      </Link>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
