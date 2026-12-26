"use client";

/**
 * Dashboard premium (produtor / afiliado / admin) sobre os agregados
 * reais de GET /dashboards/*. Nenhum número é inventado: sem dado, o
 * estado vazio diz isso. Período 7/30/90 dias com comparação contra a
 * janela anterior; produtor pode filtrar por organização.
 */
import { useEffect, useMemo, useState } from "react";
import styles from "./PremiumDashboard.module.css";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

export type DashboardKind = "producer" | "affiliate" | "admin";

const TITLES: Record<DashboardKind, { kicker: string; title: string }> = {
  producer: { kicker: "Performance", title: "Receita em movimento" },
  affiliate: { kicker: "Performance", title: "Seu alcance, seu retorno" },
  admin: { kicker: "Plataforma", title: "O pulso da TZ Store" },
};

function money(cents?: number | null) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format((cents ?? 0) / 100);
}
function num(value?: number | null) {
  return new Intl.NumberFormat("pt-BR").format(value ?? 0);
}
function pct(rate?: number | null) {
  if (rate === null || rate === undefined) return "—";
  return `${(rate * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}
function deltaLabel(delta?: number | null) {
  if (delta === null || delta === undefined) return "sem base anterior";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${(delta * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% vs. período anterior`;
}
function shortDate(iso?: string) {
  if (!iso) return "—";
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(date);
}

type DailyPoint = { date: string; revenue?: number; sales?: number; clicks?: number; commission?: number };

