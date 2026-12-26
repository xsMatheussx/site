"use client";

import Link from "next/link";
import { FormEvent, Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import styles from "../../login/Login.module.css";
import { apiErrorMessage } from "../../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

function ResetPassword() {
  const token = useSearchParams().get("token") || "";
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    if (password.length < 8) { setMessage("A senha precisa ter pelo menos 8 caracteres."); return; }
    setLoading(true);
    try {
      const response = await fetch(`${API}/account/password-reset/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(apiErrorMessage(response.status, data, "Link inválido ou expirado.")); return; }
      setDone(true);
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={styles.login}>
      <aside className={styles.visual}>
        <div className={styles.visualTop}>
          <Link href="/" className={styles.brand}>
            <span className={styles.logo} aria-hidden="true">TZ</span>
            <span>TZ Store</span>
          </Link>

          <Link href="/login" className={styles.marketplace}>
            Entrar
          </Link>
        </div>

        <div className={styles.visualCopy} aria-hidden="true">
          <div className={styles.monogram}>
            <span>TZ</span>
          </div>
          <p className={styles.eyebrow}>Conta TZ Store</p>
          <div className={styles.displayTitle}>
            Nova senha,
            <br />
            mesmo <em>jogo.</em>
          </div>
          <p className={styles.displaySub}>
            Defina uma nova senha para voltar à sua conta e à sua biblioteca.
          </p>
        </div>

        <div className={styles.visualFoot} aria-hidden="true">
          TZ Store
        </div>
      </aside>

      <section className={styles.panel} aria-label="Redefinir senha">
        <div className={styles.card}>
          <span className={styles.badge}>Conta TZ Store</span>

          <h1 className={styles.title}>{done ? "Senha redefinida!" : "Nova senha"}</h1>

          {done ? (
            <>
              <p className={styles.subtitle}>
                Sua senha foi alterada e as sessões antigas foram encerradas.
              </p>
              <div className={styles.actions}>
                <Link href="/login" className={styles.submit}>
                  Ir para o login
                </Link>
              </div>
            </>
          ) : (
            <>
              <p className={styles.subtitle}>
                Escolha uma senha com pelo menos 8 caracteres.
              </p>

              <form className={styles.form} onSubmit={submit}>
                <div className={styles.field}>
                  <label htmlFor="password">Nova senha</label>
                  <div className={styles.inputWrap}>
                    <input
                      id="password"
                      className={styles.input}
                      type={showPassword ? "text" : "password"}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="Mínimo de 8 caracteres"
                      required
                      disabled={loading}
                    />
                    <button
                      type="button"
                      className={styles.togglePassword}
                      aria-pressed={showPassword}
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? "Ocultar" : "Mostrar"}
                    </button>
                  </div>
                </div>

                <div className={styles.actions}>
                  <button className={styles.submit} type="submit" disabled={loading || !token}>
                    {loading && <span className={styles.spinner} aria-hidden="true" />}
                    {loading ? "Salvando…" : "Redefinir senha"}
                  </button>
                </div>

                <div className={styles.alert} role="alert" aria-live="polite">
                  {message || (!token ? "Link sem token. Peça um novo e-mail de recuperação." : "")}
                </div>
              </form>

              <div className={styles.divider} aria-hidden="true" />

              <p className={styles.registerText}>
                <Link href="/account/forgot-password" className={styles.registerLink}>
                  Pedir um novo link
                </Link>
              </p>
            </>
          )}
        </div>
      </section>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPassword />
    </Suspense>
  );
}
