"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import styles from "./Plans.module.css";
import { apiErrorMessage } from "../../lib/api-error";
import { hasSessionFlag } from "../../lib/api-session";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Plan = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  priceMonthlyCents: number;
  priceYearlyCents?: number | null;
  currency: string;
  maxProducts?: number | null;
  maxAffiliates?: number | null;
  maxSalesPerMonth?: number | null;
  reportsAccess: boolean;
  advancedReports: boolean;
  feePixPercent?: number | null;
  feePixFixedCents?: number | null;
  feeCardPercent?: number | null;
  feeCardFixedCents?: number | null;
  trialDays: number;
  isFree: boolean;
  // Destaque só aparece se a API marcar o plano; nunca inventado no front.
  isRecommended?: boolean | null;
};

function brl(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function limit(value: number | null | undefined, label: string) {
  return value === null || value === undefined ? `${label} ilimitados` : `Até ${value} ${label}`;
}

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

export default function PlansPage() {
  const loggedIn = useSyncExternalStore(
    subscribeToken,
    hasSessionFlag,
    () => false,
  );
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState("");
  const [interval, setBillingInterval] = useState<"MONTHLY" | "YEARLY">("MONTHLY");

  const fetchPlans = useCallback(() => {
    fetch(`${API}/plans`)
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(apiErrorMessage(res.status, json, "Não foi possível carregar os planos."));
        setPlans(json.data ?? []);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Não foi possível carregar os planos."));
  }, []);

  useEffect(() => {
    fetchPlans();
  }, [fetchPlans]);

  function retry() {
    setError("");
    setPlans(null);
    fetchPlans();
  }

  const hasYearly = (plans ?? []).some(
    (p) => p.priceYearlyCents !== null && p.priceYearlyCents !== undefined,
  );
  const loading = !plans && !error;

  return (
    <main className={styles.page}>
      <section className={styles.hero}>
        <p className={styles.eyebrow}>TZ STORE PARA PRODUTORES</p>
        <h1>
          Planos para vender <em>no seu ritmo.</em>
        </h1>
        <p className={styles.lead}>
          Comece no gratuito e evolua quando sua operação pedir. Limites, taxas e
          recursos de cada plano estão logo abaixo, sem letra miúda.
        </p>
        {hasYearly && (
          <div className={styles.toggle} role="group" aria-label="Período de cobrança">
            <button
              type="button"
              aria-pressed={interval === "MONTHLY"}
              className={interval === "MONTHLY" ? styles.toggleActive : ""}
              onClick={() => setBillingInterval("MONTHLY")}
            >
              Mensal
            </button>
            <button
              type="button"
              aria-pressed={interval === "YEARLY"}
              className={interval === "YEARLY" ? styles.toggleActive : ""}
              onClick={() => setBillingInterval("YEARLY")}
            >
              Anual
            </button>
          </div>
        )}
      </section>

      {error && (
        <div className={styles.alert} role="alert">
          <p>{error}</p>
          <button type="button" className={styles.retry} onClick={retry}>
            Tentar novamente
          </button>
        </div>
      )}

      {loading && (
        <section
          className={styles.grid}
          aria-label="Carregando planos"
          aria-busy="true"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} className={`${styles.card} ${styles.skeletonCard}`} aria-hidden="true">
              <span className={`${styles.skeleton} ${styles.skeletonTitle}`} />
              <span className={`${styles.skeleton} ${styles.skeletonPrice}`} />
              <span className={styles.skeleton} />
              <span className={styles.skeleton} />
              <span className={`${styles.skeleton} ${styles.skeletonShort}`} />
              <span className={`${styles.skeleton} ${styles.skeletonCta}`} />
            </div>
          ))}
          <span className={styles.srOnly} role="status">
            Carregando planos…
          </span>
        </section>
      )}

      {plans && plans.length === 0 && (
        <div className={styles.empty} role="status">
          <p className={styles.emptyTitle}>Nenhum plano publicado no momento.</p>
          <p className={styles.emptyText}>
            Quando os planos estiverem disponíveis, eles aparecem aqui com
            limites, taxas e recursos.
          </p>
        </div>
      )}

      {plans && plans.length > 0 && (
        <section className={styles.grid} aria-label="Planos disponíveis">
          {plans.map((plan, index) => {
            const yearlyAvailable = plan.priceYearlyCents != null;
            const useYearly = interval === "YEARLY" && yearlyAvailable;
            const price = useYearly ? (plan.priceYearlyCents as number) : plan.priceMonthlyCents;
            const period = plan.isFree || price === 0 ? "" : useYearly ? "/ano" : "/mês";
            const recommended = plan.isRecommended === true;
            return (
              <article
                key={plan.id}
                className={`${styles.card} ${recommended ? styles.cardRecommended : ""}`}
                style={{ animationDelay: `${Math.min(index, 5) * 70}ms` }}
              >
                {recommended && <span className={styles.recommendedBadge}>Recomendado</span>}
                <h2>{plan.name}</h2>
                {plan.description && <p className={styles.description}>{plan.description}</p>}
                <p className={styles.price}>
                  {price === 0 ? "Grátis" : brl(price)}
                  {period && <span>{period}</span>}
                </p>
                {interval === "YEARLY" && !yearlyAvailable && !plan.isFree && price !== 0 && (
                  <p className={styles.periodNote}>Preço mensal — plano anual não configurado.</p>
                )}
                {plan.trialDays > 0 && !plan.isFree && (
                  <p className={styles.trial}>{plan.trialDays} dias de teste grátis</p>
                )}
                <ul className={styles.features}>
                  <li>{limit(plan.maxProducts, "produtos")}</li>
                  <li>{limit(plan.maxAffiliates, "afiliados aprovados")}</li>
                  <li>
                    {plan.maxSalesPerMonth == null
                      ? "Vendas ilimitadas por mês"
                      : `Até ${plan.maxSalesPerMonth} vendas por mês`}
                  </li>
                  <li>
                    {plan.advancedReports
                      ? "Relatórios avançados"
                      : plan.reportsAccess
                        ? "Relatórios de vendas"
                        : "Sem relatórios"}
                  </li>
                  {plan.feePixPercent != null && (
                    <li>
                      Taxa Pix {String(plan.feePixPercent).replace(".", ",")}%
                      {plan.feePixFixedCents != null ? ` + ${brl(plan.feePixFixedCents)}` : ""} por venda
                    </li>
                  )}
                  {plan.feeCardPercent != null && (
                    <li>
                      Taxa cartão {String(plan.feeCardPercent).replace(".", ",")}%
                      {plan.feeCardFixedCents != null ? ` + ${brl(plan.feeCardFixedCents)}` : ""} por venda
                    </li>
                  )}
                </ul>
                <Link
                  className={styles.cta}
                  href={loggedIn ? `/producer/billing?plan=${plan.id}` : "/register"}
                >
                  {plan.isFree ? "Começar grátis" : `Assinar ${plan.name}`}
                </Link>
              </article>
            );
          })}
        </section>
      )}

      <p className={styles.footnote}>
        A assinatura pertence à sua organização na TZ Store. Upgrade vale na hora,
        downgrade e cancelamento valem no fim do ciclo atual.
      </p>
    </main>
  );
}
