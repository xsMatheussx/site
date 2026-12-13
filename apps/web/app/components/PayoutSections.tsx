"use client";

import { useCallback, useEffect, useState } from "react";
import { useStoredToken } from "./useStoredToken";
import styles from "./SectionView.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

const inputStyle = {
  minHeight: 42,
  padding: "0 13px",
  borderRadius: 11,
  border: "1px solid rgba(255,255,255,.14)",
  background: "rgba(255,255,255,.04)",
  color: "inherit",
  font: "inherit",
  fontSize: 14,
} as const;

function money(v: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v / 100);
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

const statusLabels: Record<string, string> = {
  REQUESTED: "Solicitado",
  APPROVED: "Aprovado",
  REJECTED: "Recusado",
  PAID: "Pago",
  CANCELED: "Cancelado",
};

type Payout = {
  id: string;
  amount: number;
  status: string;
  pixKey?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  paidAt?: string | null;
  kind?: string;
  affiliate?: { user?: { name?: string; email?: string } };
  producer?: { name?: string; email?: string };
};

async function api(token: string, path: string, options: RequestInit = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(apiErrorMessage(response.status, json, "Não foi possível concluir. Tente novamente."));
  return json;
}

/** Saldo e solicitação de saque (total ou parcial; pagamento manual pelo admin). */
function PayoutsPanel({ kind }: { kind: "affiliate" | "producer" }) {
  const base = kind === "affiliate" ? "/affiliates" : "/producer";
  const token = useStoredToken();
  const [balance, setBalance] = useState<any>(null);
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [pixKey, setPixKey] = useState("");
  const [amount, setAmount] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [bal, list] = await Promise.all([
        api(token, `${base}/balance`),
        api(token, `${base}/payouts?limit=20`),
      ]);
      setBalance(bal);
      setPayouts(list.data ?? []);
      setError("");
    } catch (err: any) {
      setError(err?.message || "Não foi possível carregar seus pagamentos.");
    } finally {
      setLoaded(true);
    }
  }, [token, base]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function requestPayout() {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const parsed = amount.trim() ? Math.round(Number(amount.replace(",", ".")) * 100) : undefined;
      if (parsed !== undefined && (!Number.isFinite(parsed) || parsed <= 0)) {
        throw new Error("Informe um valor de saque válido ou deixe em branco para sacar tudo.");
      }
      await api(token, `${base}/payouts`, {
        method: "POST",
        body: JSON.stringify({ pixKey: pixKey.trim() || undefined, amount: parsed }),
      });
      setMessage("Saque solicitado. O admin revisa, paga manualmente e confirma aqui.");
      setPixKey("");
      setAmount("");
      await load();
    } catch (err: any) {
      setError(err?.message || "Não foi possível solicitar o saque.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <div className={styles.error}>Faça login para acessar esta área.</div>;
  if (!loaded) return <div className={styles.loading}>Carregando...</div>;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {message && <div className={styles.empty} role="status"><p>{message}</p></div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      {balance && (
        <section className={styles.empty} style={{ textAlign: "left" }}>
          <h2>Seu saldo</h2>
          <p>
            Disponível para saque: <strong>{money(balance.available)}</strong>
            {" · "}em garantia: {money(balance.pending)}
            {balance.nextReleaseAt ? ` (próxima liberação em ${formatDate(balance.nextReleaseAt)})` : ""}
            {" · "}reservado em saque: {money(balance.reserved)}
            {" · "}já pago: {money(balance.paid)}
          </p>
          <p>
            {kind === "affiliate"
              ? `A comissão fica em garantia por ${balance.guaranteeDays} dia(s) após a venda (janela de reembolso) e depois vira saldo sacável.`
              : `O valor líquido da venda (total menos a taxa da plataforma e a comissão do afiliado) fica em garantia por ${balance.guaranteeDays} dia(s) e depois vira saldo sacável.`}
          </p>
          {balance.payoutDataComplete === false && (
            <p role="alert">
              Antes de sacar, complete seus dados de recebimento (CPF/CNPJ, endereço e chave Pix)
              em Conta → Perfil. Falta: {(balance.payoutDataMissing ?? []).map((m: any) => m.label).join(", ")}.
            </p>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", maxWidth: 640 }}>
            <input
              style={{ ...inputStyle, flex: "1 1 260px" }}
              value={pixKey}
              onChange={(e) => setPixKey(e.target.value)}
              placeholder="Chave Pix para receber"
              aria-label="Chave Pix para receber"
            />
            <input
              style={{ ...inputStyle, flex: "0 1 180px" }}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Valor (vazio = tudo)"
              aria-label="Valor do saque em reais, vazio para sacar tudo"
              inputMode="decimal"
            />
            <button
              type="button"
              className={`${styles.button} ${styles.buttonPrimary}`}
              disabled={busy || balance.available <= 0}
              onClick={() => void requestPayout()}
            >
              Solicitar saque{amount.trim() ? "" : ` de ${money(balance.available)}`}
            </button>
          </div>
        </section>
      )}
      <section className={styles.empty} style={{ textAlign: "left" }}>
        <h2>Histórico de saques</h2>
        {payouts.length === 0 ? (
          <p>Nenhuma solicitação de saque ainda.</p>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {payouts.map((payout) => (
              <div key={payout.id} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <strong>{money(payout.amount)}</strong>
                <span className={styles.status}>{statusLabels[payout.status] ?? payout.status}</span>
                <span className={styles.muted}>
                  solicitado em {formatDate(payout.createdAt)}
                  {payout.paidAt ? ` · pago em ${formatDate(payout.paidAt)}` : ""}
                  {payout.rejectionReason ? ` · motivo: ${payout.rejectionReason}` : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function AffiliatePayouts() {
  return <PayoutsPanel kind="affiliate" />;
}

export function ProducerPayouts() {
  return <PayoutsPanel kind="producer" />;
}

/** Fila de saques para o admin aprovar, recusar e confirmar pagamento manual. */
export function AdminPayouts() {
  const token = useStoredToken();
  const [payouts, setPayouts] = useState<Payout[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const list = await api(token, "/admin/payouts?limit=50");
      setPayouts(list.data ?? []);
      setError("");
    } catch (err: any) {
      setError(err?.message || "Não foi possível carregar os saques.");
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function act(id: string, action: "approve" | "reject" | "mark-paid") {
    let body: Record<string, string> = {};
    if (action === "reject") {
      const reason = window.prompt("Motivo da recusa (o solicitante verá):") ?? "";
      body = { reason };
    }
    if (action === "mark-paid" && !window.confirm("Você já pagou este saque manualmente (Pix/transferência)?")) {
      return;
    }
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await api(token, `/admin/payouts/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      setMessage(
        action === "approve" ? "Saque aprovado." : action === "reject" ? "Saque recusado e saldo devolvido." : "Saque marcado como pago.",
      );
      await load();
    } catch (err: any) {
      setError(err?.message || "Não foi possível concluir.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <div className={styles.error}>Faça login para acessar esta área.</div>;
  if (!loaded) return <div className={styles.loading}>Carregando...</div>;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {message && <div className={styles.empty} role="status"><p>{message}</p></div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      <section className={styles.empty} style={{ textAlign: "left" }}>
        <h2>Solicitações de saque</h2>
        <p>
          Fluxo manual: aprove, pague fora da plataforma (Pix/transferência para a chave
          informada) e só então marque como pago.
        </p>
        {payouts.length === 0 ? (
          <p>Nenhuma solicitação de saque.</p>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {payouts.map((payout) => (
              <div key={payout.id} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <strong>{money(payout.amount)}</strong>
                <span className={styles.status}>{statusLabels[payout.status] ?? payout.status}</span>
                <span className={styles.muted}>
                  {payout.kind === "PRODUCER" ? "Produtor" : "Afiliado"}:{" "}
                  {payout.producer?.name ?? payout.affiliate?.user?.name ?? "—"} ({payout.producer?.email ?? payout.affiliate?.user?.email ?? "—"})
                  {" · "}Pix: {payout.pixKey || "não informada"}
                  {" · "}{formatDate(payout.createdAt)}
                </span>
                {payout.status === "REQUESTED" && (
                  <>
                    <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void act(payout.id, "approve")}>Aprovar</button>
                    <button type="button" className={styles.button} disabled={busy} onClick={() => void act(payout.id, "reject")}>Recusar</button>
                  </>
                )}
                {payout.status === "APPROVED" && (
                  <>
                    <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void act(payout.id, "mark-paid")}>Marcar como pago</button>
                    <button type="button" className={styles.button} disabled={busy} onClick={() => void act(payout.id, "reject")}>Recusar</button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

const toggleLabels: Record<string, { title: string; help: string }> = {
  registrationsOpen: { title: "Cadastros abertos", help: "Permite criar novas contas." },
  checkoutEnabled: { title: "Checkout ativo", help: "Permite novas compras." },
  affiliateApplicationsOpen: { title: "Candidaturas de afiliados", help: "Permite afiliados se candidatarem a programas." },
};

/** Configurações do admin: ambiente (somente leitura) + toggles persistidos. */
export function AdminSettings() {
  const token = useStoredToken();
  const [data, setData] = useState<any>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setData(await api(token, "/admin/settings"));
      setError("");
    } catch (err: any) {
      setError(err?.message || "Não foi possível carregar as configurações.");
    } finally {
      setLoaded(true);
    }
  }, [token]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [load]);

  async function toggle(key: string, value: boolean) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      setData(await api(token, "/admin/settings", { method: "PUT", body: JSON.stringify({ [key]: value }) }));
      setMessage("Configuração atualizada.");
    } catch (err: any) {
      setError(err?.message || "Não foi possível atualizar.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <div className={styles.error}>Faça login para acessar esta área.</div>;
  if (!loaded) return <div className={styles.loading}>Carregando...</div>;
  if (!data) return <div className={styles.error}>{error || "Não foi possível carregar."}</div>;

  const env = data.environment ?? {};
  const envRows: Array<[string, string]> = [
    ["Ambiente", String(env.nodeEnv ?? "—")],
    ["Gateway de pagamento", `${env.paymentProvider ?? "mock"}${env.paymentConfigured ? " (configurado)" : " (sem credencial real)"}`],
    ["Storage de arquivos", `${env.storageProvider ?? "local"}${env.storageConfigured ? " (configurado)" : " (local)"}`],
    ["E-mail (SMTP)", env.smtpConfigured ? "Configurado" : "Não configurado"],
    ["Redis", env.redisConfigured ? "Configurado" : "Não configurado"],
    ["Domínio web (CORS)", env.webOriginConfigured ? "Configurado" : "Não configurado"],
    ["Garantia da comissão", `${env.commissionGuaranteeDays ?? 7} dia(s)`],
  ];

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {message && <div className={styles.empty} role="status"><p>{message}</p></div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      <section className={styles.empty} style={{ textAlign: "left" }}>
        <h2>Operação da plataforma</h2>
        <div style={{ display: "grid", gap: 12 }}>
          {Object.entries(toggleLabels).map(([key, label]) => (
            <label key={key} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <input
                type="checkbox"
                checked={Boolean(data.toggles?.[key])}
                disabled={busy}
                onChange={(e) => void toggle(key, e.target.checked)}
              />
              <span>
                <strong>{label.title}</strong>
                <span className={styles.muted}> — {label.help}</span>
              </span>
            </label>
          ))}
        </div>
      </section>
      <section className={styles.empty} style={{ textAlign: "left" }}>
        <h2>Infraestrutura (somente leitura)</h2>
        <p>
          Estes itens são definidos por variáveis de ambiente no servidor e não podem
          ser alterados por aqui. Segredos nunca são exibidos.
        </p>
        <div style={{ display: "grid", gap: 8 }}>
          {envRows.map(([name, value]) => (
            <div key={name} style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <strong style={{ minWidth: 220 }}>{name}</strong>
              <span className={styles.muted}>{value}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

type AdminUser = {
  id: string;
  name: string;
  email: string;
  status: string;
  roles: string[];
  createdAt: string;
};

/** Usuários do admin: suspender/reativar preservando os dados. */
export function AdminUsers() {
  const token = useStoredToken();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (search.trim()) params.set("q", search.trim());
      const list = await api(token, `/admin/users?${params}`);
      setUsers(list.data ?? []);
      setError("");
    } catch (err: any) {
      setError(err?.message || "Não foi possível carregar os usuários.");
    } finally {
      setLoaded(true);
    }
  }, [token, search]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 350 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  async function act(user: AdminUser, action: "suspend" | "reactivate") {
    let body: Record<string, string> = {};
    if (action === "suspend") {
      const reason = window.prompt(`Motivo da suspensão de ${user.email} (fica registrado):`) ?? "";
      if (!window.confirm(`Suspender ${user.email}? A pessoa perde o acesso na hora, mas os dados são preservados.`)) return;
      body = { reason };
    }
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await api(token, `/admin/users/${user.id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      setMessage(action === "suspend" ? "Usuário suspenso e sessões revogadas." : "Usuário reativado.");
      await load();
    } catch (err: any) {
      setError(err?.message || "Não foi possível concluir.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) return <div className={styles.error}>Faça login para acessar esta área.</div>;
  if (!loaded) return <div className={styles.loading}>Carregando...</div>;

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {message && <div className={styles.empty} role="status"><p>{message}</p></div>}
      {error && <div className={styles.error} role="alert">{error}</div>}
      <section className={styles.empty} style={{ textAlign: "left" }}>
        <h2>Usuários</h2>
        <p>Suspender bloqueia login e ações na hora, sem apagar dados. Reativar devolve o acesso.</p>
        <input
          style={{ ...inputStyle, width: "100%", maxWidth: 420, marginBottom: 14 }}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome ou e-mail"
          aria-label="Buscar usuários"
        />
        {users.length === 0 ? (
          <p>Nenhum usuário encontrado.</p>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {users.map((user) => (
              <div key={user.id} style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                <strong>{user.name}</strong>
                <span className={styles.muted}>{user.email} · {user.roles.join(", ")}</span>
                <span className={styles.status}>
                  {user.status === "ACTIVE" ? "Ativo" : user.status === "SUSPENDED" ? "Suspenso" : user.status === "DELETED" ? "Excluído" : user.status}
                </span>
                {user.status === "ACTIVE" && !user.roles.includes("ADMIN") && (
                  <button type="button" className={styles.button} disabled={busy} onClick={() => void act(user, "suspend")}>Suspender</button>
                )}
                {user.status === "SUSPENDED" && (
                  <button type="button" className={`${styles.button} ${styles.buttonPrimary}`} disabled={busy} onClick={() => void act(user, "reactivate")}>Reativar</button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
