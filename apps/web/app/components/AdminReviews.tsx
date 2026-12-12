"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "./Engagement.module.css";
import { useStoredToken } from "./useStoredToken";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";
const REPORTS_PAGE_SIZE = 20;

type Review = {
  id: string;
  rating: number;
  comment?: string | null;
  hiddenAt?: string | null;
  createdAt: string;
  producerReply?: string | null;
  product?: { name?: string; slug?: string };
  user?: { name?: string; email?: string };
  _count?: { reports?: number };
};

type Report = {
  id: string;
  reason: string;
  details?: string | null;
  status: string;
  createdAt: string;
  reporter?: { name?: string; email?: string };
  review?: Review;
};

const REASON_LABELS: Record<string, string> = {
  SPAM: "Spam ou propaganda",
  OFENSA: "Ofensa ou discurso de ódio",
  FALSO: "Informação falsa",
  OUTRO: "Outro motivo",
};

function Stars({ rating }: { rating: number }) {
  return (
    <span className={styles.stars} role="img" aria-label={`${rating} de 5 estrelas`}>
      <span aria-hidden="true">{"★".repeat(rating)}{"☆".repeat(5 - rating)}</span>
    </span>
  );
}

export default function AdminReviews() {
  const token = useStoredToken();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busyId, setBusyId] = useState("");
  const [reportsPage, setReportsPage] = useState(1);
  const [reportsPages, setReportsPages] = useState(1);
  const [reportsTotal, setReportsTotal] = useState(0);
  const [loadingMoreReports, setLoadingMoreReports] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };
    const [reviewsRes, reportsRes] = await Promise.all([
      fetch(`${API}/admin/reviews?limit=50`, { headers }),
      fetch(`${API}/admin/review-reports?page=1&limit=${REPORTS_PAGE_SIZE}`, { headers }),
    ]);
    const reviewsData = await reviewsRes.json().catch(() => null);
    if (!reviewsRes.ok) throw new Error(apiErrorMessage(reviewsRes.status, reviewsData, "Não foi possível carregar as avaliações."));
    setReviews(Array.isArray(reviewsData?.data) ? reviewsData.data : []);
    const reportsData = await reportsRes.json().catch(() => null);
    if (reportsRes.ok) {
      setReports(Array.isArray(reportsData?.data) ? reportsData.data : []);
      setReportsPage(1);
      setReportsPages(reportsData?.meta?.pages ?? 1);
      setReportsTotal(reportsData?.meta?.total ?? (Array.isArray(reportsData?.data) ? reportsData.data.length : 0));
    }
  }, [token]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      fetch(`${API}/admin/reviews?limit=50`, { headers }),
      fetch(`${API}/admin/review-reports?page=1&limit=${REPORTS_PAGE_SIZE}`, { headers }),
    ])
      .then(async ([reviewsRes, reportsRes]) => {
        const reviewsData = await reviewsRes.json().catch(() => null);
        if (!reviewsRes.ok) throw new Error(apiErrorMessage(reviewsRes.status, reviewsData, "Não foi possível carregar as avaliações."));
        const reportsData = await reportsRes.json().catch(() => null);
        return { reviewsData, reportsData, reportsOk: reportsRes.ok };
      })
      .then(({ reviewsData, reportsData, reportsOk }) => {
        if (!active) return;
        setReviews(Array.isArray(reviewsData?.data) ? reviewsData.data : []);
        if (reportsOk) {
          setReports(Array.isArray(reportsData?.data) ? reportsData.data : []);
          setReportsPage(1);
          setReportsPages(reportsData?.meta?.pages ?? 1);
          setReportsTotal(reportsData?.meta?.total ?? (Array.isArray(reportsData?.data) ? reportsData.data.length : 0));
        }
      })
      .catch((e) => { if (active) setError(e?.message || "Não foi possível carregar as avaliações."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);

  async function toggleHidden(review: Review) {
    if (busyId) return;
    setBusyId(review.id);
    setError("");
    setSuccess("");
    try {
      const action = review.hiddenAt ? "unhide" : "hide";
      const response = await fetch(`${API}/admin/reviews/${encodeURIComponent(review.id)}/${action}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiErrorMessage(response.status, data, "Não foi possível moderar a avaliação."));
      await load();
      setSuccess(review.hiddenAt ? "Avaliação mostrada novamente." : "Avaliação ocultada.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível moderar a avaliação.");
    } finally {
      setBusyId("");
    }
  }

  async function resolveReport(report: Report, action: "hide" | "dismiss") {
    if (busyId) return;
    setBusyId(report.id);
    setError("");
    setSuccess("");
    try {
      const response = await fetch(`${API}/admin/review-reports/${encodeURIComponent(report.id)}/resolve`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiErrorMessage(response.status, data, "Não foi possível analisar a denúncia."));
      await load();
      setSuccess(action === "hide" ? "Avaliação ocultada e denúncia resolvida." : "Denúncia arquivada; a avaliação continua pública.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível analisar a denúncia.");
    } finally {
      setBusyId("");
    }
  }

  async function loadMoreReports() {
    if (loadingMoreReports || reportsPage >= reportsPages) return;
    setLoadingMoreReports(true);
    setError("");
    try {
      const response = await fetch(
        `${API}/admin/review-reports?page=${reportsPage + 1}&limit=${REPORTS_PAGE_SIZE}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, data, "Não foi possível carregar mais denúncias."));
      }
      setReports((current) => {
        const seen = new Set(current.map((r) => r.id));
        return [...current, ...(Array.isArray(data?.data) ? data.data.filter((r: Report) => !seen.has(r.id)) : [])];
      });
      setReportsPage(reportsPage + 1);
      setReportsPages(data?.meta?.pages ?? reportsPages);
      setReportsTotal(data?.meta?.total ?? reportsTotal);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível carregar mais denúncias.");
    } finally {
      setLoadingMoreReports(false);
    }
  }

  if (!token) return <div className={styles.empty}>Faça login como administrador para moderar avaliações.</div>;
  if (loading) return <p role="status">Carregando avaliações...</p>;

  return (
    <div className={styles.adminList}>
      {error ? <p role="alert" className={styles.feedback}>{error}</p> : null}
      {success ? <p role="status" className={styles.feedback}>{success}</p> : null}

      <h2>Denúncias aguardando análise ({reportsTotal})</h2>
      {reports.length === 0 ? (
        <div className={styles.empty}>
          <strong>Nenhuma denúncia pendente.</strong>
          <p>Quando alguém denunciar uma avaliação, ela aparecerá aqui para você decidir.</p>
        </div>
      ) : (
        <ul className={styles.reviewList}>
          {reports.map((report) => (
            <li key={report.id}>
              <article className={styles.adminRow}>
                <div className={styles.reviewHead}>
                  <strong>{report.review?.product?.name || "Produto"}</strong>
                  {report.review ? <Stars rating={report.review.rating} /> : null}
                </div>
                {report.review?.comment ? (
                  <p className={styles.reviewComment}>{report.review.comment}</p>
                ) : (
                  <p className={styles.adminMeta}>Avaliação sem comentário.</p>
                )}
                <p className={styles.adminMeta}>
                  Motivo: {REASON_LABELS[report.reason] || report.reason}
                  {report.details ? <> · “{report.details}”</> : null}
                  <br />
                  Denunciada por {report.reporter?.name || "usuário"} ({report.reporter?.email || "sem e-mail"}) em{" "}
                  <time dateTime={report.createdAt}>{new Date(report.createdAt).toLocaleString("pt-BR")}</time>
                  {" "}· avaliação de {report.review?.user?.name || "comprador"} ({report.review?.user?.email || "sem e-mail"})
                </p>
                <div className={styles.actions}>
                  <button
                    type="button" className={styles.favoriteButton} aria-disabled={busyId === report.id}
                    aria-label={`Ocultar avaliação denunciada de ${report.review?.product?.name || "produto"}`}
                    onClick={() => void resolveReport(report, "hide")}
                  >
                    {busyId === report.id ? "Salvando..." : "Ocultar avaliação"}
                  </button>
                  <button
                    type="button" className={styles.favoriteButton} aria-disabled={busyId === report.id}
                    aria-label={`Arquivar denúncia e manter avaliação de ${report.review?.product?.name || "produto"}`}
                    onClick={() => void resolveReport(report, "dismiss")}
                  >
                    Arquivar denúncia
                  </button>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}

      {reportsPage < reportsPages ? (
        <button
          type="button" className={styles.favoriteButton}
          aria-disabled={loadingMoreReports}
          onClick={() => void loadMoreReports()}
        >
          {loadingMoreReports ? "Carregando..." : `Carregar mais denúncias (${reports.length} de ${reportsTotal})`}
        </button>
      ) : null}

      <h2>Todas as avaliações</h2>
      {reviews.length === 0 ? (
        <div className={styles.empty}>
          <strong>Nenhuma avaliação por aqui.</strong>
          <p>Quando compradores avaliarem produtos, as avaliações aparecerão nesta lista para moderação.</p>
        </div>
      ) : (
        <ul className={styles.reviewList}>
          {reviews.map((review) => (
            <li key={review.id}>
              <article className={styles.adminRow}>
                <div className={styles.reviewHead}>
                  <strong>{review.product?.name || "Produto"}</strong>
                  <Stars rating={review.rating} />
                </div>
                {review.comment ? <p className={styles.reviewComment}>{review.comment}</p> : <p className={styles.adminMeta}>Sem comentário.</p>}
                {review.producerReply ? (
                  <p className={styles.adminMeta}>Resposta do produtor: “{review.producerReply}”</p>
                ) : null}
                <p className={styles.adminMeta}>
                  Por {review.user?.name || "comprador"} ({review.user?.email || "sem e-mail"}) ·{" "}
                  <time dateTime={review.createdAt}>{new Date(review.createdAt).toLocaleString("pt-BR")}</time>
                  {review.hiddenAt ? <> · <span className={styles.hiddenBadge}>Oculta</span></> : null}
                  {review._count?.reports ? <> · <span className={styles.hiddenBadge}>{review._count.reports} denúncia(s) aberta(s)</span></> : null}
                </p>
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.favoriteButton}
                    aria-disabled={busyId === review.id}
                    aria-label={`${review.hiddenAt ? "Mostrar novamente" : "Ocultar"} avaliação de ${review.product?.name || "produto"}`}
                    onClick={() => void toggleHidden(review)}
                  >
                    {busyId === review.id ? "Salvando..." : review.hiddenAt ? "Mostrar novamente" : "Ocultar avaliação"}
                  </button>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
