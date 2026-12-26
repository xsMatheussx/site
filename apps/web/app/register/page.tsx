"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import styles from "./Register.module.css";
import { apiErrorMessage } from "../../lib/api-error";
import { markSessionActive } from "../../lib/api-session";

const API =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export default function RegisterPage() {
  const [form, setForm] = useState({
    name: "",
    email: "",
    password: "",
  });

  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setSuccess(false);
    setLoading(true);

    try {
      const response = await fetch(`${API}/auth/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...form, acceptedTerms, marketingConsent }),
      });

      const data = await response.json();

      if (!response.ok || !data.user) {
        setMessage(apiErrorMessage(response.status, data, "Erro no cadastro."));
        return;
      }

      // Cadastro já emite a sessão por cookie httpOnly.
      markSessionActive();
      setSuccess(true);
      setMessage(
        "Conta criada com sucesso. Sua sessão já está ativa.",
      );

      setForm({
        name: "",
        email: "",
        password: "",
      });
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className={styles.register}>
      <aside className={styles.visual}>
        <div className={styles.visualTop}>
          <Link href="/" className={styles.brand}>
            <span className={styles.logo} aria-hidden="true">TZ</span>
            <span>TZ Store</span>
          </Link>

          <Link href="/login" className={styles.marketplace}>
            Já tenho conta
          </Link>
        </div>

        <div className={styles.visualCopy} aria-hidden="true">
          <div className={styles.monogram}>
            <span>TZ</span>
          </div>
          <p className={styles.eyebrow}>Comece agora</p>
          <div className={styles.displayTitle}>
            Um acesso.
            <br />
            Todo o <em>jogo.</em>
          </div>
          <p className={styles.displaySub}>
            Uma conta para comprar suas chaves, acompanhar pedidos e vender
            na TZ Store.
          </p>
        </div>

        <div className={styles.visualFoot} aria-hidden="true">
          TZ Store
        </div>
      </aside>

      <section className={styles.panel} aria-label="Criar sua conta">
        <div className={styles.card}>
          <span className={styles.badge}>Comece agora</span>

          <h1 className={styles.title}>Crie sua conta.</h1>

          <p className={styles.subtitle}>
            Um acesso para comprar, vender ou trabalhar com afiliados.
          </p>

          <form className={styles.form} onSubmit={submit}>
            <div className={styles.field}>
              <label htmlFor="name">Nome</label>
              <input
                id="name"
                className={styles.input}
                required
                autoComplete="name"
                placeholder="Seu nome"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                disabled={loading}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="email">E-mail</label>
              <input
                id="email"
                className={styles.input}
                type="email"
                required
                autoComplete="email"
                placeholder="voce@email.com"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                disabled={loading}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="password">Senha</label>
              <div className={styles.inputWrap}>
                <input
                  id="password"
                  className={styles.input}
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  placeholder="Mínimo de 8 caracteres"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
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

            <label className={styles.consent}>
              <input
                type="checkbox"
                required
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms(e.target.checked)}
                disabled={loading}
              />
              <span>
                Li e aceito os{" "}
                <Link href="/termos" target="_blank">Termos de Uso</Link> e a{" "}
                <Link href="/privacidade" target="_blank">Política de Privacidade</Link>.
              </span>
            </label>

            <label className={styles.consent}>
              <input
                type="checkbox"
                checked={marketingConsent}
                onChange={(e) => setMarketingConsent(e.target.checked)}
                disabled={loading}
              />
              <span>Quero receber novidades e ofertas por e-mail (opcional).</span>
            </label>

            <div className={styles.actions}>
              <button
                className={styles.submit}
                type="submit"
                disabled={loading || !acceptedTerms}
              >
                {loading && <span className={styles.spinner} aria-hidden="true" />}
                {loading ? "Criando..." : "Criar minha conta"}
              </button>
            </div>
          </form>

          <div
            className={`${styles.alert} ${styles.alertSpaced} ${
              success ? styles.success : styles.error
            }`}
            role="status"
            aria-live="polite"
          >
            {message}
          </div>

          {success && (
            <div className={styles.actions}>
              <Link className={styles.loginButton} href="/account">
                Ir para minha conta
              </Link>
            </div>
          )}

          <div className={styles.divider} aria-hidden="true" />

          <p className={styles.registerText}>
            Já possui conta?{" "}
            <Link href="/login" className={styles.registerLink}>
              Entrar
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
