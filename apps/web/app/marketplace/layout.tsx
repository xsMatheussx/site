import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Marketplace",
  description: "Descubra produtos digitais na TZ Store: cursos, ebooks, planilhas e mais.",
  alternates: { canonical: "/marketplace" },
  openGraph: {
    title: "Marketplace — TZ Store",
    description: "Descubra produtos digitais na TZ Store.",
    url: "/marketplace",
    type: "website",
  },
};

export default function MarketplaceLayout({ children }: { children: React.ReactNode }) {
  return children;
}
