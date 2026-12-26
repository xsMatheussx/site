"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { PublicHeader } from "./components/SiteShell";
import {
  Carousel, ProductCard, Reveal, Section, SkeletonCards, StoreProduct, brl,
} from "./components/storefront";
import styles from "./StorefrontHome.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Storefront = {
  featured: StoreProduct[];
  bestSellers: StoreProduct[];
  newReleases: StoreProduct[];
  recommended: StoreProduct[];
  categories: Array<{ name: string; count: number }>;
  affiliateOpportunities: Array<{
    id: string; commissionType: string; commissionValue: number; approvalMode: string;
    product: StoreProduct;
  }>;
  featuredProducers: Array<{
    id: string; name: string; productsCount: number; salesCount: number;
  }>;
};

const EMPTY: Storefront = {
  featured: [], bestSellers: [], newReleases: [], recommended: [],
  categories: [], affiliateOpportunities: [], featuredProducers: [],
};

export default function Home() {
  const [data, setData] = useState<Storefront | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(`${API}/products/storefront`)
      .then(async (res) => {
        if (!res.ok) throw new Error("storefront");
        return res.json();
      })
      .then((json) => { if (active) setData({ ...EMPTY, ...json }); })
      .catch(() => { if (active) { setData(EMPTY); setError(true); } });
    return () => { active = false; };
  }, []);

  const hero = data?.featured?.[0] || data?.newReleases?.[0] || null;
  const loading = data === null;

  return (
    <div className={styles.page}>
      <PublicHeader />
      <main>
        <section className={styles.hero}>
          <div className={styles.stars} aria-hidden="true" />
          {hero?.coverUrl ? (
            <Image
              src={hero.coverUrl} alt="" fill priority sizes="100vw"
              className={styles.heroArt}
            />
          ) : null}
          <div className={styles.heroShade} aria-hidden="true" />
          <div className={styles.heroInner}>
            <Reveal>
              <span className={styles.heroEyebrow}>TZ STORE · JOGOS E PRODUTOS DIGITAIS</span>
              <h1 className={styles.heroTitle}>
                Jogue mais.<br /><em>Pague menos.</em>
              </h1>
              <p className={styles.heroSub}>
                Keys e produtos digitais com entrega após a confirmação do pagamento,
                checkout seguro e o Zed pra te ajudar a achar o próximo jogo.
              </p>
              <div className={styles.heroCtas}>
                <Link href="/marketplace" className={styles.ctaPrimary}>Explorar produtos</Link>
                <Link href="/register" className={styles.ctaGhost}>Criar conta</Link>
              </div>
              {hero ? (
                <Link href={`/product/${encodeURIComponent(hero.slug)}`} className={styles.heroProduct}>
                  <span>Em destaque</span>
                  <strong>{hero.name}</strong>
                  {typeof hero.offers?.[0]?.price === "number" ? (
                    <b>{brl(hero.offers[0].price)}</b>
                  ) : null}
                </Link>
              ) : null}
            </Reveal>
            <div className={styles.heroZed} aria-hidden="true">
              <Image src="/zed-wave.png" alt="" width={300} height={345} priority />
            </div>
          </div>
        </section>

        <div className={styles.marquee} aria-hidden="true">
          <div className={styles.marqueeTrack}>
            {[0, 1].map((copy) => (
              <span key={copy}>
                KEYS STEAM&nbsp;·&nbsp;ENTREGA DIGITAL&nbsp;·&nbsp;CHECKOUT SEGURO&nbsp;·&nbsp;
                AFILIADOS&nbsp;·&nbsp;PRODUTORES&nbsp;·&nbsp;TZ STORE&nbsp;·&nbsp;
              </span>
            ))}
          </div>
        </div>

        {error ? (
          <p className={styles.apiError} role="status">
            Não foi possível carregar o catálogo agora. <Link href="/marketplace">Abrir o marketplace</Link>
          </p>
        ) : null}

        <Section eyebrow="Coleção" title="Em destaque" href="/marketplace"
          empty={!loading && !data?.featured.length ? "Nenhum produto publicado ainda. Assim que os produtores publicarem, eles aparecem aqui." : undefined}>
          {loading ? <SkeletonCards /> : (
            <Carousel label="Produtos em destaque">
              {data?.featured.map((p) => <ProductCard key={p.id} product={p} badge="Destaque" />)}
            </Carousel>
          )}
        </Section>

        {data && data.categories.length > 0 ? (
          <Section eyebrow="Navegue" title="Categorias" href="/marketplace">
            <div className={styles.categoryGrid}>
              {data.categories.map((c) => (
                <Link key={c.name} href={`/marketplace?category=${encodeURIComponent(c.name)}`} className={styles.categoryCard}>
                  <strong>{c.name}</strong>
                  <span>{c.count} {c.count === 1 ? "produto" : "produtos"}</span>
                </Link>
              ))}
            </div>
          </Section>
        ) : null}

        <Section eyebrow="Novidades" title="Lançamentos recentes" href="/marketplace"
          empty={!loading && !data?.newReleases.length ? "Nenhum lançamento publicado por enquanto." : undefined}>
          {loading ? <SkeletonCards /> : (
            <div className={styles.grid}>
              {data?.newReleases.slice(0, 8).map((p) => <ProductCard key={p.id} product={p} badge="Novo" />)}
            </div>
          )}
        </Section>

        {data && data.bestSellers.length > 0 ? (
          <Section eyebrow="Prova real" title="Mais vendidos" href="/marketplace">
            <Carousel label="Mais vendidos">
              {data.bestSellers.map((p, i) => (
                <ProductCard key={p.id} product={p} badge={`#${i + 1} em vendas`} />
              ))}
            </Carousel>
          </Section>
        ) : null}

        {data && data.recommended.length > 0 ? (
          <Section eyebrow="Bem avaliados" title="Recomendados" href="/marketplace?sort=rating_desc">
            <div className={styles.grid}>
              {data.recommended.slice(0, 8).map((p) => <ProductCard key={p.id} product={p} />)}
            </div>
          </Section>
        ) : null}

        <Section eyebrow="Para produtores" title="Venda na TZ Store">
          <div className={styles.splitGrid}>
            <Reveal>
              <article className={styles.splitCard}>
                <span className={styles.splitEyebrow}>PRODUTOR</span>
                <h3>Produtos, keys, afiliados e payouts num painel só.</h3>
                <p>Organização própria, planos configuráveis, estoque de keys criptografado e dashboards com dados reais das tuas vendas.</p>
                <Link href="/producer" className={styles.ctaPrimary}>Começar a vender</Link>
                <Link href="/plans" className={styles.splitLink}>Ver planos →</Link>
              </article>
            </Reveal>
            <Reveal>
              <article className={styles.splitCard}>
                <span className={styles.splitEyebrow}>AFILIADO</span>
                <h3>Promove, compartilha o link e acompanha a comissão.</h3>
                <p>Cliques, conversões e saldo em tempo real, com programa de afiliados por produto.</p>
                <Link href="/affiliate" className={styles.ctaGhost}>Área do afiliado</Link>
              </article>
            </Reveal>
          </div>
          {data && data.affiliateOpportunities.length > 0 ? (
            <div className={styles.oppList}>
              {data.affiliateOpportunities.slice(0, 6).map((opp) => (
                <Link key={opp.id} href={`/product/${encodeURIComponent(opp.product.slug)}`} className={styles.oppCard}>
                  <span>
                    <strong>{opp.product.name}</strong>
                    <small>{opp.product.category || "Produto digital"}</small>
                  </span>
                  <b>
                    {opp.commissionType === "PERCENT"
                      ? `${opp.commissionValue}% de comissão`
                      : `${brl(opp.commissionValue)} de comissão`}
                  </b>
                </Link>
              ))}
            </div>
          ) : (
            <p className={styles.emptyNote}>Nenhum programa de afiliados aberto no momento.</p>
          )}
        </Section>

        {data && data.featuredProducers.length > 0 ? (
          <Section eyebrow="Comunidade" title="Produtores em destaque">
            <div className={styles.producerGrid}>
              {data.featuredProducers.map((producer) => (
                <Link key={producer.id} href={`/produtor/${encodeURIComponent(producer.id)}`} className={styles.producerCard}>
                  <span className={styles.producerInitial} aria-hidden="true">
                    {producer.name.charAt(0).toUpperCase()}
                  </span>
                  <strong>{producer.name}</strong>
                  <small>
                    {producer.productsCount} {producer.productsCount === 1 ? "produto" : "produtos"}
                    {producer.salesCount > 0 ? ` · ${producer.salesCount} ${producer.salesCount === 1 ? "venda" : "vendas"}` : ""}
                  </small>
                </Link>
              ))}
            </div>
          </Section>
        ) : null}

        <section className={styles.finalCta}>
          <Reveal>
            <span className={styles.heroEyebrow}>TZ STORE</span>
            <h2>Teu próximo jogo<br /><em>tá aqui.</em></h2>
            <Link href="/marketplace" className={styles.ctaPrimary}>Explorar agora</Link>
          </Reveal>
        </section>
      </main>
      <footer className={styles.footer}>
        <span>© {new Date().getFullYear()} TZ Store</span>
        <nav aria-label="Rodapé">
          <Link href="/marketplace">Explorar</Link>
          <Link href="/plans">Planos</Link>
          <Link href="/termos">Termos</Link>
          <Link href="/privacidade">Privacidade</Link>
          <Link href="/cookies">Cookies</Link>
        </nav>
      </footer>
    </div>
  );
}
