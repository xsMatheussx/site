"use client";

type Props = {
  page: number;
  pages: number;
  total: number;
  onPage: (page: number) => void;
  label: string;
};

const buttonStyle = {
  minHeight: 38,
  padding: "0 14px",
  borderRadius: 10,
  border: "1px solid rgba(255,255,255,.16)",
  background: "rgba(255,255,255,.05)",
  color: "inherit",
  font: "inherit",
  fontSize: 13,
  cursor: "pointer",
} as const;

/** Controles de paginação das listagens dos painéis (some com 1 página só). */
export default function PaginationControls({ page, pages, total, onPage, label }: Props) {
  if (pages <= 1) return null;
  return (
    <nav
      aria-label={`Paginação de ${label}`}
      style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", margin: "14px 0 4px" }}
    >
      <button
        type="button"
        style={{ ...buttonStyle, opacity: page <= 1 ? 0.45 : 1 }}
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        ← Anterior
      </button>
      <span style={{ fontSize: 13, opacity: 0.85 }}>
        Página {page} de {pages} · {total} {total === 1 ? "registro" : "registros"}
      </span>
      <button
        type="button"
        style={{ ...buttonStyle, opacity: page >= pages ? 0.45 : 1 }}
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        Próxima →
      </button>
    </nav>
  );
}
