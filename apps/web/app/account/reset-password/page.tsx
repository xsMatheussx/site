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
      <div className={styles.content}>
        <div className={styles.card}>
          <span className={styles.badge}>Conta TZ Store</span>
          <h1 className={styles.title}>{done ? "Senha redefinida!" : "Nova senha"}</h1>
          {done ? (
            <>
              <p>Sua senha foi alterada e as sessões antigas foram encerradas.</p>
              <Link href="/login">Ir para o login</Link>
            </>
          ) : (
            <form onSubmit={submit}>
              <label>
                Nova senha
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </label>
              {message && <p role="alert">{message}</p>}
              <button type="submit" disabled={loading || !token}>
                {loading ? "Salvando…" : "Redefinir senha"}
              </button>
              {!token && <p role="alert">Link sem token. Peça um novo e-mail de recuperação.</p>}
            </form>
          )}
        </div>
      </div>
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
