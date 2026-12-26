"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import styles from "./Account.module.css";
import { apiErrorMessage } from "../../lib/api-error";
import { getSessionSnapshot, logoutSession } from "../../lib/api-session";

const API =
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:3001/api/v1";

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getTokenSnapshot() {
  return getSessionSnapshot();
}

function getServerToken() {
  return "";
}

type Lesson = {
  id: string;
  title: string;
  position: number;
};

type Module = {
  id: string;
  title: string;
  position: number;
  lessons?: Lesson[];
};

type Course = {
  id: string;
  modules?: Module[];
};

type ProductFile = {
  id: string;
  fileName: string;
};

type KeyDelivery = {
  id: string;
  product?: { name?: string | null } | null;
  platformLabel: string;
  activationInstructions: string;
  maskedKey: string;
  keyStatus: string;
  deliveredAt: string;
};

type Access = {
  id: string;
  status: string;
  grantedAt?: string;
  product?: {
    name?: string | null;
    description?: string | null;
    files?: ProductFile[];
    course?: Course | null;
  };
};

export default function AccountPage() {
  const token = useSyncExternalStore(
    subscribeToken,
    getTokenSnapshot,
    getServerToken,
  );

  const router = useRouter();
  const [data, setData] = useState<Access[] | null>(null);
  const [keyDeliveries, setKeyDeliveries] = useState<KeyDelivery[]>([]);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [keyBusy, setKeyBusy] = useState("");
  const [keyMessage, setKeyMessage] = useState("");
  const [fetchMessage, setMessage] = useState("");
  const message = token
    ? fetchMessage
    : "Você precisa entrar para acessar sua biblioteca.";

  const loading = Boolean(token) && data === null;

  useEffect(() => {
    if (!token) {
      return;
    }

    fetch(`${API}/delivery/mine`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })
      .then(async (response) => {
        const json = await response.json();

        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, json, "Não foi possível carregar sua biblioteca."),
          );
        }

        return json;
      })
      .then((json) => {
        setData(Array.isArray(json) ? json : []);
      })
      .then(() =>
        fetch(`${API}/keys/library`, {
          headers: { Authorization: `Bearer ${token}` },
        })
          .then((response) => (response.ok ? response.json() : { data: [] }))
          .then((json) => setKeyDeliveries(Array.isArray(json.data) ? json.data : []))
          .catch(() => setKeyDeliveries([])),
      )
      .catch((err) => {
        setMessage(
          err?.message ||
            "Não foi possível carregar sua biblioteca.",
        );
        setData([]);
      });
  }, [token]);

  async function revealKey(delivery: KeyDelivery) {
    setKeyBusy(delivery.id);
    setKeyMessage("");
    try {
      const response = await fetch(`${API}/keys/library/${delivery.id}/reveal`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: "{}",
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, json, "Não foi possível revelar a key."));
      }
      setRevealed((current) => ({ ...current, [delivery.id]: json.key }));
    } catch (err: any) {
      setKeyMessage(err?.message || "Não foi possível revelar a key.");
    } finally {
      setKeyBusy("");
    }
  }

  async function copyKey(delivery: KeyDelivery) {
    const key = revealed[delivery.id];
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setKeyMessage("Key copiada.");
    } catch {
      setKeyMessage("Não foi possível copiar automaticamente; selecione a key e copie manualmente.");
    }
  }

  async function logout() {
    await logoutSession();
    router.push("/login");
  }

  return (
    <main className={styles.account}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/">
            <span className={styles.logo}>TZ</span>
            <span>TZ Store</span>
          </Link>

          <div className={styles.actions}>
            <Link
              className={styles.buttonSecondary}
              href="/marketplace"
            >
              Marketplace
            </Link>

            <button
              className={styles.buttonSecondary}
              type="button"
              onClick={logout}
            >
              Sair
            </button>
          </div>
        </div>
      </header>

      <div className={styles.content}>
        <div className={styles.eyebrow}>
          <span className={styles.eyebrowDot} />
          Área do comprador
        </div>

        <h1 className={styles.title}>
          Minha biblioteca
        </h1>

        <p className={styles.subtitle}>
          Tudo o que você comprou em um único lugar.
        </p>

        {keyDeliveries.length > 0 ? (
          <section className={styles.grid} aria-label="Minhas keys de jogos">
            {keyDeliveries.map((delivery) => {
              // Várias keys do mesmo produto (quantidade > 1 no pedido)
              // são entregas separadas: cada uma tem seu card e seu reveal.
              const sameProduct = keyDeliveries.filter(
                (other) =>
                  (other.product?.name || "") === (delivery.product?.name || ""),
              );
              const positionInProduct = sameProduct.indexOf(delivery) + 1;
              return (
              <article className={styles.card} key={delivery.id}>
                <span className={styles.eyebrow}>
                  <span className={styles.eyebrowDot} />
                  {delivery.platformLabel}
                  {sameProduct.length > 1
                    ? ` · Key ${positionInProduct} de ${sameProduct.length}`
                    : ""}
                </span>
                <h2>{delivery.product?.name || "Jogo"}</h2>
                <p>
                  {delivery.keyStatus === "DELIVERED"
                    ? "Key entregue. Ela fica mascarada até você revelar."
                    : "Esta key não está mais ativa (pedido reembolsado ou contestado)."}
                </p>
                <p>
                  <code>{revealed[delivery.id] || delivery.maskedKey}</code>
                </p>
                <p>{delivery.activationInstructions}</p>
                {delivery.keyStatus === "DELIVERED" ? (
                  <div className={styles.links}>
                    {!revealed[delivery.id] ? (
                      <button
                        type="button"
                        className={styles.button}
                        disabled={keyBusy === delivery.id}
                        onClick={() => revealKey(delivery)}
                      >
                        {keyBusy === delivery.id ? "Revelando…" : "Revelar key"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.button}
                        onClick={() => copyKey(delivery)}
                      >
                        Copiar key
                      </button>
                    )}
                  </div>
                ) : null}
              </article>
              );
            })}
          </section>
        ) : null}
        {keyMessage ? <p role="status">{keyMessage}</p> : null}

        {loading ? (
          <div className={styles.loading}>
            {[1, 2, 3].map((item) => (
              <div className={styles.card} key={item}>
                <div
                  className={styles.skeleton}
                  style={{
                    height: 25,
                    width: "60%",
                    borderRadius: 7,
                  }}
                />

                <div
                  className={styles.skeleton}
                  style={{
                    height: 16,
                    width: "82%",
                    borderRadius: 7,
                    marginTop: 14,
                  }}
                />
              </div>
            ))}
          </div>
        ) : message ? (
          <div className={styles.empty}>
            <h2 className={styles.emptyTitle}>
              Biblioteca indisponível
            </h2>

            <p className={styles.emptyText}>
              {message}
            </p>

            <Link
              className={styles.button}
              href="/login"
            >
              Entrar
            </Link>
          </div>
        ) : (data ?? []).length === 0 && keyDeliveries.length === 0 ? (
          <div className={styles.empty}>
            <h2 className={styles.emptyTitle}>
              Sua biblioteca está vazia.
            </h2>

            <p className={styles.emptyText}>
              Quando você comprar um produto, ele aparecerá
              automaticamente aqui.
            </p>

            <Link
              className={styles.button}
              href="/marketplace"
            >
              Explorar produtos
            </Link>
          </div>
        ) : (
          <div className={styles.grid}>
            {(data ?? []).map((access) => {
              const product = access.product;
              const files = product?.files ?? [];
              const modules = [...(product?.course?.modules ?? [])]
                .sort((a, b) => a.position - b.position);

              const lessonCount = modules.reduce(
                (total, module) =>
                  total + (module.lessons?.length ?? 0),
                0,
              );

              return (
                <article
                  className={styles.card}
                  key={access.id}
                >
                  <span className={styles.eyebrow}>
                    <span className={styles.eyebrowDot} />
                    Acesso ativo
                  </span>

                  <h2>
                    {product?.name ||
                      "Produto digital"}
                  </h2>

                  <p>
                    {product?.description ||
                      "Produto digital adquirido."}
                  </p>

                  {product?.course && (
                    <section className={styles.course}>
                      <div className={styles.courseHeader}>
                        <h3 className={styles.courseTitle}>
                          Curso
                        </h3>

                        <span className={styles.courseMeta}>
                          {modules.length}{" "}
                          {modules.length === 1
                            ? "módulo"
                            : "módulos"}{" "}
                          · {lessonCount}{" "}
                          {lessonCount === 1
                            ? "aula"
                            : "aulas"}
                        </span>
                      </div>

                      {modules.length === 0 ? (
                        <div
                          className={styles.courseEmpty}
                        >
                          Este curso ainda não possui
                          módulos publicados.
                        </div>
                      ) : (
                        <div className={styles.modules}>
                          {modules.map((module) => {
                            const lessons = [
                              ...(module.lessons ?? []),
                            ].sort(
                              (a, b) =>
                                a.position - b.position,
                            );

                            return (
                              <div
                                className={styles.module}
                                key={module.id}
                              >
                                <div
                                  className={
                                    styles.moduleHeader
                                  }
                                >
                                  {module.title}
                                </div>

                                {lessons.length > 0 && (
                                  <div
                                    className={
                                      styles.lessons
                                    }
                                  >
                                    {lessons.map(
                                      (lesson, index) => (
                                        <div
                                          className={
                                            styles.lesson
                                          }
                                          key={lesson.id}
                                        >
                                          <span
                                            className={
                                              styles.lessonNumber
                                            }
                                          >
                                            {String(
                                              index + 1,
                                            ).padStart(
                                              2,
                                              "0",
                                            )}
                                          </span>

                                          <span>
                                            {lesson.title}
                                          </span>
                                        </div>
                                      ),
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  )}

                  {files.length > 0 && (
                    <div className={styles.links}>
                      {files.map((file) => (
                        <a
                          className={styles.link}
                          key={file.id}
                          href={`${API}/delivery/${access.id}/files/${file.id}`}
                        >
                          <span>
                            <strong>
                              {file.fileName}
                            </strong>
                          </span>

                          <span
                            className={styles.linkArrow}
                          >
                            ↓
                          </span>
                        </a>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
