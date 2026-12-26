"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import styles from "./Affiliate.module.css";
import { useStoredToken } from "../components/useStoredToken";
import PaginationControls from "../components/PaginationControls";
import PremiumDashboard from "../components/PremiumDashboard";
import { apiErrorMessage } from "../../lib/api-error";
import { getSessionSnapshot } from "../../lib/api-session";

const API =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

const searchInputStyle = {
  flex: "1 1 260px",
  minHeight: 42,
  padding: "0 13px",
  borderRadius: 11,
  border: "1px solid rgba(255,255,255,.14)",
  background: "rgba(255,255,255,.04)",
  color: "inherit",
  font: "inherit",
  fontSize: 13,
} as const;

type PageMeta = { page: number; limit: number; total: number; pages: number };
const emptyMeta: PageMeta = { page: 1, limit: 20, total: 0, pages: 1 };
function unpack(json: unknown): { data: any[]; meta: PageMeta } {
  const body = json as { data?: any[]; meta?: PageMeta };
  return { data: Array.isArray(body?.data) ? body.data : [], meta: body?.meta ?? emptyMeta };
}

function money(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format((cents || 0) / 100);
}

const statusLabels: Record<string, string> = {
  PENDING: "Pendente",
  AVAILABLE: "Disponível",
  PAID: "Paga",
  CANCELED: "Cancelada",
  APPROVED: "Aprovada",
  ACTIVE: "Ativo",
};

function statusLabel(status?: string) {
  if (!status) return "—";
  return statusLabels[status.toUpperCase()] || status;
}

