"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useStoredToken } from "./useStoredToken";
import styles from "./SectionView.module.css";
import TotpQrCode from "./TotpQrCode";
import { apiErrorMessage } from "../../lib/api-error";
import { isValidDocument, maskDocumentInput, onlyDigits } from "../../lib/document";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Account = {
  id: string;
  name: string;
  email: string;
  emailVerifiedAt?: string | null;
  pendingEmail?: string | null;
  totpEnabledAt?: string | null;
  profile?: { name?: string | null; bio?: string | null; phone?: string | null; avatarUrl?: string | null } | null;
  payoutData?: PayoutData | null;
};

type PayoutData = {
  complete: boolean;
  missing: { field: string; label: string }[];
  legalName?: string | null;
  documentMasked?: string | null;
  birthDate?: string | null;
  zipCode?: string | null;
  street?: string | null;
  addressNumber?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  pixKey?: string | null;
};

type Session = { id: string; createdAt: string; expiresAt: string };

type Consent = { id: string; type: string; version: string; grantedAt: string; revokedAt: string | null };

const inputStyle = {
  width: "100%",
  minHeight: 42,
  padding: "0 13px",
  borderRadius: 11,
  border: "1px solid rgba(255,255,255,.14)",
  background: "rgba(255,255,255,.04)",
  color: "inherit",
  font: "inherit",
  fontSize: 14,
} as const;

const labelStyle = { display: "grid", gap: 6, fontSize: 13, fontWeight: 600 } as const;

