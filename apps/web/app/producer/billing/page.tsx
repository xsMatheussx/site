"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import styles from "./Billing.module.css";
import { apiErrorMessage } from "../../../lib/api-error";
import { getSessionSnapshot } from "../../../lib/api-session";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Plan = {
  id: string;
  name: string;
  priceMonthlyCents: number;
  priceYearlyCents?: number | null;
  maxProducts?: number | null;
  maxAffiliates?: number | null;
  maxSalesPerMonth?: number | null;
  trialDays: number;
  isFree: boolean;
};

type Subscription = {
  id: string;
  status: string;
  billingInterval: string;
  currentPeriodEnd: string;
  trialEndsAt?: string | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt?: string | null;
  plan: Plan;
  pendingPlan?: Plan | null;
} | null;

type Invoice = {
  id: string;
  kind: string;
  status: string;
  amountCents: number;
  description?: string | null;
  dueAt: string;
  paidAt?: string | null;
  plan?: { name: string };
  checkoutUrl?: string | null;
};

type Current = {
  organization: { id: string; name: string };
  myRole: string | null;
  subscription: Subscription;
  effectivePlan: Plan | null;
  fallbackFree: boolean;
  usage: { products: number; affiliates: number; salesThisMonth: number };
  gateway?: { configured: boolean; mode: string; detail: string };
};

