"use client";

import Image from "next/image";
import Link from "next/link";
import { ReactNode, useEffect, useRef, useState } from "react";
import styles from "./Storefront.module.css";

export type StoreProduct = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  category?: string | null;
  coverUrl?: string | null;
  type?: string | null;
  platform?: string | null;
  publishedAt?: string | null;
  salesCount?: number;
  producer?: { id: string; name: string } | null;
  offers?: Array<{ id: string; name: string; price: number }>;
  rating?: { average: number | null; count: number };
  keyAvailability?: { platformLabel?: string | null; inStock: boolean } | null;
};

export function brl(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function platformLabel(product: StoreProduct) {
  if (product.keyAvailability?.platformLabel) return product.keyAvailability.platformLabel;
  if (product.type === "GAME_KEY") {
    return product.platform === "MICROSOFT_PC" ? "Key Microsoft · PC" : "Key Steam · PC";
  }
  return null;
}

/** Reveal on scroll; respects prefers-reduced-motion via CSS. */
export function Reveal({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) { setVisible(true); io.disconnect(); } }),
      { threshold: 0.12 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className={`${styles.reveal} ${visible ? styles.revealVisible : ""} ${className}`}>
      {children}
    </div>
  );
}

export function ProductCard({ product, badge }: { product: StoreProduct; badge?: string }) {
  const price = product.offers?.[0]?.price;
  const platform = platformLabel(product);
  const rating = product.rating;
  const outOfStock = product.type === "GAME_KEY" && product.keyAvailability && !product.keyAvailability.inStock;
  return (
    <Link href={`/product/${encodeURIComponent(product.slug)}`} className={styles.card}>
      <span className={styles.cover}>
        {product.coverUrl ? (
          <Image
            src={product.coverUrl}
            alt={`Capa de ${product.name}`}
            fill
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            className={styles.coverImg}
            loading="lazy"
          />
        ) : (
          <span className={styles.coverFallback} aria-hidden="true">
            <span>{product.name.charAt(0).toUpperCase()}</span>
            <small>TZ STORE</small>
          </span>
        )}
        {badge ? <span className={styles.badge}>{badge}</span> : null}
        {outOfStock ? <span className={styles.badgeOut}>Sem estoque</span> : null}
      </span>
      <span className={styles.cardBody}>
        <span className={styles.cardMeta}>
          {product.category || "Produto digital"}
          {platform ? ` · ${platform}` : ""}
        </span>
        <strong className={styles.cardName}>{product.name}</strong>
        {product.producer?.name ? <span className={styles.cardProducer}>por {product.producer.name}</span> : null}
        {rating && rating.count > 0 && rating.average !== null ? (
          <span className={styles.cardRating} aria-label={`Avaliação ${rating.average.toFixed(1)} de 5, ${rating.count} avaliações`}>
            ★ {rating.average.toFixed(1)} <small>({rating.count})</small>
          </span>
        ) : null}
        <span className={styles.cardPrice}>
          {typeof price === "number" ? brl(price) : "Ver oferta"}
        </span>
      </span>
    </Link>
  );
}

export function Section({
  eyebrow, title, href, children, empty,
}: {
  eyebrow: string; title: string; href?: string; children: ReactNode; empty?: string;
}) {
  return (
    <section className={styles.section}>
      <Reveal>
        <div className={styles.sectionHead}>
          <div>
            <span className={styles.eyebrow}>{eyebrow}</span>
            <h2 className={styles.sectionTitle}>{title}</h2>
          </div>
          {href ? <Link href={href} className={styles.sectionLink}>Ver tudo →</Link> : null}
        </div>
        {empty ? <p className={styles.empty}>{empty}</p> : children}
      </Reveal>
    </section>
  );
}

export function Carousel({ children, label }: { children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: number) => ref.current?.scrollBy({ left: dir * 320, behavior: "smooth" });
  return (
    <div className={styles.carouselWrap}>
      <div ref={ref} className={styles.carousel} role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      <div className={styles.carouselBtns}>
        <button type="button" onClick={() => scroll(-1)} aria-label={`Voltar em ${label}`}>←</button>
        <button type="button" onClick={() => scroll(1)} aria-label={`Avançar em ${label}`}>→</button>
      </div>
    </div>
  );
}

export function SkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <div className={styles.grid} aria-hidden="true">
      {Array.from({ length: count }).map((_, i) => (
        <span key={i} className={styles.skeletonCard}><span /><span /><span /></span>
      ))}
    </div>
  );
}
