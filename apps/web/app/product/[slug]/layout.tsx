import type { Metadata } from "next";
import { apiUrl, siteUrl } from "../../../lib/site";

type Props = { params: Promise<{ slug: string }>; children: React.ReactNode };

/** Metadata/OG por produto a partir da API pública; fallback genérico se falhar. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  try {
    const res = await fetch(`${apiUrl}/products/public/${encodeURIComponent(slug)}`, {
      next: { revalidate: 300 },
    });
    if (!res.ok) throw new Error("not found");
    const p = await res.json();
    const description = (p.description || "Produto digital na TZ Store.").slice(0, 200);
    const price = p.offers?.[0]?.price;
    return {
      title: p.name,
      description,
      alternates: { canonical: `/product/${encodeURIComponent(p.slug)}` },
      openGraph: {
        title: `${p.name} — TZ Store`,
        description,
        url: `/product/${encodeURIComponent(p.slug)}`,
        type: "website",
        ...(p.coverUrl ? { images: [{ url: p.coverUrl, alt: p.name }] } : {}),
      },
      twitter: { card: p.coverUrl ? "summary_large_image" : "summary", title: p.name, description },
      ...(typeof price === "number"
        ? { other: { "product:price:amount": (price / 100).toFixed(2), "product:price:currency": "BRL" } }
        : {}),
    };
  } catch {
    return { title: "Produto", description: "Produto digital na TZ Store." };
  }
}

export default async function ProductLayout({ params, children }: Props) {
  const { slug } = await params;
  let jsonLd: object | null = null;
  try {
    const res = await fetch(`${apiUrl}/products/public/${encodeURIComponent(slug)}`, {
      next: { revalidate: 300 },
    });
    if (res.ok) {
      const p = await res.json();
      const price = p.offers?.[0]?.price;
      jsonLd = {
        "@context": "https://schema.org",
        "@type": "Product",
        name: p.name,
        description: p.description || undefined,
        category: p.category || undefined,
        ...(p.coverUrl ? { image: p.coverUrl } : {}),
        url: `${siteUrl}/product/${encodeURIComponent(p.slug)}`,
        ...(typeof price === "number"
          ? { offers: { "@type": "Offer", priceCurrency: "BRL", price: (price / 100).toFixed(2), availability: "https://schema.org/InStock" } }
          : {}),
      };
    }
  } catch { /* sem JSON-LD se a API estiver fora */ }
  return (
    <>
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      )}
      {children}
    </>
  );
}
