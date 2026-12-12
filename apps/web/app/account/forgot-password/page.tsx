"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import styles from "../../login/Login.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);
    try {
      await fetch(`${API}/account/password-reset/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setMessage("Se existir uma conta com esse e-mail, enviamos um link de recuperação.");
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={styles.login}>
      <div className={styles.content}>
        <div className={styles.card}>
          <span className={styles.badge}>Conta TZ Store</span>
          <h1 className={styles.title}>Esqueci minha senha</h1>
          <form onSubmit={submit}>
            <label>
              E-mail
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                required
              />
            </label>
            {message && <p role="status">{message}</p>}
            <button type="submit" disabled={loading}>
              {loading ? "Enviando…" : "Enviar link de recuperação"}
            </button>
          </form>
          <Link href="/login">Voltar para o login</Link>
        </div>
      </div>
    </main>
  );
}