function formatDate(value: string) {
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

/** Perfil, configurações e segurança do comprador (endpoints /account/*). */
export default function AccountSettings({ section }: { section: string }) {
  const router = useRouter();
  const token = useStoredToken();
  const [account, setAccount] = useState<Account | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", bio: "", phone: "" });
  const [passwords, setPasswords] = useState({ current: "", next: "", confirm: "" });
  const [emailChange, setEmailChange] = useState({ newEmail: "", currentPassword: "" });
  const [twoFactor, setTwoFactor] = useState<{ enabled: boolean; recoveryCodesRemaining: number } | null>(null);
  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [totpForm, setTotpForm] = useState({ currentPassword: "", code: "" });
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [deleteForm, setDeleteForm] = useState({ currentPassword: "", confirm: "" });
  const [consents, setConsents] = useState<Consent[]>([]);
  const [exportPassword, setExportPassword] = useState("");
  const [payoutForm, setPayoutForm] = useState({
    legalName: "", document: "", birthDate: "", zipCode: "", street: "",
    addressNumber: "", complement: "", neighborhood: "", city: "", state: "", pixKey: "",
  });

  useEffect(() => {
    if (!token) return;
    let active = true;
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      fetch(`${API}/account/me`, { headers }).then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(apiErrorMessage(r.status, json, "Não foi possível carregar sua conta."));
        return json as Account;
      }),
      fetch(`${API}/account/sessions`, { headers }).then(async (r) => (r.ok ? ((await r.json()) as Session[]) : [])),
      fetch(`${API}/account/2fa/status`, { headers }).then(async (r) => (r.ok ? await r.json() : null)),
      fetch(`${API}/account/consents`, { headers }).then(async (r) => (r.ok ? ((await r.json()) as Consent[]) : [])),
    ])
      .then(([me, sessionList, twoFactorStatus, consentList]) => {
        setConsents(consentList);
        setTwoFactor(twoFactorStatus);
        if (!active) return;
        setAccount(me);
        setSessions(sessionList);
        setForm({ name: me.name || "", bio: me.profile?.bio || "", phone: me.profile?.phone || "" });
        const pd = me.payoutData;
        if (pd) {
          setPayoutForm({
            legalName: pd.legalName || "",
            document: "",
            birthDate: pd.birthDate ? String(pd.birthDate).slice(0, 10) : "",
            zipCode: pd.zipCode || "",
            street: pd.street || "",
            addressNumber: pd.addressNumber || "",
            complement: pd.complement || "",
            neighborhood: pd.neighborhood || "",
            city: pd.city || "",
            state: pd.state || "",
            pixKey: pd.pixKey || "",
          });
        }
      })
      .catch((err) => {
        if (active) setError(err?.message || "Não foi possível carregar sua conta. Tente novamente.");
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function call(path: string, options: RequestInit, success: string) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`${API}${path}`, {
        ...options,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(apiErrorMessage(response.status, json, "Não foi possível concluir. Tente novamente."));
      setMessage(success);
      return json;
    } catch (err: any) {
      setError(err?.message || "Não foi possível concluir. Tente novamente.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile() {
    const updated = await call(
      "/account/profile",
      { method: "PATCH", body: JSON.stringify(form) },
      "Perfil atualizado.",
    );
    if (updated) setAccount(updated);
  }

  async function savePayoutData() {
    if (payoutForm.document && !isValidDocument(payoutForm.document)) {
      setError("Informe um CPF ou CNPJ válido.");
      return;
    }
    const body: Record<string, string> = { ...payoutForm };
    if (payoutForm.document) body.document = onlyDigits(payoutForm.document);
    else delete body.document;
    const result = await call(
      "/account/payout-data",
      { method: "PATCH", body: JSON.stringify(body) },
      "Dados de recebimento salvos.",
    );
    if (result) {
      setAccount((current) => (current ? { ...current, payoutData: result } : current));
      setPayoutForm((current) => ({ ...current, document: "" }));
    }
  }

  async function changePassword() {
    if (passwords.next !== passwords.confirm) {
      setError("A confirmação não bate com a nova senha.");
      return;
    }
    const result = await call(
      "/account/change-password",
      {
        method: "POST",
        body: JSON.stringify({ currentPassword: passwords.current, newPassword: passwords.next }),
      },
      "Senha alterada. As outras sessões foram encerradas.",
    );
    if (result) {
      setPasswords({ current: "", next: "", confirm: "" });
      setSessions([]);
    }
  }

  async function requestEmailChange() {
    const result = await call(
      "/account/email-change/request",
      { method: "POST", body: JSON.stringify(emailChange) },
      "Enviamos um link de confirmação para o novo e-mail. Ele só passa a valer depois da confirmação.",
    );
    if (result) {
      setAccount((current) => (current ? { ...current, pendingEmail: emailChange.newEmail } : current));
      setEmailChange({ newEmail: "", currentPassword: "" });
    }
  }

  async function setupTwoFactor() {
    const result = await call(
      "/account/2fa/setup",
      { method: "POST", body: JSON.stringify({ currentPassword: totpForm.currentPassword }) },
      "Escaneie o código no aplicativo autenticador e confirme com um código gerado.",
    );
    if (result) setTotpSetup(result);
  }

  async function enableTwoFactor() {
    const result = await call(
      "/account/2fa/enable",
      { method: "POST", body: JSON.stringify({ code: totpForm.code.trim() }) },
      "2FA ativado. Guarde os códigos de recuperação abaixo — eles aparecem uma única vez.",
    );
    if (result) {
      setRecoveryCodes(result.recoveryCodes ?? []);
      setTotpSetup(null);
      setTwoFactor({ enabled: true, recoveryCodesRemaining: (result.recoveryCodes ?? []).length });
      setTotpForm({ currentPassword: "", code: "" });
    }
  }

  async function disableTwoFactor() {
    const result = await call(
      "/account/2fa/disable",
      { method: "POST", body: JSON.stringify({ currentPassword: totpForm.currentPassword, code: totpForm.code.trim() }) },
      "2FA desativado.",
    );
    if (result) {
      setTwoFactor({ enabled: false, recoveryCodesRemaining: 0 });
      setRecoveryCodes([]);
      setTotpForm({ currentPassword: "", code: "" });
    }
  }

  async function deleteAccount() {
    if (!window.confirm("Excluir sua conta? Seus dados pessoais serão apagados e o acesso à biblioteca encerrado. Pedidos são preservados de forma anonimizada.")) {
      return;
    }
    const result = await call(
      "/account/delete",
      { method: "POST", body: JSON.stringify(deleteForm) },
      "Conta excluída.",
    );
    if (result) {
      localStorage.removeItem("tz_access_token");
      window.dispatchEvent(new Event("storage"));
      router.push("/");
    }
  }

  async function toggleMarketing(granted: boolean) {
    const result = await call(
      "/account/consents/marketing",
      { method: "POST", body: JSON.stringify({ granted }) },
      granted ? "Comunicações de marketing ativadas." : "Comunicações de marketing desativadas.",
    );
    if (result?.consent) setConsents((current) => [result.consent, ...current]);
  }

  async function exportData(format: "json" | "csv") {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(`${API}/account/export${format === "csv" ? ".csv" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ currentPassword: exportPassword }),
      });
      if (!response.ok) {
        const json = await response.json().catch(() => ({}));
        throw new Error(apiErrorMessage(response.status, json, "Não foi possível exportar seus dados."));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `tz-meus-dados.${format}`;
      link.click();
      URL.revokeObjectURL(url);
      setExportPassword("");
      setMessage("Exportação gerada. Confira o arquivo baixado.");
    } catch (err: any) {
      setError(err?.message || "Não foi possível exportar seus dados.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeSession(id: string) {
    const result = await call(`/account/sessions/${id}`, { method: "DELETE" }, "Sessão encerrada.");
    if (result) setSessions((current) => current.filter((session) => session.id !== id));
  }

  async function revokeAll() {
    const result = await call("/account/sessions/revoke-all", { method: "POST", body: "{}" }, "Todas as sessões foram encerradas.");
    if (result) setSessions([]);
  }

  if (!token) {
    return <div className={styles.error}>Faça login para acessar esta área.</div>;
  }
  if (!loaded) {
    return <div className={styles.loading}>Carregando...</div>;
  }
  if (!account) {
    return <div className={styles.error}>{error || "Não foi possível carregar sua conta."}</div>;
  }

  const showProfile = section === "profile" || section === "settings";
  const showSecurity = section === "security" || section === "settings";

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {message && <div className={styles.empty} role="status"><p>{message}</p></div>}
      {error && <div className={styles.error} role="alert">{error}</div>}

      {showProfile && (
        <section className={styles.empty} style={{ textAlign: "left" }}>
          <h2>Meu perfil</h2>
          <p>
            {account.email} · {account.emailVerifiedAt ? "e-mail verificado" : "e-mail ainda não verificado"}
            {account.pendingEmail ? ` · troca pendente para ${account.pendingEmail} (confirme pelo link enviado)` : ""}
            {!account.emailVerifiedAt && (
              <>
                {" "}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void call("/account/verify-email/resend", { method: "POST", body: "{}" }, "Link de verificação enviado para o seu e-mail.")}
                >
                  Reenviar verificação
                </button>
              </>
            )}
          </p>
          <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
            <label style={labelStyle}>
              Nome
              <input style={inputStyle} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Telefone
              <input style={inputStyle} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="(51) 99999-9999" />
            </label>
            <label style={labelStyle}>
              Bio
              <textarea
                style={{ ...inputStyle, minHeight: 84, padding: "10px 13px" }}
                value={form.bio}
                onChange={(e) => setForm({ ...form, bio: e.target.value })}
                maxLength={500}
              />
            </label>
            <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void saveProfile()}>
              Salvar perfil
            </button>
          </div>
        </section>
      )}

      {showProfile && (
        <section className={styles.empty} style={{ textAlign: "left" }}>
          <h2>Dados para receber (saque)</h2>
          <p>
            {account.payoutData?.complete
              ? "Tudo preenchido: você já pode sacar suas vendas e comissões."
              : `Para sacar, complete: ${(account.payoutData?.missing ?? []).map((m) => m.label).join(", ") || "seus dados de recebimento"}.`}
            {account.payoutData?.documentMasked
              ? ` Documento salvo: ${account.payoutData.documentMasked}.`
              : ""}
          </p>
          <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
            <label style={labelStyle}>
              Nome completo ou razão social
              <input style={inputStyle} autoComplete="name" value={payoutForm.legalName} onChange={(e) => setPayoutForm({ ...payoutForm, legalName: e.target.value })} />
            </label>
            <label style={labelStyle}>
              CPF ou CNPJ
              <input
                style={inputStyle}
                inputMode="numeric"
                autoComplete="off"
                placeholder={account.payoutData?.documentMasked || "000.000.000-00"}
                value={payoutForm.document}
                onChange={(e) => setPayoutForm({ ...payoutForm, document: maskDocumentInput(e.target.value) })}
              />
            </label>
            <label style={labelStyle}>
              Data de nascimento (pessoa física)
              <input style={inputStyle} type="date" value={payoutForm.birthDate} onChange={(e) => setPayoutForm({ ...payoutForm, birthDate: e.target.value })} />
            </label>
            <label style={labelStyle}>
              CEP
              <input style={inputStyle} inputMode="numeric" autoComplete="postal-code" placeholder="00000-000" value={payoutForm.zipCode} onChange={(e) => setPayoutForm({ ...payoutForm, zipCode: onlyDigits(e.target.value).slice(0, 8) })} />
            </label>
            <label style={labelStyle}>
              Rua/avenida
              <input style={inputStyle} autoComplete="street-address" value={payoutForm.street} onChange={(e) => setPayoutForm({ ...payoutForm, street: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Número
              <input style={inputStyle} inputMode="numeric" value={payoutForm.addressNumber} onChange={(e) => setPayoutForm({ ...payoutForm, addressNumber: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Complemento (opcional)
              <input style={inputStyle} value={payoutForm.complement} onChange={(e) => setPayoutForm({ ...payoutForm, complement: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Bairro
              <input style={inputStyle} value={payoutForm.neighborhood} onChange={(e) => setPayoutForm({ ...payoutForm, neighborhood: e.target.value })} />
            </label>
            <label style={labelStyle}>
              Cidade
              <input style={inputStyle} autoComplete="address-level2" value={payoutForm.city} onChange={(e) => setPayoutForm({ ...payoutForm, city: e.target.value })} />
            </label>
            <label style={labelStyle}>
              UF
              <input style={inputStyle} maxLength={2} autoComplete="address-level1" placeholder="RS" value={payoutForm.state} onChange={(e) => setPayoutForm({ ...payoutForm, state: e.target.value.toUpperCase() })} />
            </label>
            <label style={labelStyle}>
              Chave Pix para receber
              <input style={inputStyle} autoComplete="off" placeholder="e-mail, telefone, CPF/CNPJ ou chave aleatória" value={payoutForm.pixKey} onChange={(e) => setPayoutForm({ ...payoutForm, pixKey: e.target.value })} />
            </label>
            <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void savePayoutData()}>
              Salvar dados de recebimento
            </button>
          </div>
        </section>
      )}

      {showSecurity && (
        <>
          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Trocar senha</h2>
            <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
              <label style={labelStyle}>
                Senha atual
                <input style={inputStyle} type="password" autoComplete="current-password" value={passwords.current} onChange={(e) => setPasswords({ ...passwords, current: e.target.value })} />
              </label>
              <label style={labelStyle}>
                Nova senha (mínimo 8 caracteres)
                <input style={inputStyle} type="password" autoComplete="new-password" value={passwords.next} onChange={(e) => setPasswords({ ...passwords, next: e.target.value })} />
              </label>
              <label style={labelStyle}>
                Confirmar nova senha
                <input style={inputStyle} type="password" autoComplete="new-password" value={passwords.confirm} onChange={(e) => setPasswords({ ...passwords, confirm: e.target.value })} />
              </label>
              <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void changePassword()}>
                Alterar senha
              </button>
            </div>
          </section>

          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Trocar e-mail</h2>
            <p>Enviamos um link de confirmação para o novo endereço. O e-mail atual continua valendo até a confirmação.</p>
            <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
              <label style={labelStyle}>
                Novo e-mail
                <input style={inputStyle} type="email" autoComplete="email" value={emailChange.newEmail} onChange={(e) => setEmailChange({ ...emailChange, newEmail: e.target.value })} />
              </label>
              <label style={labelStyle}>
                Senha atual
                <input style={inputStyle} type="password" autoComplete="current-password" value={emailChange.currentPassword} onChange={(e) => setEmailChange({ ...emailChange, currentPassword: e.target.value })} />
              </label>
              <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void requestEmailChange()}>
                Enviar confirmação
              </button>
            </div>
          </section>

          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Verificação em duas etapas (2FA)</h2>
            <p>
              {twoFactor?.enabled
                ? `Ativo. Códigos de recuperação restantes: ${twoFactor.recoveryCodesRemaining}.`
                : "Inativo. Ative para exigir um código do aplicativo autenticador a cada login."}
            </p>
            {recoveryCodes.length > 0 && (
              <div style={{ display: "grid", gap: 6, marginBottom: 12 }}>
                <strong>Códigos de recuperação (guarde agora):</strong>
                {recoveryCodes.map((recovery) => <code key={recovery}>{recovery}</code>)}
              </div>
            )}
            {totpSetup && (
              <div style={{ display: "grid", gap: 10, marginBottom: 12 }}>
                <span>Escaneie o QR code com o aplicativo autenticador:</span>
                <TotpQrCode value={totpSetup.otpauthUrl} />
                <span>Ou digite a chave manual: <code>{totpSetup.secret}</code></span>
                <span style={{ wordBreak: "break-all" }}>{totpSetup.otpauthUrl}</span>
              </div>
            )}
            <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
              <label style={labelStyle}>
                Senha atual
                <input style={inputStyle} type="password" autoComplete="current-password" value={totpForm.currentPassword} onChange={(e) => setTotpForm({ ...totpForm, currentPassword: e.target.value })} />
              </label>
              {(totpSetup || twoFactor?.enabled) && (
                <label style={labelStyle}>
                  Código do autenticador ou de recuperação
                  <input style={inputStyle} type="text" autoComplete="one-time-code" value={totpForm.code} onChange={(e) => setTotpForm({ ...totpForm, code: e.target.value })} />
                </label>
              )}
              {!twoFactor?.enabled && !totpSetup && (
                <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void setupTwoFactor()}>
                  Configurar 2FA
                </button>
              )}
              {!twoFactor?.enabled && totpSetup && (
                <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void enableTwoFactor()}>
                  Ativar 2FA
                </button>
              )}
              {twoFactor?.enabled && (
                <button type="button" className={styles.button} disabled={busy} onClick={() => void disableTwoFactor()}>
                  Desativar 2FA
                </button>
              )}
            </div>
          </section>

          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Sessões ativas</h2>
            {sessions.length === 0 ? (
              <p>Nenhuma sessão de renovação ativa.</p>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {sessions.map((session) => (
                  <div key={session.id} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                    <span>
                      Iniciada em {formatDate(session.createdAt)} · expira em {formatDate(session.expiresAt)}
                    </span>
                    <button type="button" disabled={busy} onClick={() => void revokeSession(session.id)}>
                      Encerrar
                    </button>
                  </div>
                ))}
                <button type="button" className={styles.button} disabled={busy} onClick={() => void revokeAll()}>
                  Encerrar todas as sessões
                </button>
              </div>
            )}
          </section>

          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Privacidade e dados (LGPD)</h2>
            <p>
              Exporte uma cópia dos seus dados ou gerencie o consentimento de marketing.
              Detalhes na <a href="/privacidade">Política de Privacidade</a>, nos{" "}
              <a href="/termos">Termos de Uso</a> e na <a href="/cookies">Política de Cookies</a>.
            </p>
            {consents.length > 0 && (
              <ul style={{ display: "grid", gap: 6, paddingLeft: 18, margin: "0 0 14px" }}>
                {consents.slice(0, 6).map((consent) => (
                  <li key={consent.id}>
                    {consent.type === "TERMS" ? "Termos de Uso" : consent.type === "PRIVACY" ? "Política de Privacidade" : consent.type === "MARKETING" ? "Marketing" : consent.type}
                    {" · versão "}{consent.version}{" · "}
                    {consent.revokedAt ? `revogado em ${formatDate(consent.revokedAt)}` : `aceito em ${formatDate(consent.grantedAt)}`}
                  </li>
                ))}
              </ul>
            )}
            <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
              <label style={labelStyle}>
                Senha atual (para exportar)
                <input style={inputStyle} type="password" autoComplete="current-password" value={exportPassword} onChange={(e) => setExportPassword(e.target.value)} />
              </label>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy || !exportPassword} onClick={() => void exportData("json")}>
                  Exportar meus dados (JSON)
                </button>
                <button type="button" className={styles.button} disabled={busy || !exportPassword} onClick={() => void exportData("csv")}>
                  Exportar em CSV
                </button>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <span>
                  Marketing: {consents.find((c) => c.type === "MARKETING") && !consents.find((c) => c.type === "MARKETING")?.revokedAt ? "ativado" : "desativado"}
                </span>
                <button type="button" className={styles.button} disabled={busy} onClick={() => void toggleMarketing(true)}>
                  Ativar
                </button>
                <button type="button" className={styles.button} disabled={busy} onClick={() => void toggleMarketing(false)}>
                  Desativar
                </button>
              </div>
            </div>
          </section>

          <section className={styles.empty} style={{ textAlign: "left" }}>
            <h2>Excluir conta</h2>
            <p>
              Seus dados pessoais são apagados e o acesso à biblioteca é encerrado.
              Pedidos e registros financeiros são preservados de forma anonimizada.
              Se você tiver saldo de afiliado ou saque em andamento, conclua antes.
            </p>
            <div style={{ display: "grid", gap: 12, maxWidth: 520 }}>
              <label style={labelStyle}>
                Senha atual
                <input style={inputStyle} type="password" autoComplete="current-password" value={deleteForm.currentPassword} onChange={(e) => setDeleteForm({ ...deleteForm, currentPassword: e.target.value })} />
              </label>
              <label style={labelStyle}>
                Digite EXCLUIR para confirmar
                <input style={inputStyle} type="text" value={deleteForm.confirm} onChange={(e) => setDeleteForm({ ...deleteForm, confirm: e.target.value })} />
              </label>
              <button type="button" className={styles.button} disabled={busy || deleteForm.confirm !== "EXCLUIR"} onClick={() => void deleteAccount()}>
                Excluir minha conta
              </button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
