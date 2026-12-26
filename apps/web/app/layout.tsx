import type { Metadata, Viewport } from "next";
import { siteUrl } from "../lib/site";
import ApiSessionInstaller from "./components/ApiSessionInstaller";
import CookieConsent from "./components/CookieConsent";
import ZedAssistant from "./components/ZedAssistant";
import "./globals.css";

import "./tz-design-system.css";
import "./tz-experience.css";
import "./tz-premium-v7.css";
import "./tz-final-polish.css";
// Camada mobile aditiva (só @media max-width: 640px); desktop intacto.
import "./tz-mobile.css";
// Acessibilidade aditiva (foco visível/reduced-motion); desktop intacto.
import "./tz-a11y.css";
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: "TZ Store", template: "%s — TZ Store" },
  description: "Keys de jogos e produtos digitais com entrega digital, checkout seguro e área para produtores e afiliados.",
  applicationName: "TZ Store",
  openGraph: {
    siteName: "TZ Store",
    locale: "pt_BR",
    type: "website",
    title: "TZ Store",
    description: "Keys de jogos e produtos digitais com entrega digital, checkout seguro e área para produtores e afiliados.",
    images: [{ url: "/tz-logo.svg", alt: "TZ Store" }],
  },
  twitter: {
    card: "summary",
    title: "TZ Store",
    description: "Keys de jogos e produtos digitais com entrega digital, checkout seguro e área para produtores e afiliados.",
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Permite usar as safe-areas do iPhone (notch/home indicator).
  viewportFit: "cover",
  themeColor: "#050505",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <body>
        <a href="#conteudo" className="tz-skip-link">Pular para o conteúdo</a>
        <ApiSessionInstaller />
        <div id="conteudo" tabIndex={-1}>{children}</div>
        <CookieConsent />
        <ZedAssistant />
      </body>
    </html>
  );
}
