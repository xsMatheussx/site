"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./Engagement.module.css";
import { RatingStars } from "./FavoriteButton";
import { useStoredToken } from "./useStoredToken";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";
const PAGE_SIZE = 10;

type Review = {
  id: string;
  rating: number;
  comment?: string | null;
  createdAt: string;
  updatedAt?: string;
  producerReply?: string | null;
  producerReplyAt?: string | null;
  helpfulCount?: number;
  helpfulByMe?: boolean;
  isMine?: boolean;
  user?: { name?: string };
};
type Summary = { average: number | null; count: number };
type MyReview = { id: string; rating: number; comment?: string | null; hiddenAt?: string | null } | null;

const REPORT_REASONS = [
  { value: "SPAM", label: "Spam ou propaganda" },
  { value: "OFENSA", label: "Ofensa ou discurso de ódio" },
  { value: "FALSO", label: "Informação falsa" },
  { value: "OUTRO", label: "Outro motivo" },
] as const;

function Stars({ rating }: { rating: number }) {
  return (
    <span className={styles.stars} role="img" aria-label={`${rating} de 5 estrelas`}>
      <span aria-hidden="true">{"★".repeat(rating)}{"☆".repeat(5 - rating)}</span>
    </span>
  );
}

function StarPicker({ rating, onChange, label }: { rating: number; onChange: (v: number) => void; label: string }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  function onKeyDown(event: React.KeyboardEvent) {
    let next: number | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(5, rating + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(1, rating - 1);
    else if (event.key === "Home") next = 1;
    else if (event.key === "End") next = 5;
    if (next !== null) {
      event.preventDefault();
      onChange(next);
      refs.current[next - 1]?.focus();
    }
  }
  return (
    <div className={styles.starPicker} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
      {[1, 2, 3, 4, 5].map((value) => (
        <button
          key={value}
          ref={(el) => { refs.current[value - 1] = el; }}
          type="button"
          role="radio"
          aria-checked={rating === value}
          aria-label={`${value} ${value === 1 ? "estrela" : "estrelas"}`}
          tabIndex={rating === value ? 0 : -1}
          className={styles.starButton}
          onClick={() => onChange(value)}
        >
          <span aria-hidden="true">{value <= rating ? "★" : "☆"}</span>
        </button>
      ))}
    </div>
  );
}

export default function ProductReviews({ productId }: { productId: string }) {
  const token = useStoredToken();
  const [reviews, setReviews] = useState<Review[]>([]);
  const [summary, setSummary] = useState<Summary>({ average: null, count: 0 });
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [canReview, setCanReview] = useState(false);
  const [isProducer, setIsProducer] = useState(false);
  const [myReview, setMyReview] = useState<MyReview>(null);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [replyOpen, setReplyOpen] = useState<string>("");
  const [reportOpen, setReportOpen] = useState<string>("");
  const [reportReason, setReportReason] = useState<string>("OUTRO");
  const [reportDetails, setReportDetails] = useState("");
  const [reportedIds, setReportedIds] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<"recent" | "helpful">("recent");
  const [helpfulBusy, setHelpfulBusy] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const statusRef = useRef<HTMLParagraphElement>(null);

  const fetchPage = useCallback(async (targetPage: number, targetSort: "recent" | "helpful" = sort) => {
    const response = await fetch(
      `${API}/products/${encodeURIComponent(productId)}/reviews?page=${targetPage}&limit=${PAGE_SIZE}&sort=${targetSort}`,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    );
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(apiErrorMessage(response.status, data, "Não foi possível carregar as avaliações."));
    return data;
  }, [productId, sort, token]);

  const load = useCallback(async () => {
    const data = await fetchPage(1);
    setReviews(Array.isArray(data?.data) ? data.data : []);
    setPage(1);
    setPages(data?.meta?.pages ?? 1);
    if (data?.summary) setSummary(data.summary);
  }, [fetchPage]);

  const loadStatus = useCallback(async () => {
    if (!token) return;
    const response = await fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = response.ok ? await response.json().catch(() => null) : null;
    if (!data) return;
    setCanReview(Boolean(data.canReview));
    setIsProducer(Boolean(data.isProducer));
    setMyReview(data.myReview ?? null);
  }, [productId, token]);

  useEffect(() => {
    let active = true;
    fetchPage(1)
      .then((data) => {
        if (!active) return;
        setReviews(Array.isArray(data?.data) ? data.data : []);
        setPage(1);
        setPages(data?.meta?.pages ?? 1);
        if (data?.summary) setSummary(data.summary);
      })
      .catch((e) => { if (active) setError(e?.message || "Não foi possível carregar as avaliações."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [fetchPage]);

  useEffect(() => {
    if (!token) return;
    let active = true;
    fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setCanReview(Boolean(data.canReview));
        setIsProducer(Boolean(data.isProducer));
        setMyReview(data.myReview ?? null);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [productId, token]);

  async function loadMore() {
    if (loadingMore || page >= pages) return;
    setLoadingMore(true);
    setError("");
    try {
      const data = await fetchPage(page + 1);
      setReviews((current) => {
        const seen = new Set(current.map((r) => r.id));
        return [...current, ...(Array.isArray(data?.data) ? data.data.filter((r: Review) => !seen.has(r.id)) : [])];
      });
      setPage(page + 1);
      setPages(data?.meta?.pages ?? pages);
      if (data?.summary) setSummary(data.summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível carregar mais avaliações.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function act(fn: () => Promise<Response>, fallback: string) {
    setSending(true);
    setError("");
    setSuccess("");
    try {
      const response = await fn();
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(apiErrorMessage(response.status, data, fallback));
      return data;
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
      return null;
    } finally {
      setSending(false);
    }
  }

  function announce(message: string) {
    setSuccess(message);
    requestAnimationFrame(() => statusRef.current?.focus());
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const data = await act(
      () => fetch(`${API}/products/${encodeURIComponent(productId)}/reviews`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ rating, comment: comment.trim() || undefined }),
      }),
      "Não foi possível enviar a avaliação.",
    );
    if (!data) return;
    setComment("");
    await Promise.all([load(), loadStatus()]);
    announce("Avaliação publicada. Obrigado por compartilhar sua experiência!");
  }

  async function submitEdit(event: React.FormEvent) {
    event.preventDefault();
    const data = await act(
      () => fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/me`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ rating, comment: comment.trim() || undefined }),
      }),
      "Não foi possível salvar a avaliação.",
    );
    if (!data) return;
    setEditing(false);
    await Promise.all([load(), loadStatus()]);
    announce("Avaliação atualizada.");
  }

  async function deleteMine() {
    const data = await act(
      () => fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/me`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      "Não foi possível excluir a avaliação.",
    );
    if (!data) return;
    setConfirmDelete(false);
    setEditing(false);
    await Promise.all([load(), loadStatus()]);
    announce("Avaliação excluída. Você pode avaliar de novo quando quiser.");
  }

  async function submitReply(review: Review) {
    const reply = (replyDrafts[review.id] ?? "").trim();
    if (!reply) { setError("Escreva uma resposta antes de publicar."); return; }
    const data = await act(
      () => fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/${encodeURIComponent(review.id)}/reply`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ reply }),
      }),
      "Não foi possível publicar a resposta.",
    );
    if (!data) return;
    setReplyOpen("");
    await load();
    announce("Resposta publicada.");
  }

  async function deleteReply(review: Review) {
    const data = await act(
      () => fetch(`${API}/products/${encodeURIComponent(productId)}/reviews/${encodeURIComponent(review.id)}/reply`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
      "Não foi possível remover a resposta.",
    );
    if (!data) return;
    await load();
    announce("Resposta removida.");
  }

  async function submitReport(review: Review) {
    const data = await act(
      () => fetch(`${API}/reviews/${encodeURIComponent(review.id)}/report`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reportReason, details: reportDetails.trim() || undefined }),
      }),
      "Não foi possível enviar a denúncia.",
    );
    if (!data) return;
    setReportedIds((current) => new Set(current).add(review.id));
    setReportOpen("");
    setReportDetails("");
    announce("Denúncia enviada. Nossa equipe vai analisar esta avaliação.");
  }

  function changeSort(next: "recent" | "helpful") {
    // O efeito de carga recarrega a primeira página na nova ordem.
    setError("");
    setSort(next);
  }

  async function toggleHelpful(review: Review) {
    if (!token || helpfulBusy) return;
    setHelpfulBusy(review.id);
    setError("");
    try {
      const response = await fetch(`${API}/reviews/${encodeURIComponent(review.id)}/helpful`, {
        method: review.helpfulByMe ? "DELETE" : "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: review.helpfulByMe ? undefined : "{}",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, data, "Não foi possível registrar seu voto."));
      }
      setReviews((current) => current.map((r) => (
        r.id === review.id
          ? { ...r, helpfulByMe: Boolean(data.helpful), helpfulCount: data.helpfulCount ?? r.helpfulCount }
          : r
      )));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível registrar seu voto.");
    } finally {
      setHelpfulBusy("");
    }
  }

  const alreadyReviewed = Boolean(myReview);

  return (
    <div className={styles.reviews}>
      <RatingStars average={summary.average} count={summary.count} />
      {summary.count > 1 ? (
        <label className={styles.adminMeta}>
          Ordenar avaliações{" "}
          <select
            className={styles.select}
            value={sort}
            aria-label="Ordenar avaliações"
            onChange={(e) => changeSort(e.target.value as "recent" | "helpful")}
          >
            <option value="recent">Mais recentes</option>
            <option value="helpful">Mais úteis</option>
          </select>
        </label>
      ) : null}
      {loading ? (
        <p role="status">Carregando avaliações...</p>
      ) : reviews.length === 0 ? (
        <div className={styles.empty}>
          <strong>Ainda não há avaliações.</strong>
          <p>Quem comprar este produto poderá contar aqui como foi a experiência.</p>
        </div>
      ) : (
        <ul className={styles.reviewList}>
          {reviews.map((review) => {
            const mine = myReview?.id === review.id;
            const edited = review.updatedAt && review.updatedAt !== review.createdAt;
            return (
              <li key={review.id}>
                <article className={styles.reviewCard}>
                  <div className={styles.reviewHead}>
                    <strong>{review.user?.name || "Comprador verificado"}{mine ? " (você)" : ""}</strong>
                    <Stars rating={review.rating} />
                  </div>
                  {review.comment ? <p className={styles.reviewComment}>{review.comment}</p> : null}
                  <p className={styles.adminMeta}>
                    Compra verificada ·{" "}
                    <time dateTime={review.createdAt}>{new Date(review.createdAt).toLocaleDateString("pt-BR")}</time>
                    {edited ? " · editada" : ""}
                  </p>

                  {review.producerReply ? (
                    <div className={styles.producerReply}>
                      <strong>Resposta do produtor</strong>
                      <p className={styles.reviewComment}>{review.producerReply}</p>
                      {review.producerReplyAt ? (
                        <p className={styles.adminMeta}>
                          <time dateTime={review.producerReplyAt}>
                            {new Date(review.producerReplyAt).toLocaleDateString("pt-BR")}
                          </time>
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  <div className={styles.actions}>
                    {mine && !editing ? (
                      <>
                        <button
                          type="button" className={styles.favoriteButton} aria-disabled={sending}
                          onClick={() => { setRating(review.rating); setComment(review.comment ?? ""); setEditing(true); setConfirmDelete(false); }}
                        >
                          Editar minha avaliação
                        </button>
                        {confirmDelete ? (
                          <>
                            <span>Excluir de vez?</span>
                            <button type="button" className={styles.favoriteButton} aria-disabled={sending} onClick={() => void deleteMine()}>
                              Sim, excluir
                            </button>
                            <button type="button" className={styles.favoriteButton} onClick={() => setConfirmDelete(false)}>
                              Cancelar
                            </button>
                          </>
                        ) : (
                          <button type="button" className={styles.favoriteButton} aria-disabled={sending} onClick={() => setConfirmDelete(true)}>
                            Excluir minha avaliação
                          </button>
                        )}
                      </>
                    ) : null}

                    {isProducer && replyOpen !== review.id ? (
                      <>
                        <button
                          type="button" className={styles.favoriteButton} aria-disabled={sending}
                          aria-label={`${review.producerReply ? "Editar resposta" : "Responder"} à avaliação de ${review.user?.name || "comprador"}`}
                          onClick={() => {
                            setReplyDrafts((d) => ({ ...d, [review.id]: review.producerReply ?? "" }));
                            setReplyOpen(review.id);
                          }}
                        >
                          {review.producerReply ? "Editar resposta" : "Responder"}
                        </button>
                        {review.producerReply ? (
                          <button type="button" className={styles.favoriteButton} aria-disabled={sending} onClick={() => void deleteReply(review)}>
                            Remover resposta
                          </button>
                        ) : null}
                      </>
                    ) : null}

                    {token && !mine ? (
                      <button
                        type="button" className={styles.favoriteButton}
                        aria-pressed={Boolean(review.helpfulByMe)}
                        aria-disabled={helpfulBusy === review.id}
                        aria-label={`Marcar avaliação de ${review.user?.name || "comprador"} como útil`}
                        onClick={() => void toggleHelpful(review)}
                      >
                        <span aria-hidden="true">👍</span> Útil ({review.helpfulCount ?? 0})
                      </button>
                    ) : (
                      <span className={styles.adminMeta}>👍 Útil ({review.helpfulCount ?? 0})</span>
                    )}

                    {token && !mine ? (
                      reportedIds.has(review.id) ? (
                        <span className={styles.adminMeta}>Denúncia enviada, em análise.</span>
                      ) : (
                        <button
                          type="button" className={styles.favoriteButton} aria-disabled={sending}
                          aria-expanded={reportOpen === review.id}
                          aria-label={`Denunciar avaliação de ${review.user?.name || "comprador"}`}
                          onClick={() => setReportOpen(reportOpen === review.id ? "" : review.id)}
                        >
                          Denunciar
                        </button>
                      )
                    ) : null}
                  </div>

                  {isProducer && replyOpen === review.id ? (
                    <form
                      className={styles.form}
                      onSubmit={(e) => { e.preventDefault(); void submitReply(review); }}
                    >
                      <label>
                        Sua resposta pública
                        <textarea
                          className={styles.textarea}
                          value={replyDrafts[review.id] ?? ""}
                          maxLength={1000}
                          onChange={(e) => setReplyDrafts((d) => ({ ...d, [review.id]: e.target.value }))}
                          placeholder="Agradeça e responda ao comprador..."
                        />
                      </label>
                      <div className={styles.actions}>
                        <button type="submit" className={styles.submit} aria-disabled={sending}>
                          {sending ? "Publicando..." : "Publicar resposta"}
                        </button>
                        <button type="button" className={styles.favoriteButton} onClick={() => setReplyOpen("")}>
                          Cancelar
                        </button>
                      </div>
                    </form>
                  ) : null}

                  {reportOpen === review.id ? (
                    <form
                      className={styles.form}
                      onSubmit={(e) => { e.preventDefault(); void submitReport(review); }}
                    >
                      <strong>Denunciar esta avaliação</strong>
                      <label>
                        Motivo
                        <select
                          className={styles.select}
                          value={reportReason}
                          onChange={(e) => setReportReason(e.target.value)}
                        >
                          {REPORT_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Detalhes (opcional)
                        <textarea
                          className={styles.textarea}
                          value={reportDetails}
                          maxLength={500}
                          onChange={(e) => setReportDetails(e.target.value)}
                          placeholder="Conte o que há de errado nesta avaliação..."
                        />
                      </label>
                      <div className={styles.actions}>
                        <button type="submit" className={styles.submit} aria-disabled={sending}>
                          {sending ? "Enviando..." : "Enviar denúncia"}
                        </button>
                        <button type="button" className={styles.favoriteButton} onClick={() => setReportOpen("")}>
                          Cancelar
                        </button>
                      </div>
                    </form>
                  ) : null}
                </article>
              </li>
            );
          })}
        </ul>
      )}

      {page < pages ? (
        <button type="button" className={styles.favoriteButton} aria-disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? "Carregando..." : `Carregar mais avaliações (${reviews.length} de ${summary.count})`}
        </button>
      ) : null}

      {error ? <p role="alert" className={styles.feedback}>{error}</p> : null}
      {success ? (
        <p role="status" tabIndex={-1} ref={statusRef} className={styles.feedback}>{success}</p>
      ) : null}

      {!token ? (
        <p className={styles.feedback}>
          Comprou este produto? <Link href="/login">Entre na sua conta</Link> para avaliar.
        </p>
      ) : isProducer ? (
        <p className={styles.feedback}>
          Você é o produtor deste produto: não pode avaliá-lo, mas pode responder às avaliações acima.
        </p>
      ) : editing ? (
        <form className={styles.form} onSubmit={submitEdit}>
          <strong>Editar sua avaliação</strong>
          <StarPicker rating={rating} onChange={setRating} label="Nova nota de 1 a 5 estrelas" />
          <label>
            Comentário (opcional)
            <textarea
              className={styles.textarea}
              value={comment}
              maxLength={1000}
              aria-describedby="review-comment-count"
              onChange={(e) => setComment(e.target.value)}
              placeholder="Conte o que você achou do produto..."
            />
          </label>
          <span id="review-comment-count" className={styles.adminMeta}>{comment.length}/1000 caracteres</span>
          <div className={styles.actions}>
            <button type="submit" className={styles.submit} aria-disabled={sending}>
              {sending ? "Salvando..." : "Salvar avaliação"}
            </button>
            <button type="button" className={styles.favoriteButton} onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </form>
      ) : alreadyReviewed && !canReview ? (
        <p className={styles.feedback}>
          {myReview?.hiddenAt
            ? "Sua avaliação foi ocultada pela moderação. Você pode editá-la ou excluí-la acima."
            : "Você já avaliou este produto. Dá para editar ou excluir sua avaliação acima."}
        </p>
      ) : canReview ? (
        <form className={styles.form} onSubmit={submit}>
          <strong>Como foi sua experiência?</strong>
          <StarPicker rating={rating} onChange={setRating} label="Nota de 1 a 5 estrelas" />
          <label>
            Comentário (opcional)
            <textarea
              className={styles.textarea}
              value={comment}
              maxLength={1000}
              aria-describedby="review-comment-count"
              onChange={(e) => setComment(e.target.value)}
              placeholder="Conte o que você achou do produto..."
            />
          </label>
          <span id="review-comment-count" className={styles.adminMeta}>{comment.length}/1000 caracteres</span>
          <button type="submit" className={styles.submit} aria-disabled={sending}>
            {sending ? "Publicando..." : "Publicar avaliação"}
          </button>
        </form>
      ) : (
        <p className={styles.feedback}>Só quem comprou este produto pode avaliá-lo.</p>
      )}
    </div>
  );
}
