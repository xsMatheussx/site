"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useStoredToken } from "./useStoredToken";
import styles from "./NotificationBell.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type NotificationItem = {
  id: string;
  type: string;
  title: string;
  message: string;
  link?: string | null;
  readAt?: string | null;
  createdAt: string;
};

function when(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * Sino do painel: contagem de não-lidas, lista recente e marcar
 * lida/todas. Sem token, renderiza só o botão (sem buscar nada).
 */
export default function NotificationBell({ icon }: { icon: React.ReactNode }) {
  const token = useStoredToken();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const headers = useCallback(
    () => ({ Authorization: `Bearer ${token}` }),
    [token],
  );

  const refreshCount = useCallback(async () => {
    if (!token) return;
    try {
      const res = await fetch(`${API}/notifications/unread-count`, { headers: headers() });
      if (!res.ok) return;
      const json = await res.json();
      setUnread(typeof json?.count === "number" ? json.count : 0);
    } catch {
      // Sino é acessório: falha de rede não quebra o painel.
    }
  }, [token, headers]);

  useEffect(() => {
    if (!token) return;
    const kick = setTimeout(() => void refreshCount(), 0);
    const timer = setInterval(() => void refreshCount(), 60000);
    return () => {
      clearTimeout(kick);
      clearInterval(timer);
    };
  }, [refreshCount, token]);

  useEffect(() => {
    if (!open) return;
    function onClick(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") { setOpen(false); buttonRef.current?.focus(); }
    }
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (!next || !token) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${API}/notifications?page=1&limit=20`, { headers: headers() });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiErrorMessage(res.status, json, "Não foi possível carregar as notificações."));
      setItems(Array.isArray(json?.data) ? json.data : []);
      void refreshCount();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar as notificações.");
    } finally {
      setLoading(false);
    }
  }

  async function markRead(item: NotificationItem) {
    if (item.readAt || !token) return;
    setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, readAt: new Date().toISOString() } : n)));
    setUnread((prev) => Math.max(0, prev - 1));
    try {
      await fetch(`${API}/notifications/${item.id}/read`, { method: "PATCH", headers: headers() });
    } catch {
      void refreshCount();
    }
  }

  async function markAllRead() {
    if (!token || unread === 0) return;
    setItems((prev) => prev.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })));
    setUnread(0);
    try {
      await fetch(`${API}/notifications/read-all`, { method: "POST", headers: headers() });
    } catch {
      void refreshCount();
    }
  }

  return (
    <div className={styles.root} ref={rootRef}>
      <button
        ref={buttonRef}
        className="dashboard-icon-button"
        type="button"
        aria-label={unread > 0 ? `Notificações, ${unread} ${unread === 1 ? "não lida" : "não lidas"}` : "Notificações"}
        aria-expanded={open}
        aria-controls="tz-notifications-panel"
        onClick={() => void toggle()}
      >
        {icon}
        {unread > 0 && <span className={styles.badge}>{unread > 99 ? "99+" : unread}</span>}
      </button>

      {open && (
        <div className={styles.panel} id="tz-notifications-panel" aria-label="Notificações">
          <div className={styles.head}>
            <strong>Notificações</strong>
            {unread > 0 && (
              <button type="button" className={styles.markAll} onClick={() => void markAllRead()}>
                Marcar todas como lidas
              </button>
            )}
          </div>

          {!token ? (
            <p className={styles.empty}>Faça login para ver suas notificações.</p>
          ) : loading ? (
            <p className={styles.empty} role="status">Carregando...</p>
          ) : error ? (
            <p className={styles.empty} role="alert">{error}</p>
          ) : items.length === 0 ? (
            <p className={styles.empty}>Nenhuma notificação por aqui.</p>
          ) : (
            <ul className={styles.list}>
              {items.map((item) => {
                const content = (
                  <>
                    <span className={styles.itemTitle}>
                      {item.title}
                      {!item.readAt && <span className={styles.dot} role="img" aria-label="não lida" />}
                    </span>
                    <span className={styles.itemMessage}>{item.message}</span>
                    <time className={styles.itemWhen} dateTime={item.createdAt}>{when(item.createdAt)}</time>
                  </>
                );
                return (
                  <li key={item.id} className={item.readAt ? styles.item : `${styles.item} ${styles.itemUnread}`}>
                    {item.link ? (
                      <Link href={item.link} className={styles.itemLink} onClick={() => { void markRead(item); setOpen(false); }}>
                        {content}
                      </Link>
                    ) : (
                      <button type="button" className={styles.itemLink} onClick={() => void markRead(item)}>
                        {content}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