function brl(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function date(value?: string | null) {
  return value ? new Date(value).toLocaleDateString("pt-BR") : "—";
}

const STATUS_LABEL: Record<string, string> = {
  TRIALING: "Em teste grátis",
  ACTIVE: "Ativa",
  PAST_DUE: "Aguardando pagamento",
  CANCELED: "Cancelada",
  EXPIRED: "Suspensa por falta de pagamento",
  PENDING: "Pendente",
  PAID: "Paga",
  FAILED: "Falhou",
  VOID: "Cancelada",
};

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

export default function ProducerBillingPage() {
  const token = useSyncExternalStore(
    subscribeToken,
    getSessionSnapshot,
    () => "",
  );
  const [orgs, setOrgs] = useState<{ id: string; name: string; myRole: string }[]>([]);
  const [orgId, setOrgId] = useState("");
  const [current, setCurrent] = useState<Current | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [interval, setBillingInterval] = useState<"MONTHLY" | "YEARLY">("MONTHLY");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"credit_card" | "boleto" | "pix">("credit_card");
  const [cardToken, setCardToken] = useState("");

  const call = useCallback(
    async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`${API}${path}`, {
        ...init,
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(init.headers ?? {}),
        },
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(apiErrorMessage(res.status, json, "Algo deu errado. Tente novamente."));
      return json;
    },
    [token],
  );

  const reload = useCallback(
    async (organizationId: string) => {
      const [cur, inv] = await Promise.all([
        call(`/organizations/${organizationId}/billing`),
        call(`/organizations/${organizationId}/billing/invoices?limit=20`),
      ]);
      setCurrent(cur);
      setInvoices(inv.data ?? []);
    },
    [call],
  );

  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const [orgPage, planPage] = await Promise.all([
          call("/organizations?limit=50"),
          call("/plans"),
        ]);
        const list = orgPage.data ?? [];
        setOrgs(list);
        setPlans(planPage.data ?? []);
        if (list.length > 0) {
          setOrgId(list[0].id);
          await reload(list[0].id);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Não foi possível carregar o faturamento.");
      } finally {
        setLoading(false);
      }
    })();
  }, [token, call, reload]);

  async function act(label: string, fn: () => Promise<unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await fn();
      await reload(orgId);
      setMessage(label);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Algo deu errado. Tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <main className={styles.page}>
        <section className={styles.panel}>
          <h1>Faturamento</h1>
          <p>Entre na sua conta para gerenciar o plano da sua organização.</p>
          <Link className={styles.primary} href="/login">Entrar</Link>
        </section>
      </main>
    );
  }

  const sub = current?.subscription;
  const canManage = current?.myRole === "OWNER" || current?.myRole === "ADMIN";
  const hasYearly = plans.some((p) => p.priceYearlyCents != null);

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.eyebrow}>TZ STORE · PRODUTOR</p>
        <h1>Plano e faturamento</h1>
        <p className={styles.lead}>
          A assinatura pertence à sua organização. Upgrade vale na hora; downgrade e
          cancelamento valem no fim do ciclo atual.
        </p>
        {orgs.length > 1 && (
          <label className={styles.orgPicker}>
            Organização
            <select
              value={orgId}
              onChange={async (e) => {
                setOrgId(e.target.value);
                setLoading(true);
                try { await reload(e.target.value); } finally { setLoading(false); }
              }}
            >
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>{o.name} ({o.myRole})</option>
              ))}
            </select>
          </label>
        )}
      </header>

      {error && <p className={styles.alertError} role="alert">{error}</p>}
      {message && <p className={styles.alertOk} role="status">{message}</p>}
      {loading && <p className={styles.muted}>Carregando…</p>}
      {!loading && orgs.length === 0 && (
        <section className={styles.panel}>
          <p>Você ainda não tem uma organização. Ative seu perfil de produtor para criar uma.</p>
          <Link className={styles.primary} href="/producer">Ir para a central do produtor</Link>
        </section>
      )}

      {current && (
        <>
          <section className={styles.panel} aria-label="Assinatura atual">
            <h2>{current.organization.name}</h2>
            <p className={styles.bigPlan}>
              Plano {current.effectivePlan?.name ?? "Gratuito"}
              {current.fallbackFree && sub ? " (limites do gratuito)" : ""}
            </p>
            {sub ? (
              <ul className={styles.facts}>
                <li>Status: {STATUS_LABEL[sub.status] ?? sub.status}</li>
                <li>Ciclo: {sub.billingInterval === "YEARLY" ? "Anual" : "Mensal"}</li>
                <li>Período atual até: {date(sub.currentPeriodEnd)}</li>
                {sub.trialEndsAt && <li>Trial termina em: {date(sub.trialEndsAt)}</li>}
                {sub.graceEndsAt && sub.status === "PAST_DUE" && (
                  <li>Carência de pagamento até: {date(sub.graceEndsAt)}</li>
                )}
                {sub.pendingPlan && (
                  <li>Troca agendada para {sub.pendingPlan.name} no fim do ciclo</li>
                )}
                {sub.cancelAtPeriodEnd && <li>Cancelamento agendado para o fim do ciclo</li>}
              </ul>
            ) : (
              <p className={styles.muted}>Sem assinatura paga: valem os limites do plano gratuito.</p>
            )}

            <div className={styles.usage}>
              {(
                [
                  ["Produtos", current.usage.products, current.effectivePlan?.maxProducts],
                  ["Afiliados aprovados", current.usage.affiliates, current.effectivePlan?.maxAffiliates],
                  ["Vendas neste mês", current.usage.salesThisMonth, current.effectivePlan?.maxSalesPerMonth],
                ] as [string, number, number | null | undefined][]
              ).map(([label, used, max]) => (
                <div key={label} className={styles.usageItem}>
                  <span>{label}</span>
                  <strong>{used}{max == null ? " · ilimitado" : ` / ${max}`}</strong>
                  {max != null && max > 0 && (
                    <div className={styles.bar}>
                      <div style={{ width: `${Math.min(100, (used / max) * 100)}%` }} />
                    </div>
                  )}
                </div>
              ))}
            </div>

            {canManage && sub?.cancelAtPeriodEnd && (
              <button
                type="button" className={styles.primary} disabled={busy}
                onClick={() => act("Cancelamento desfeito. Sua assinatura continua.", () =>
                  call(`/organizations/${orgId}/billing/reactivate`, { method: "POST", body: "{}" }))}
              >
                Desfazer cancelamento
              </button>
            )}
            {canManage && sub && sub.status !== "CANCELED" && sub.status !== "EXPIRED" && !sub.cancelAtPeriodEnd && (
              <button
                type="button" className={styles.danger} disabled={busy}
                onClick={() => act("Assinatura cancelada.", () =>
                  call(`/organizations/${orgId}/billing/cancel`, { method: "POST", body: "{}" }),
                  "Cancelar a assinatura? Plano pago continua até o fim do ciclo; depois valem os limites do gratuito.")}
              >
                Cancelar assinatura
              </button>
            )}
            {!canManage && (
              <p className={styles.muted}>Somente administradores da organização gerenciam a assinatura.</p>
            )}
          </section>

          <section className={styles.panel} aria-label="Trocar de plano">
            <div className={styles.rowBetween}>
              <h2>Planos</h2>
              {hasYearly && (
                <div className={styles.toggle} role="group" aria-label="Período de cobrança">
                  <button type="button" className={interval === "MONTHLY" ? styles.toggleActive : ""} onClick={() => setBillingInterval("MONTHLY")}>Mensal</button>
                  <button type="button" className={interval === "YEARLY" ? styles.toggleActive : ""} onClick={() => setBillingInterval("YEARLY")}>Anual</button>
                </div>
              )}
            </div>
            <div className={styles.planGrid}>
              {plans.map((plan) => {
                const price = interval === "YEARLY" && plan.priceYearlyCents != null
                  ? plan.priceYearlyCents : plan.priceMonthlyCents;
                const isCurrent = current.effectivePlan?.id === plan.id && !current.fallbackFree;
                return (
                  <article key={plan.id} className={styles.planCard}>
                    <h3>{plan.name}</h3>
                    <p className={styles.planPrice}>
                      {price === 0 ? "Grátis" : brl(price)}
                      {price > 0 && <span>{interval === "YEARLY" ? "/ano" : "/mês"}</span>}
                    </p>
                    {plan.trialDays > 0 && !plan.isFree && (
                      <p className={styles.muted}>{plan.trialDays} dias de teste grátis</p>
                    )}
                    <button
                      type="button"
                      className={styles.primary}
                      disabled={busy || !canManage || isCurrent}
                      onClick={() =>
                        act(
                          sub && sub.status !== "CANCELED" && sub.status !== "EXPIRED"
                            ? "Troca de plano registrada."
                            : "Assinatura criada.",
                          () =>
                            call(
                              `/organizations/${orgId}/billing/${sub && sub.status !== "CANCELED" && sub.status !== "EXPIRED" ? "change-plan" : "subscribe"}`,
                              { method: "POST", body: JSON.stringify({ planId: plan.id, billingInterval: interval, paymentMethod, ...(paymentMethod === "credit_card" && cardToken ? { cardToken } : {}) }) },
                            ),
                          `Confirmar o plano ${plan.name} (${price === 0 ? "grátis" : brl(price)}) para ${current.organization.name}?`,
                        )
                      }
                    >
                      {isCurrent ? "Plano atual" : sub ? "Trocar para este" : "Assinar"}
                    </button>
                  </article>
                );
              })}
            </div>
            {current.gateway?.configured ? (
              <div className={styles.rowBetween}>
                <label>
                  Método de pagamento{" "}
                  <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
                    <option value="credit_card">Cartão recorrente</option>
                    <option value="boleto">Boleto recorrente</option>
                    <option value="pix">Pix da fatura (avulso)</option>
                  </select>
                </label>
                {paymentMethod === "credit_card" && (
                  <label>
                    Token do cartão (gerado no gateway){" "}
                    <input value={cardToken} onChange={(e) => setCardToken(e.target.value)} autoComplete="off" placeholder="tok_..." />
                  </label>
                )}
              </div>
            ) : (
              <p className={styles.muted}>
                Cobrança automática ainda não configurada: a fatura fica pendente
                para confirmação da administração.
              </p>
            )}
            <p className={styles.muted}>
              Fatura de plano pago nasce pendente e só é confirmada pelo pagamento
              validado no backend. Nunca digite o número do cartão aqui.{" "}
              <Link href="/plans">Ver detalhes dos planos</Link>
            </p>
          </section>

          <section className={styles.panel} aria-label="Faturas">
            <h2>Faturas</h2>
            {invoices.length === 0 && <p className={styles.muted}>Nenhuma fatura ainda.</p>}
            {invoices.length > 0 && (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr><th>Descrição</th><th>Valor</th><th>Vencimento</th><th>Status</th><th /></tr>
                  </thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td>{inv.description ?? inv.plan?.name ?? inv.kind}</td>
                        <td>{brl(inv.amountCents)}</td>
                        <td>{date(inv.dueAt)}</td>
                        <td>{STATUS_LABEL[inv.status] ?? inv.status}</td>
                        <td>
                          {inv.status === "PENDING" && inv.checkoutUrl && (
                            <a href={inv.checkoutUrl} target="_blank" rel="noreferrer">Pagar fatura</a>
                          )}
                          {inv.status === "PENDING" && canManage && !current.gateway?.configured && (
                            <button
                              type="button" className={styles.small} disabled={busy}
                              onClick={() => act("Pagamento confirmado.", () =>
                                call(`/organizations/${orgId}/billing/invoices/${inv.id}/confirm-payment`, { method: "POST", body: "{}" }))}
                            >
                              Confirmar pagamento
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
