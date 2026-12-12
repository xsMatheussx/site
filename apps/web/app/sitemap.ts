import type { MetadataRoute } from "next";
import { apiUrl, siteUrl } from "../lib/site";

// Dinâmico: produtos novos entram sem rebuild; se a API estiver fora,
// entrega só as rotas estáticas.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base: MetadataRoute.Sitemap = [
    { url: `${siteUrl}/`, changeFrequency: "daily", priority: 1 },
    { url: `${siteUrl}/marketplace`, changeFrequency: "hourly", priority: 0.9 },
    { url: `${siteUrl}/termos`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${siteUrl}/privacidade`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${siteUrl}/cookies`, changeFrequency: "monthly", priority: 0.3 },
  ];
  try {
    const res = await fetch(`${apiUrl}/products?limit=60`, { cache: 'no-store' });
    if (!res.ok) return base;
    const data = await res.json();
    const products = Array.isArray(data?.data) ? data.data : [];
    const producerIds: string[] = [...new Set<string>(products.map((p: any) => p.producer?.id).filter(Boolean))];
    return [
      ...base,
      ...producerIds.map((id: string) => ({
        url: `${siteUrl}/produtor/${encodeURIComponent(id)}`,
        changeFrequency: "weekly" as const,
        priority: 0.7,
      })),
      ...products.map((p: any) => ({
        url: `${siteUrl}/product/${encodeURIComponent(p.slug)}`,
        lastModified: p.publishedAt ? new Date(p.publishedAt) : undefined,
        changeFrequency: "weekly" as const,
        priority: 0.8,
      })),
    ];
  } catch {
    return base;
  }
}
