"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import styles from "../../login/Login.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setFailed(false);
    setLoading(true);
    try {
      await fetch(`${API}/account/password-reset/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setMessage("Se existir uma conta com esse e-mail, enviamos um link de recuperação.");
    } catch {
      setFailed(true);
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
            Recupere
            <br />
            seu <em>acesso.</em>
          </div>
          <p className={styles.displaySub}>
            Informe o e-mail da sua conta e enviamos um link para você criar
            uma nova senha.
          </p>
        </div>

        <div className={styles.visualFoot} aria-hidden="true">
          TZ Store
        </div>
      </aside>

      <section className={styles.panel} aria-label="Recuperar senha">
        <div className={styles.card}>
          <span className={styles.badge}>Conta TZ Store</span>

          <h1 className={styles.title}>Esqueci minha senha</h1>

          <p className={styles.subtitle}>
            Informe o e-mail da sua conta para receber o link de recuperação.
          </p>

          <form className={styles.form} onSubmit={submit}>
            <div className={styles.field}>
              <label htmlFor="email">E-mail</label>
              <input
                id="email"
                className={styles.input}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                placeholder="voce@email.com"
                required
                disabled={loading}
              />
            </div>

            <div className={styles.actions}>
              <button className={styles.submit} type="submit" disabled={loading}>
                {loading && <span className={styles.spinner} aria-hidden="true" />}
                {loading ? "Enviando…" : "Enviar link de recuperação"}
              </button>
            </div>

            <div
              className={`${styles.alert} ${failed ? "" : styles.alertSuccess}`}
              role="status"
              aria-live="polite"
            >
              {message}
            </div>
          </form>

          <div className={styles.divider} aria-hidden="true" />

          <p className={styles.registerText}>
            <Link href="/login" className={styles.registerLink}>
              Voltar para o login
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
