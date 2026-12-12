import Link from "next/link";
import { PublicHeader } from "./SiteShell";
import styles from "./LegalPage.module.css";

/**
 * Página legal legível (termos/privacidade/cookies).
 * A versão exibida deve acompanhar LEGAL_VERSIONS da API
 * (apps/api/src/common/legal.ts): é ela que fica registrada
 * no aceite de cada usuário.
 */
export const LEGAL_VERSION = "2026-12-12.v1";

export type LegalSection = { title: string; paragraphs: string[] };

export default function LegalPage({
  title,
  intro,
  sections,
}: {
  title: string;
  intro: string;
  sections: LegalSection[];
}) {
  return (
    <div className={styles.page}>
      <PublicHeader />
      <main className={styles.container}>
        <p className={styles.eyebrow}>TZ Store · documentos legais</p>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.version}>
          Versão {LEGAL_VERSION} · vigente desde 12 de dezembro de 2026
        </p>
        <p className={styles.intro}>{intro}</p>
        {sections.map((section) => (
          <section key={section.title} className={styles.section}>
            <h2>{section.title}</h2>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph.slice(0, 48)}>{paragraph}</p>
            ))}
          </section>
        ))}
        <nav className={styles.links} aria-label="Outros documentos legais">
          <Link href="/termos">Termos de Uso</Link>
          <Link href="/privacidade">Política de Privacidade</Link>
          <Link href="/cookies">Política de Cookies</Link>
        </nav>
      </main>
      <footer className={styles.footer}>
        <span>© 2026 TZ Store. Todos os direitos reservados.</span>
        <span>
          <Link href="/termos">Termos</Link> ·{" "}
          <Link href="/privacidade">Privacidade</Link> ·{" "}
          <Link href="/cookies">Cookies</Link>
        </span>
      </footer>
    </div>
  );
}
