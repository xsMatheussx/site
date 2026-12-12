/** URL pública do site (SEO/OG/sitemap). Defina NEXT_PUBLIC_SITE_URL em produção. */
export const siteUrl = (
  process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"
).replace(/\/$/, "");

export const apiUrl = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1"
).replace(/\/$/, "");
