import type { Metadata } from "next";
import { apiUrl, siteUrl } from "../../../lib/site";

type Props = { params: Promise<{ id: string }>; children: React.ReactNode };

async function fetchProducer(id: string) {
  try {
    const res = await fetch(`${apiUrl}/producers/${encodeURIComponent(id)}/public`, {
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** Metadata/OG da vitrine do produtor a partir da API pública. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const producer = await fetchProducer(id);
  if (!producer) {
    return { title: "Produtor", description: "Vitrine de produtor na TZ Store." };
  }
  const description = (
    producer.bio ||
    `Produtos digitais de ${producer.name} na TZ Store${producer.rating?.count ? `, com nota média ${String(producer.rating.average).replace(".", ",")} em ${producer.rating.count} avaliações` : ""}.`
  ).slice(0, 200);
  const canonical = `/produtor/${encodeURIComponent(producer.id)}`;
  return {
    title: producer.name,
    description,
    alternates: { canonical },
    openGraph: {
      title: `${producer.name} — TZ Store`,
      description,
      url: canonical,
      type: "profile",
      ...(producer.avatarUrl ? { images: [{ url: producer.avatarUrl, alt: producer.name }] } : {}),
    },
    twitter: { card: producer.avatarUrl ? "summary_large_image" : "summary", title: producer.name, description },
  };
}

export default async function ProducerPublicLayout({ params, children }: Props) {
  const { id } = await params;
  const producer = await fetchProducer(id);
  const jsonLd = producer
    ? {
        "@context": "https://schema.org",
        "@type": "ProfilePage",
        url: `${siteUrl}/produtor/${encodeURIComponent(producer.id)}`,
        mainEntity: {
          "@type": "Person",
          name: producer.name,
          ...(producer.bio ? { description: producer.bio } : {}),
          ...(producer.avatarUrl ? { image: producer.avatarUrl } : {}),
          ...(producer.rating?.count
            ? {
                aggregateRating: {
                  "@type": "AggregateRating",
                  ratingValue: producer.rating.average,
                  reviewCount: producer.rating.count,
                },
              }
            : {}),
        },
      }
    : null;
  return (
    <>
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      )}
      {children}
    </>
  );
}