function Chart({ daily, kind }: { daily: DailyPoint[]; kind: DashboardKind }) {
  const valueOf = (point: DailyPoint) =>
    kind === "affiliate" ? (point.commission ?? 0) : (point.revenue ?? 0);
  const max = Math.max(1, ...daily.map(valueOf));
  const width = 720;
  const height = 180;
  const step = daily.length > 1 ? width / (daily.length - 1) : width;
  const points = daily.map((point, index) => {
    const x = index * step;
    const y = height - 12 - (valueOf(point) / max) * (height - 32);
    return `${x},${y}`;
  });
  const area = `0,${height} ${points.join(" ")} ${width},${height}`;
  const total = daily.reduce((sum, point) => sum + valueOf(point), 0);
  return (
    <figure className={styles.chart} aria-label={`Gráfico diário, total de ${money(total)} no período`}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img">
        <defs>
          <linearGradient id={`tz-area-${kind}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#8b7cf6" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#8b7cf6" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((fraction) => (
          <line key={fraction} x1="0" x2={width} y1={height * fraction} y2={height * fraction} className={styles.gridLine} />
        ))}
        <polygon points={area} fill={`url(#tz-area-${kind})`} />
        <polyline points={points.join(" ")} className={styles.line} />
        {daily.map((point, index) =>
          index === daily.length - 1 ? (
            <circle key={point.date} cx={index * step} cy={height - 12 - (valueOf(point) / max) * (height - 32)} r="4" className={styles.dot} />
          ) : null,
        )}
      </svg>
      <figcaption className={styles.chartAxis}>
        <span>{daily[0] ? shortDate(daily[0].date) : ""}</span>
        <span>{kind === "affiliate" ? "Comissão por dia" : "Receita por dia"}</span>
        <span>{daily[daily.length - 1] ? shortDate(daily[daily.length - 1].date) : ""}</span>
      </figcaption>
    </figure>
  );
}

function Kpi({ label, value, delta, hint }: { label: string; value: string; delta?: number | null; hint?: string }) {
  return (
    <article className={styles.kpi}>
      <span className={styles.kpiLabel}>{label}</span>
      <strong className={styles.kpiValue}>{value}</strong>
      <small className={delta !== undefined && delta !== null && delta < 0 ? styles.deltaDown : styles.deltaUp}>
        {delta !== undefined ? deltaLabel(delta) : hint}
      </small>
    </article>
  );
}

function Bars({ rows }: { rows: Array<{ label: string; value: number; display: string; sub?: string }> }) {
  const max = Math.max(1, ...rows.map((row) => row.value));
  if (!rows.length) return <p className={styles.empty}>Nada registrado neste período ainda.</p>;
  return (
    <ul className={styles.bars}>
      {rows.map((row) => (
        <li key={row.label}>
          <div className={styles.barHead}>
            <span>{row.label}</span>
            <strong>{row.display}</strong>
          </div>
          <div className={styles.barTrack} aria-hidden="true">
            <span style={{ width: `${Math.max(2, (row.value / max) * 100)}%` }} />
          </div>
          {row.sub ? <small className={styles.barSub}>{row.sub}</small> : null}
        </li>
      ))}
    </ul>
  );
}

export default function PremiumDashboard({ kind }: { kind: DashboardKind }) {
  const [days, setDays] = useState(30);
  const [organizationId, setOrganizationId] = useState("");
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: string; data: any; error: string } | null>(null);
  const [copied, setCopied] = useState("");
  const key = `${kind}:${days}:${organizationId}:${reload}`;
  const data = result?.data ?? null;
  const error = result?.key === key ? result.error : "";
  const loading = result?.key !== key;

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ days: String(days) });
    if (kind === "producer" && organizationId) params.set("organizationId", organizationId);
    fetch(`${API}/dashboards/${kind}?${params}`)
      .then(async (response) => {
        const json = await response.json().catch(() => null);
        if (!response.ok) {
          throw new Error(apiErrorMessage(response.status, json, "Não foi possível carregar o dashboard."));
        }
        return json;
      })
      .then((json) => {
        if (active) setResult({ key, data: json, error: "" });
      })
      .catch((loadError) => {
        if (active) {
          setResult((previous) => ({
            key,
            data: previous?.data ?? null,
            error: loadError instanceof Error ? loadError.message : "Não foi possível carregar o dashboard.",
          }));
        }
      });
    return () => {
      active = false;
    };
  }, [days, kind, organizationId, key]);

  const organizations = useMemo(() => data?.organizations ?? [], [data]);
  const totals = data?.totals;
  const deltas = data?.deltas ?? {};

  async function copyLink(code: string, slug?: string | null) {
    const url = `${window.location.origin}/product/${slug ?? ""}?ref=${code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(code);
      window.setTimeout(() => setCopied(""), 2000);
    } catch {
      setCopied("");
    }
  }

  return (
    <section className={styles.shell} aria-label={TITLES[kind].title}>
      <header className={styles.head}>
        <div>
          <span className={styles.kicker}>{TITLES[kind].kicker}</span>
          <h2 className={styles.title}>{TITLES[kind].title}</h2>
          {data?.period ? (
            <p className={styles.period}>
              {shortDate(data.period.from)} — {shortDate(data.period.to)} · comparado ao período anterior
            </p>
          ) : null}
        </div>
        <div className={styles.controls}>
          {kind === "producer" && organizations.length > 1 ? (
            <label className={styles.selectLabel}>
              Organização
              <select
                value={organizationId}
                onChange={(event) => setOrganizationId(event.target.value)}
                aria-label="Filtrar por organização"
              >
                <option value="">Todas</option>
                {organizations.map((org: any) => (
                  <option key={org.id} value={org.id}>{org.name}</option>
                ))}
              </select>
            </label>
          ) : null}
          <div className={styles.periods} role="group" aria-label="Período">
            {[7, 30, 90].map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={days === option}
                className={days === option ? styles.periodActive : styles.periodButton}
                onClick={() => setDays(option)}
              >
                {option}d
              </button>
            ))}
          </div>
        </div>
      </header>

      {error ? (
        <div className={styles.error} role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setReload((value) => value + 1)}>Tentar de novo</button>
        </div>
      ) : loading && !data ? (
        <div className={styles.skeletonWrap} aria-busy="true" aria-label="Carregando dashboard">
          {[0, 1, 2, 3].map((item) => <div key={item} className={styles.skeleton} />)}
          <div className={`${styles.skeleton} ${styles.skeletonChart}`} />
        </div>
      ) : !totals ? (
        <p className={styles.empty}>
          {kind === "affiliate"
            ? "Ative seu perfil de afiliado para ver cliques, vendas e comissões aqui."
            : "Sem dados para mostrar neste período."}
        </p>
      ) : (
        <div className={loading ? styles.refreshing : undefined}>
          <div className={styles.kpis}>
            {kind === "producer" && (
              <>
                <Kpi label="Receita" value={money(totals.revenue)} delta={deltas.revenue} />
                <Kpi label="Líquido do produtor" value={money(totals.producerNet)} delta={deltas.producerNet} />
                <Kpi label="Vendas" value={num(totals.sales)} delta={deltas.sales} />
                <Kpi label="Clientes" value={num(totals.customers)} delta={deltas.customers} />
                <Kpi label="Conversão" value={pct(totals.conversionRate)} hint={`${num(totals.paidOrders)} de ${num(totals.orders)} pedidos`} />
                <Kpi label="Ticket médio" value={totals.averageTicket ? money(totals.averageTicket) : "—"} hint={`${num(totals.publishedProducts)} produtos publicados`} />
              </>
            )}
            {kind === "affiliate" && (
              <>
                <Kpi label="Comissão no período" value={money(totals.commission)} delta={deltas.commission} />
                <Kpi label="Saldo disponível" value={money(totals.balance?.available)} hint={`${money(totals.balance?.pending)} em garantia`} />
                <Kpi label="Cliques" value={num(totals.clicks)} delta={deltas.clicks} />
                <Kpi label="Vendas atribuídas" value={num(totals.sales)} delta={deltas.sales} />
                <Kpi label="Conversão" value={pct(totals.conversionRate)} hint="cliques que viraram venda" />
                <Kpi label="Já sacado" value={money(totals.balance?.paid)} hint={`${num(totals.activeLinks)} links ativos`} />
              </>
            )}
            {kind === "admin" && (
              <>
                <Kpi label="Receita da plataforma" value={money(totals.platformFees)} delta={deltas.platformFees} />
                <Kpi label="GMV" value={money(totals.revenue)} delta={deltas.revenue} />
                <Kpi label="MRR" value={money(data.saas?.mrr)} hint={`${num(data.saas?.totalSubscriptions)} assinaturas`} />
                <Kpi label="Vendas" value={num(totals.sales)} delta={deltas.sales} />
                <Kpi label="Novos usuários" value={num(totals.newUsers)} delta={deltas.newUsers} />
                <Kpi label="Falhas de pagamento" value={num(data.saas?.paymentFailuresInPeriod)} hint={`${num(data.saas?.cancellationsInPeriod)} cancelamentos no período`} />
              </>
            )}
          </div>

          <Chart daily={data.daily ?? []} kind={kind} />

          <div className={styles.columns}>
            {kind === "producer" && (
              <>
                <article className={styles.panel}>
                  <h3>Produtos que mais vendem</h3>
                  <Bars rows={(data.topProducts ?? []).map((p: any) => ({
                    label: p.name, value: p.revenue, display: money(p.revenue),
                    sub: `${num(p.sales)} vendas · líquido ${money(p.producerNet)}`,
                  }))} />
                </article>
                <article className={styles.panel}>
                  <h3>Origem das vendas</h3>
                  <Bars rows={(data.origin ?? []).map((o: any) => ({
                    label: o.label, value: o.revenue, display: money(o.revenue), sub: `${num(o.sales)} vendas`,
                  }))} />
                  <h3 className={styles.panelSubTitle}>Afiliados em destaque</h3>
                  <Bars rows={(data.affiliatePerformance ?? []).map((a: any) => ({
                    label: a.name, value: a.revenue, display: money(a.revenue),
                    sub: `${num(a.sales)} vendas · comissão ${money(a.commission)} · conversão ${pct(a.conversionRate)}`,
                  }))} />
                </article>
                <article className={styles.panel}>
                  <h3>Transações recentes</h3>
                  {(data.recentTransactions ?? []).length ? (
                    <ul className={styles.rows}>
                      {data.recentTransactions.map((sale: any) => (
                        <li key={sale.id}>
                          <span>{sale.product?.name ?? "Produto"}<small>{shortDate(sale.createdAt)}</small></span>
                          <strong>{money(sale.amount)}<small>líquido {money(sale.producerNet)}</small></strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.empty}>Nenhuma venda ainda. Quando a primeira cair, ela aparece aqui.</p>}
                  {data.subscription ? (
                    <div className={styles.planBox}>
                      <span>Plano atual</span>
                      <strong>{data.subscription.effectivePlan?.name ?? "Gratuito"}</strong>
                      <small>
                        {num(data.subscription.usage?.products)} produtos
                        {data.subscription.limits?.maxProducts ? ` de ${num(data.subscription.limits.maxProducts)}` : ""} ·{" "}
                        {num(data.subscription.usage?.salesThisMonth)} vendas no mês
                        {data.subscription.limits?.maxSalesPerMonth ? ` de ${num(data.subscription.limits.maxSalesPerMonth)}` : ""}
                      </small>
                    </div>
                  ) : null}
                </article>
              </>
            )}

            {kind === "affiliate" && (
              <>
                <article className={styles.panel}>
                  <h3>Seus links</h3>
                  {(data.topLinks ?? []).length ? (
                    <ul className={styles.rows}>
                      {data.topLinks.map((link: any) => (
                        <li key={link.id}>
                          <span>
                            {link.product?.name ?? "Produto"}
                            <small>{num(link.clicks)} cliques · {num(link.sales)} vendas · {pct(link.conversionRate)}</small>
                          </span>
                          <button type="button" className={styles.copyButton} onClick={() => void copyLink(link.code, link.product?.slug)}>
                            {copied === link.code ? "Copiado" : "Copiar link"}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.empty}>Nenhum link ainda. Aprove um produto e gere seu primeiro link.</p>}
                </article>
                <article className={styles.panel}>
                  <h3>Comissões recentes</h3>
                  {(data.recentCommissions ?? []).length ? (
                    <ul className={styles.rows}>
                      {data.recentCommissions.map((commission: any) => (
                        <li key={commission.id}>
                          <span>{commission.sale?.product?.name ?? "Produto"}<small>{shortDate(commission.createdAt)} · {commission.status}</small></span>
                          <strong>{money(commission.amount)}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.empty}>Nenhuma comissão ainda.</p>}
                  <h3 className={styles.panelSubTitle}>Solicitações</h3>
                  <Bars rows={Object.entries(data.applicationCounts ?? {}).map(([label, value]) => ({
                    label, value: Number(value), display: num(Number(value)),
                  }))} />
                </article>
                <article className={styles.panel}>
                  <h3>Histórico financeiro</h3>
                  <Bars rows={[
                    { label: "Disponível", value: totals.balance?.available ?? 0, display: money(totals.balance?.available) },
                    { label: "Em garantia", value: totals.balance?.pending ?? 0, display: money(totals.balance?.pending) },
                    { label: "Reservado em saque", value: totals.balance?.reserved ?? 0, display: money(totals.balance?.reserved) },
                    { label: "Já sacado", value: totals.balance?.paid ?? 0, display: money(totals.balance?.paid) },
                  ]} />
                </article>
              </>
            )}

            {kind === "admin" && (
              <>
                <article className={styles.panel}>
                  <h3>Assinaturas e planos</h3>
                  <Bars rows={(data.plans ?? []).map((plan: any) => ({
                    label: plan.name, value: plan.subscriptions, display: num(plan.subscriptions),
                    sub: plan.isFree ? "gratuito" : `${money(plan.priceMonthlyCents)}/mês`,
                  }))} />
                  <p className={styles.note}>
                    MRR {money(data.saas?.mrr)} · em atraso {money(data.saas?.pastDueMrr)} · trial {num(data.saas?.trialing)} ·
                    churn no período {pct(data.saas?.churnRate)}
                  </p>
                </article>
                <article className={styles.panel}>
                  <h3>Produtos que mais vendem</h3>
                  <Bars rows={(data.topProducts ?? []).map((p: any) => ({
                    label: p.name, value: p.revenue, display: money(p.revenue), sub: `${num(p.sales)} vendas`,
                  }))} />
                </article>
                <article className={styles.panel}>
                  <h3>Plataforma</h3>
                  <Bars rows={[
                    { label: "Usuários", value: totals.users, display: num(totals.users) },
                    { label: "Produtores", value: totals.producers, display: num(totals.producers) },
                    { label: "Afiliados", value: totals.affiliates, display: num(totals.affiliates) },
                    { label: "Clientes", value: totals.customers, display: num(totals.customers) },
                    { label: "Produtos", value: totals.products, display: num(totals.products) },
                    { label: "Organizações", value: totals.organizations, display: num(totals.organizations) },
                  ]} />
                  <h3 className={styles.panelSubTitle}>Auditoria recente</h3>
                  {(data.recentLogs ?? []).length ? (
                    <ul className={styles.rows}>
                      {data.recentLogs.map((log: any) => (
                        <li key={log.id}>
                          <span>{log.action}<small>{log.entity ?? "—"}</small></span>
                          <strong>{shortDate(log.createdAt)}</strong>
                        </li>
                      ))}
                    </ul>
                  ) : <p className={styles.empty}>Sem registros de auditoria.</p>}
                </article>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
