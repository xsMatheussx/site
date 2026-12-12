"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import styles from "./Login.module.css";
import TotpQrCode from "../components/TotpQrCode";
import { apiErrorMessage } from "../../lib/api-error";

const API =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export default function LoginPage() {
  const router = useRouter();
  const [form, setForm] = useState({
    email: "",
    password: "",
  });

  const [message, setMessage] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pendingAccessToken, setPendingAccessToken] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);

    try {
      const response = await fetch(`${API}/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(form),
      });

      const data = await response.json();

      if (response.ok && data.requires2fa) {
        setChallengeToken(data.challengeToken);
        setMessage("Digite o código do seu aplicativo autenticador (ou um código de recuperação).");
        return;
      }

      if (response.ok && data.requires2faSetup) {
        setSetupToken(data.setupToken);
        setMessage(
          data.message ||
            "Contas administrativas exigem 2FA. Configure o aplicativo autenticador para concluir o login.",
        );
        return;
      }

      if (!response.ok || !data.accessToken) {
        setMessage(
          apiErrorMessage(response.status, data, "Não foi possível entrar."),
        );
        return;
      }

      localStorage.setItem(
        "tz_access_token",
        data.accessToken,
      );

      window.dispatchEvent(new Event("storage"));
      router.push("/account");
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  async function submitTwoFactor(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);
    try {
      const response = await fetch(`${API}/auth/login/2fa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken, code: code.trim() }),
      });
      const data = await response.json();
      if (!response.ok || !data.accessToken) {
        setMessage(apiErrorMessage(response.status, data, "Código inválido."));
        return;
      }
      localStorage.setItem("tz_access_token", data.accessToken);
      window.dispatchEvent(new Event("storage"));
      router.push("/account");
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  async function startTwoFactorSetup(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);
    try {
      const response = await fetch(`${API}/auth/2fa-setup/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupToken, password: form.password }),
      });
      const data = await response.json();
      if (!response.ok || !data.secret) {
        setMessage(apiErrorMessage(response.status, data, "Não foi possível iniciar a configuração do 2FA."));
        return;
      }
      setTotpSetup(data);
      setMessage("Escaneie o QR code no aplicativo autenticador e confirme com o código gerado.");
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  async function enableTwoFactorSetup(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setLoading(true);
    try {
      const response = await fetch(`${API}/auth/2fa-setup/enable`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ setupToken, code: code.trim() }),
      });
      const data = await response.json();
      if (!response.ok || !data.accessToken) {
        setMessage(apiErrorMessage(response.status, data, "Código inválido."));
        return;
      }
      setRecoveryCodes(data.recoveryCodes || []);
      setPendingAccessToken(data.accessToken);
      setMessage("2FA ativado. Guarde os códigos de recuperação: eles só aparecem agora.");
    } catch {
      setMessage("Não foi possível conectar à API.");
    } finally {
      setLoading(false);
    }
  }

  function finishSetupLogin() {
    localStorage.setItem("tz_access_token", pendingAccessToken);
    window.dispatchEvent(new Event("storage"));
    router.push("/account");
  }

  return (
    <main className={styles.login}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link href="/" className={styles.brand}>
            <span className={styles.logo}>TZ</span>
            <span>TZ Store</span>
          </Link>

          <Link
            href="/marketplace"
            className={styles.marketplace}
          >
            Marketplace
          </Link>
        </div>
      </header>

      <div className={styles.content}>
        <div className={styles.card}>
          <span className={styles.badge}>
            Conta TZ Store
          </span>

          <h1 className={styles.title}>
            Bem-vindo de volta.
          </h1>

          <p className={styles.subtitle}>
            Entre para acessar sua conta e sua biblioteca.
          </p>

          {setupToken ? (
          recoveryCodes.length > 0 ? (
          <div className={styles.form}>
            <div className={styles.field}>
              <label>Códigos de recuperação</label>
              <div style={{ display: "grid", gap: 6 }}>
                {recoveryCodes.map((recovery) => (
                  <code key={recovery} style={{ wordBreak: "break-all" }}>{recovery}</code>
                ))}
              </div>
            </div>
            <div className={styles.actions}>
              <button className={styles.submit} type="button" onClick={finishSetupLogin}>
                Guardei os códigos, entrar
              </button>
            </div>
            {message && <div className={styles.alert}>{message}</div>}
          </div>
          ) : totpSetup ? (
          <form className={styles.form} onSubmit={enableTwoFactorSetup}>
            <div className={styles.field}>
              <label>Configure o aplicativo autenticador</label>
              <TotpQrCode value={totpSetup.otpauthUrl} />
              <span style={{ wordBreak: "break-all" }}>
                Ou digite a chave manual: <code>{totpSetup.secret}</code>
              </span>
            </div>
            <div className={styles.field}>
              <label htmlFor="totp-setup-code">Código de verificação (2FA)</label>
              <input
                id="totp-setup-code"
                className={styles.input}
                type="text"
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={loading}
              />
            </div>
            <div className={styles.actions}>
              <button className={styles.submit} type="submit" disabled={loading}>
                {loading && <span className={styles.spinner} />}
                {loading ? "Ativando..." : "Ativar 2FA e entrar"}
              </button>
            </div>
            {message && <div className={styles.alert}>{message}</div>}
          </form>
          ) : (
          <form className={styles.form} onSubmit={startTwoFactorSetup}>
            <div className={styles.field}>
              <label htmlFor="setup-password">Confirme sua senha para configurar o 2FA</label>
              <input
                id="setup-password"
                className={styles.input}
                type="password"
                required
                autoComplete="current-password"
                placeholder="Sua senha"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                disabled={loading}
              />
            </div>
            <div className={styles.actions}>
              <button className={styles.submit} type="submit" disabled={loading}>
                {loading && <span className={styles.spinner} />}
                {loading ? "Gerando..." : "Configurar 2FA"}
              </button>
            </div>
            {message && <div className={styles.alert}>{message}</div>}
          </form>
          )
          ) : challengeToken ? (
          <form
            className={styles.form}
            onSubmit={submitTwoFactor}
          >
            <div className={styles.field}>
              <label htmlFor="totp-code">Código de verificação (2FA)</label>
              <input
                id="totp-code"
                className={styles.input}
                type="text"
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={loading}
              />
            </div>
            <div className={styles.actions}>
              <button className={styles.submit} type="submit" disabled={loading}>
                {loading && <span className={styles.spinner} />}
                {loading ? "Verificando..." : "Confirmar código"}
              </button>
            </div>
            {message && <div className={styles.alert}>{message}</div>}
          </form>
          ) : (
          <form
            className={styles.form}
            onSubmit={submit}
          >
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
                onChange={(e) =>
                  setForm({
                    ...form,
                    email: e.target.value,
                  })
                }
                disabled={loading}
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="password">Senha</label>

              <input
                id="password"
                className={styles.input}
                type="password"
                required
                autoComplete="current-password"
                placeholder="Sua senha"
                value={form.password}
                onChange={(e) =>
                  setForm({
                    ...form,
                    password: e.target.value,
                  })
                }
                disabled={loading}
              />
            </div>

            <div className={styles.actions}>
              <button
                className={styles.submit}
                type="submit"
                disabled={loading}
              >
                {loading && (
                  <span className={styles.spinner} />
                )}

                {loading ? "Entrando..." : "Entrar"}
              </button>
            </div>

            {message && (
              <div className={styles.alert}>
                {message}
              </div>
            )}
          </form>
          )}

          <div className={styles.divider} />

          <p className={styles.registerText}>
            Ainda não possui conta?{" "}
            <Link
              href="/register"
              className={styles.registerLink}
            >
              Criar conta
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}