export default function AffiliatePage() {
  const [opportunities, setOpportunities] = useState<any[]>([]);
  const [loadedSearch, setLoadedSearch] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const authToken = useStoredToken();
  const hasToken = Boolean(authToken);
  const [search, setSearch] = useState("");
  const [links, setLinks] = useState<any[]>([]);
  const [linksSearch, setLinksSearch] = useState("");
  const [sales, setSales] = useState<any[]>([]);
  const [salesSearch, setSalesSearch] = useState("");
  const [commissions, setCommissions] = useState<any[]>([]);
  const [commissionsSearch, setCommissionsSearch] = useState("");
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [opportunitiesPage, setOpportunitiesPage] = useState(1);
  const [opportunitiesMeta, setOpportunitiesMeta] = useState<PageMeta>(emptyMeta);
  const [linksPage, setLinksPage] = useState(1);
  const [linksMeta, setLinksMeta] = useState<PageMeta>(emptyMeta);
  const [salesPage, setSalesPage] = useState(1);
  const [salesMeta, setSalesMeta] = useState<PageMeta>(emptyMeta);
  const [commissionsPage, setCommissionsPage] = useState(1);
  const [commissionsMeta, setCommissionsMeta] = useState<PageMeta>(emptyMeta);
  const loading = loadedSearch !== `${search.trim()}|${opportunitiesPage}`;

  async function downloadCommissionsCsv() {
    const token = getSessionSnapshot();
    if (!token) return;
    try {
      const response = await fetch(`${API}/reports/affiliate/commissions.csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error("Não foi possível exportar as comissões. Confira se sua conta de afiliado está ativa.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tz-comissoes-afiliado.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setMessage(err?.message || "Erro ao exportar as comissões.");
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ page: String(opportunitiesPage), limit: "20" });
      if (search.trim()) params.set("q", search.trim());
      const qs = `?${params}`;
      fetch(`${API}/affiliates/opportunities${qs}`)
      .then(async (response) => {
        const json = await response.json();

        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, json, "Não foi possível carregar as oportunidades.")
          );
        }

        return json;
      })
      .then((json) => { const result = unpack(json); setOpportunities(result.data); setOpportunitiesMeta(result.meta); })
      .catch((err) =>
        setMessage(
          err?.message ||
            "Não foi possível carregar as oportunidades."
        )
      )
        .finally(() => setLoadedSearch(`${search.trim()}|${opportunitiesPage}`));
    }, search ? 350 : 0);
    return () => clearTimeout(timer);
  }, [search, opportunitiesPage]);

  useEffect(() => {
    if (!hasToken) return;
    const token = getSessionSnapshot();
    if (!token) return;
    const timer = setTimeout(() => {
      setSectionsLoading(true);
      const headers = { Authorization: `Bearer ${token}` };
      const qs = (value: string, page: number) => {
        const params = new URLSearchParams({ page: String(page), limit: "20" });
        if (value.trim()) params.set("q", value.trim());
        return `?${params}`;
      };
      Promise.all([
        fetch(`${API}/affiliates/links${qs(linksSearch, linksPage)}`, { headers }).then(async (r) => (r.ok ? r.json() : [])),
        fetch(`${API}/affiliates/sales${qs(salesSearch, salesPage)}`, { headers }).then(async (r) => (r.ok ? r.json() : [])),
        fetch(`${API}/affiliates/commissions${qs(commissionsSearch, commissionsPage)}`, { headers }).then(async (r) => (r.ok ? r.json() : [])),
      ])
        .then(([linkList, saleList, commissionList]) => {
          const linksResult = unpack(linkList);
          const salesResult = unpack(saleList);
          const commissionsResult = unpack(commissionList);
          setLinks(linksResult.data); setLinksMeta(linksResult.meta);
          setSales(salesResult.data); setSalesMeta(salesResult.meta);
          setCommissions(commissionsResult.data); setCommissionsMeta(commissionsResult.meta);
        })
        .catch(() => setMessage("Não foi possível carregar suas seções de afiliado. Tente novamente."))
        .finally(() => setSectionsLoading(false));
    }, 350);
    return () => clearTimeout(timer);
  }, [hasToken, linksSearch, salesSearch, commissionsSearch, linksPage, salesPage, commissionsPage]);

  return (
    <main className={styles.affiliate}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/">
            <span className={styles.logo}>TZ</span>
            <span>TZ Store</span>
          </Link>

          <div className={styles.actions}>
            <Link
              className={styles.buttonSecondary}
              href="/marketplace"
            >
              Marketplace
            </Link>

            <PaginationControls label="oportunidades" page={opportunitiesMeta.page} pages={opportunitiesMeta.pages} total={opportunitiesMeta.total} onPage={setOpportunitiesPage} />

        {hasToken && (
              <button type="button" className={styles.buttonSecondary} onClick={() => void downloadCommissionsCsv()}>
                Exportar comissões (CSV)
              </button>
            )}

            <Link className={styles.button} href="/login">
              Entrar
            </Link>
          </div>
        </div>
      </header>

      <div className={styles.content}>
        <div className={styles.eyebrow}>
          <span className={styles.eyebrowDot} />
          Central de afiliados
        </div>

        <h1 className={styles.title}>
          Encontre produtos para promover.
        </h1>

        <p className={styles.subtitle}>
          Descubra oportunidades e veja quanto cada produto pode
          gerar.
        </p>

        {message && (
          <div className={styles.alert} role="alert">
            {message}
          </div>
        )}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 18px" }}>
          <input
            value={search}
            onChange={(event) => { setSearch(event.target.value); setOpportunitiesPage(1); }}
            placeholder="Buscar oportunidade por produto, slug ou categoria"
            aria-label="Buscar oportunidades"
            style={searchInputStyle}
          />
        </div>

        {loading ? (
          <div className={styles.skeletonGrid}>
            {[1, 2, 3].map((item) => (
              <div
                className={styles.skeletonCard}
                key={item}
                aria-hidden="true"
              />
            ))}
          </div>
        ) : opportunities.length === 0 ? (
          <div className={styles.empty}>
            <h2 className={styles.emptyTitle}>
              {search ? "Nenhuma oportunidade encontrada." : "Nenhuma oportunidade disponível."}
            </h2>

            <p className={styles.emptyText}>
              {search
                ? "Tente outro termo de busca."
                : "Novos programas de afiliados aparecerão aqui quando forem publicados."}
            </p>
          </div>
        ) : (
          <div className={styles.grid}>
            {opportunities.map((item) => (
              <article className={styles.card} key={item.id}>
                <span className={styles.badge}>Ativo</span>

                <h2 className={styles.productName}>
                  {item.product?.name || "Produto sem nome"}
                </h2>

                <p className={styles.commission}>
                  Comissão:{" "}
                  {item.commissionType === "PERCENTAGE"
                    ? `${item.commissionValue}%`
                    : `R$ ${(item.commissionValue / 100).toFixed(2)}`}
                </p>

                <Link
                  className={`${styles.button} ${styles.promote}`}
                  href="/login"
                >
                  Quero promover
                </Link>
              </article>
            ))}
          </div>
        )}

        {hasToken && (
          <>
            <PremiumDashboard kind="affiliate" />
            <section style={{ marginTop: 40 }}>
              <h2 className={styles.title} style={{ fontSize: 24 }}>Meus links</h2>
              <div style={{ display: "flex", margin: "12px 0" }}>
                <input value={linksSearch} onChange={(e) => { setLinksSearch(e.target.value); setLinksPage(1); }} placeholder="Buscar por código ou produto" aria-label="Buscar meus links" style={searchInputStyle} />
              </div>
              {sectionsLoading ? (
                <div className={styles.empty}><p className={styles.emptyText}>Carregando seus links...</p></div>
              ) : links.length === 0 ? (
                <div className={styles.empty}><p className={styles.emptyText}>{linksSearch ? "Nenhum link encontrado para essa busca." : "Você ainda não tem links de afiliado."}</p></div>
              ) : (
                <div className={styles.grid}>
                  {links.map((link) => (
                    <article className={styles.card} key={link.id}>
                      <span className={styles.badge}>{link.code}</span>
                      <h3 className={styles.productName}>{link.product?.name || "Produto removido"}</h3>
                      <p className={styles.commission}>Código de divulgação: {link.code}</p>
                    </article>
                  ))}
                </div>
              )}
              <PaginationControls label="meus links" page={linksMeta.page} pages={linksMeta.pages} total={linksMeta.total} onPage={setLinksPage} />
            </section>

            <section style={{ marginTop: 40 }}>
              <h2 className={styles.title} style={{ fontSize: 24 }}>Minhas vendas</h2>
              <div style={{ display: "flex", margin: "12px 0" }}>
                <input value={salesSearch} onChange={(e) => { setSalesSearch(e.target.value); setSalesPage(1); }} placeholder="Buscar por produto, comprador ou cupom" aria-label="Buscar minhas vendas" style={searchInputStyle} />
              </div>
              {sectionsLoading ? (
                <div className={styles.empty}><p className={styles.emptyText}>Carregando suas vendas...</p></div>
              ) : sales.length === 0 ? (
                <div className={styles.empty}><p className={styles.emptyText}>{salesSearch ? "Nenhuma venda encontrada para essa busca." : "Nenhuma venda registrada ainda."}</p></div>
              ) : (
                <div className={styles.grid}>
                  {sales.map((sale) => (
                    <article className={styles.card} key={sale.id}>
                      <span className={styles.badge}>{statusLabel(sale.order?.status)}</span>
                      <h3 className={styles.productName}>{sale.product?.name || "Produto removido"}</h3>
                      <p className={styles.commission}>
                        Total do pedido: {money(sale.order?.total || 0)}
                        {sale.order?.customer?.email ? ` · ${sale.order.customer.email}` : ""}
                      </p>
                    </article>
                  ))}
                </div>
              )}
              <PaginationControls label="minhas vendas" page={salesMeta.page} pages={salesMeta.pages} total={salesMeta.total} onPage={setSalesPage} />
            </section>

            <section style={{ marginTop: 40 }}>
              <h2 className={styles.title} style={{ fontSize: 24 }}>Minhas comissões</h2>
              <div style={{ display: "flex", margin: "12px 0" }}>
                <input value={commissionsSearch} onChange={(e) => { setCommissionsSearch(e.target.value); setCommissionsPage(1); }} placeholder="Buscar por produto, status ou cupom" aria-label="Buscar minhas comissões" style={searchInputStyle} />
              </div>
              {sectionsLoading ? (
                <div className={styles.empty}><p className={styles.emptyText}>Carregando suas comissões...</p></div>
              ) : commissions.length === 0 ? (
                <div className={styles.empty}><p className={styles.emptyText}>{commissionsSearch ? "Nenhuma comissão encontrada para essa busca." : "Nenhuma comissão registrada ainda."}</p></div>
              ) : (
                <div className={styles.grid}>
                  {commissions.map((commission) => (
                    <article className={styles.card} key={commission.id}>
                      <span className={styles.badge}>{statusLabel(commission.status)}</span>
                      <h3 className={styles.productName}>{commission.sale?.product?.name || "Produto removido"}</h3>
                      <p className={styles.commission}>Comissão: {money(commission.amount || 0)}</p>
                    </article>
                  ))}
                </div>
              )}
              <PaginationControls label="minhas comissões" page={commissionsMeta.page} pages={commissionsMeta.pages} total={commissionsMeta.total} onPage={setCommissionsPage} />
            </section>
          </>
        )}
      </div>
    </main>
  );
}
