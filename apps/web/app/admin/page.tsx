"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import styles from "./Admin.module.css";
import PaginationControls from "../components/PaginationControls";
import AdminMetrics from "../components/AdminMetrics";
import AdminAnalytics from "../components/AdminAnalytics";
import PremiumDashboard from "../components/PremiumDashboard";
import { apiErrorMessage } from "../../lib/api-error";
import { getSessionSnapshot } from "../../lib/api-session";

const API =
  process.env.NEXT_PUBLIC_API_URL ||
  "http://localhost:3001/api/v1";

function subscribeToken(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getTokenSnapshot() {
  return getSessionSnapshot();
}

function getServerToken() {
  return "";
}

type PageMeta = { page: number; limit: number; total: number; pages: number };
const emptyMeta: PageMeta = { page: 1, limit: 20, total: 0, pages: 1 };
function unpack<T>(json: unknown): { data: T[]; meta: PageMeta } {
  const body = json as { data?: T[]; meta?: PageMeta };
  return { data: Array.isArray(body?.data) ? body.data : [], meta: body?.meta ?? emptyMeta };
}

type DashboardData = {
  users: number;
  products: number;
  orders: number;
  sales: number;
  commissionTotal: number;
};

type AdminUser = {
  id: string;
  name?: string | null;
  email: string;
  status?: string;
  roles?: string[];
  createdAt?: string;
};

type AdminOrder = {
  id: string;
  status?: string;
  total?: number;
  couponCode?: string | null;
  createdAt?: string;
  customer?: { name?: string | null; email?: string } | null;
  product?: { name?: string; slug?: string } | null;
};

const statusLabels: Record<string, string> = {
  PUBLISHED: "Publicado",
  DRAFT: "Rascunho",
  ARCHIVED: "Arquivado",
  ACTIVE: "Ativo",
  INACTIVE: "Inativo",
  PENDING: "Pendente",
  PAID: "Pago",
  CANCELED: "Cancelado",
  CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado",
  APPROVED: "Aprovado",
  AVAILABLE: "Disponível",
};

function statusLabel(status?: string) {
  if (!status) return "—";
  return statusLabels[status.toUpperCase()] || status;
}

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

type Product = {
  id: string;
  name: string;
  slug: string;
  status?: string;
  category?: string | null;
  producer?: {
    profile?: {
      displayName?: string | null;
    } | null;
  } | null;
  _count?: {
    orders?: number;
  };
};

function formatMoney(value: number) {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value / 100);
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("pt-BR").format(value);
}

const statLabels: Record<keyof DashboardData, string> = {
  users: "Usuários",
  products: "Produtos",
  orders: "Pedidos",
  sales: "Vendas",
  commissionTotal: "Comissões",
};

export default function AdminPage() {
  const token = useSyncExternalStore(
    subscribeToken,
    getTokenSnapshot,
    getServerToken,
  );

  const [data, setData] = useState<DashboardData | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [fetchMessage, setMessage] = useState("");
  const [loadedToken, setLoadedToken] = useState<string | null>(null);
  const message = token ? fetchMessage : "Faça login para acessar o painel.";
  const loading = Boolean(token) && loadedToken !== token;
  const [productsLoading, setProductsLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [ordersSearch, setOrdersSearch] = useState("");
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersSearch, setUsersSearch] = useState("");
  const [usersLoading, setUsersLoading] = useState(false);
  const [productsPage, setProductsPage] = useState(1);
  const [productsMeta, setProductsMeta] = useState<PageMeta>(emptyMeta);
  const [ordersPage, setOrdersPage] = useState(1);
  const [ordersMeta, setOrdersMeta] = useState<PageMeta>(emptyMeta);
  const [usersPage, setUsersPage] = useState(1);
  const [usersMeta, setUsersMeta] = useState<PageMeta>(emptyMeta);
  // Import de catálogo CSV (produtos nascem em rascunho).
  const [importOrgs, setImportOrgs] = useState<{ id: string; name: string }[]>([]);
  const [importOrgId, setImportOrgId] = useState("");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importReport, setImportReport] = useState<{
    imported: number; skipped: number; errors: number;
    rows: { line: number; slug: string | null; status: string; errors: string[] }[];
  } | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;

    Promise.all([
      fetch(`${API}/admin/dashboard`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }).then(async (response) => {
        const json = await response.json();

        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, json, "Não foi possível carregar o painel."),
          );
        }

        return json as DashboardData;
      }),

      fetch(`${API}/admin/products`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }).then(async (response) => {
        const json = await response.json();

        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, json, "Não foi possível carregar os produtos."),
          );
        }

        return unpack<Product>(json);
      }),

      fetch(`${API}/admin/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then(async (response) => {
        const json = await response.json();
        if (!response.ok) {
          throw new Error(apiErrorMessage(response.status, json, "Não foi possível carregar os pedidos."));
        }
        return unpack<AdminOrder>(json);
      }),

      fetch(`${API}/admin/users`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then(async (response) => {
        const json = await response.json();
        if (!response.ok) {
          throw new Error(apiErrorMessage(response.status, json, "Não foi possível carregar os usuários."));
        }
        return unpack<AdminUser>(json);
      }),
    ])
      .then(([dashboard, productList, orderList, userList]) => {
        if (!active) return;
        setMessage("");
        setData(dashboard);
        setProducts(productList.data); setProductsMeta(productList.meta);
        setOrders(orderList.data); setOrdersMeta(orderList.meta);
        setUsers(userList.data); setUsersMeta(userList.meta);
      })
      .catch((err) => {
        if (!active) return;
        setMessage(
          err?.message ||
            "Não foi possível carregar o painel.",
        );
        setData(null);
        setProducts([]);
        setOrders([]);
        setUsers([]);
      })
      .finally(() => {
        if (active) {
          setLoadedToken(token);
          setProductsLoading(false);
        }
      });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!token || !data) return;
    const timer = setTimeout(() => {
      setProductsLoading(true);
      const params = new URLSearchParams({ page: String(productsPage), limit: "20" }); if (search.trim()) params.set("q", search.trim()); const qs = `?${params}`;
      fetch(`${API}/admin/products${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(async (response) => {
          const json = await response.json();
          if (response.ok) { const result = unpack(json); setProducts(result.data as never); setProductsMeta(result.meta); }
        })
        .catch(() => {})
        .finally(() => setProductsLoading(false));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, token, productsPage]);

  useEffect(() => {
    if (!token || !data) return;
    const timer = setTimeout(() => {
      setOrdersLoading(true);
      const params = new URLSearchParams({ page: String(ordersPage), limit: "20" }); if (ordersSearch.trim()) params.set("q", ordersSearch.trim()); const qs = `?${params}`;
      fetch(`${API}/admin/orders${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(async (response) => {
          const json = await response.json();
          if (response.ok) { const result = unpack(json); setOrders(result.data as never); setOrdersMeta(result.meta); }
          else setMessage(apiErrorMessage(response.status, json, "Não foi possível buscar os pedidos."));
        })
        .catch(() => setMessage("Não foi possível buscar os pedidos. Tente novamente."))
        .finally(() => setOrdersLoading(false));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordersSearch, token, ordersPage]);

  useEffect(() => {
    if (!token || !data) return;
    const timer = setTimeout(() => {
      setUsersLoading(true);
      const params = new URLSearchParams({ page: String(usersPage), limit: "20" }); if (usersSearch.trim()) params.set("q", usersSearch.trim()); const qs = `?${params}`;
      fetch(`${API}/admin/users${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then(async (response) => {
          const json = await response.json();
          if (response.ok) { const result = unpack(json); setUsers(result.data as never); setUsersMeta(result.meta); }
          else setMessage(apiErrorMessage(response.status, json, "Não foi possível buscar os usuários."));
        })
        .catch(() => setMessage("Não foi possível buscar os usuários. Tente novamente."))
        .finally(() => setUsersLoading(false));
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usersSearch, token, usersPage]);

  async function downloadOrdersCsv() {
    if (!token) return;
    try {
      const response = await fetch(`${API}/reports/admin/orders.csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error("Não foi possível exportar os pedidos.");
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "tz-pedidos-admin.csv";
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setMessage(err?.message || "Erro ao exportar os pedidos.");
    }
  }

  useEffect(() => {
    if (!token) return;
    fetch(`${API}/organizations?limit=100`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(async (response) => (response.ok ? response.json() : null))
      .then((json) => {
        const orgs = unpack<{ id: string; name: string }>(json).data;
        setImportOrgs(orgs);
        setImportOrgId((current) => current || orgs[0]?.id || "");
      })
      .catch(() => {});
  }, [token]);

  async function importCatalog() {
    if (!token || !importOrgId || !importFile || importing) return;
    setImporting(true);
    setImportReport(null);
    try {
      const form = new FormData();
      form.append("organizationId", importOrgId);
      form.append("file", importFile);
      const response = await fetch(`${API}/admin/catalog/import`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, json, "Não foi possível importar o catálogo."));
      }
      setImportReport(json);
    } catch (err: any) {
      setMessage(err?.message || "Erro ao importar o catálogo.");
    } finally {
      setImporting(false);
    }
  }

  const stats = data
    ? [
        ["users", data.users],
        ["products", data.products],
        ["orders", data.orders],
        ["sales", data.sales],
        ["commissionTotal", data.commissionTotal],
      ]
    : [];

  return (
    <main className={styles.admin}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} href="/">
            <span className={styles.logo}>TZ</span>
            <span>TZ Store</span>
          </Link>

          <div className={styles.headerActions}>
            <Link
              className={styles.button}
              href="/marketplace"
            >
              Marketplace
            </Link>

            <Link
              className={styles.button}
              href="/producer"
            >
              Área do produtor
            </Link>
          </div>
        </div>
      </header>

      <div className={styles.content}>
        <div className={styles.eyebrow}>
          <span className={styles.eyebrowDot} />
          Administração
        </div>

        <h1 className={styles.title}>
          Visão geral
        </h1>

        <p className={styles.subtitle}>
          Acompanhe os principais indicadores da TZ Store
          e os produtos cadastrados na plataforma.
        </p>

        {message && (
          <div className={styles.alert}>
            <h2 className={styles.alertTitle}>
              Painel indisponível
            </h2>

            <p className={styles.alertText}>
              {message}
            </p>

            <Link
              className={styles.alertButton}
              href="/login"
            >
              Entrar
            </Link>
          </div>
        )}

        {loading ? (
          <div className={styles.stats}>
            {[
              "users",
              "products",
              "orders",
              "sales",
              "commissionTotal",
            ].map((key) => (
              <div className={styles.stat} key={key}>
                <div
                  className={styles.skeleton}
                  style={{
                    height: 13,
                    width: "45%",
                    borderRadius: 5,
                  }}
                />

                <div
                  className={styles.skeleton}
                  style={{
                    height: 30,
                    width: "55%",
                    borderRadius: 7,
                    marginTop: 10,
                  }}
                />
              </div>
            ))}
          </div>
        ) : data ? (
          <>
            <div className={styles.stats}>
              {stats.map(([key, value]) => (
                <div
                  className={styles.stat}
                  key={String(key)}
                >
                  <div className={styles.statLabel}>
                    {statLabels[
                      key as keyof DashboardData
                    ]}
                  </div>

                  <div className={styles.statValue}>
                    {key === "commissionTotal"
                      ? formatMoney(Number(value))
                      : formatNumber(Number(value))}
                  </div>
                </div>
              ))}
            </div>

            <AdminMetrics token={token} />
            <AdminAnalytics token={token} />
            <PremiumDashboard kind="admin" />

            <section className={styles.productsSection}>
              <div className={styles.productsHeader}>
                <div>
                  <div className={styles.sectionKicker}>Catálogo</div>
                  <h2 className={styles.sectionTitle}>Importar jogos (CSV)</h2>
                </div>
              </div>
              <p style={{ margin: "0 0 14px", fontSize: 13, opacity: 0.8 }}>
                Colunas: name, slug, platform (STEAM ou MICROSOFT_PC), category,
                priceCents ou price, coverUrl, description. Produtos entram como
                rascunho — publicar continua manual.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 14px" }}>
                <select
                  value={importOrgId}
                  onChange={(event) => setImportOrgId(event.target.value)}
                  aria-label="Organização do catálogo"
                  style={searchInputStyle}
                >
                  {importOrgs.length === 0 ? (
                    <option value="">Nenhuma organização sua encontrada</option>
                  ) : (
                    importOrgs.map((org) => (
                      <option key={org.id} value={org.id}>{org.name}</option>
                    ))
                  )}
                </select>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="Arquivo CSV do catálogo"
                  onChange={(event) => setImportFile(event.target.files?.[0] ?? null)}
                  style={searchInputStyle}
                />
                <button
                  type="button"
                  className={styles.button}
                  disabled={!importOrgId || !importFile || importing}
                  onClick={() => void importCatalog()}
                >
                  {importing ? "Importando..." : "Importar"}
                </button>
              </div>
              {importReport ? (
                <div style={{ fontSize: 13 }}>
                  <p style={{ margin: "0 0 8px" }}>
                    Importados: {importReport.imported} · Ignorados: {importReport.skipped} · Erros: {importReport.errors}
                  </p>
                  {importReport.rows.filter((row) => row.status !== "imported").length > 0 ? (
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {importReport.rows
                        .filter((row) => row.status !== "imported")
                        .map((row) => (
                          <li key={row.line}>
                            Linha {row.line}{row.slug ? ` (${row.slug})` : ""}: {row.errors.join(" ")}
                          </li>
                        ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </section>

            <section className={styles.productsSection}>
              <div className={styles.productsHeader}>
                <div>
                  <div className={styles.sectionKicker}>
                    Catálogo
                  </div>

                  <h2 className={styles.sectionTitle}>
                    Produtos
                  </h2>
                </div>

                <span className={styles.productCount}>
                  {formatNumber(productsMeta.total)}
                </span>
              </div>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 14px" }}>
                <input
                  value={search}
                  onChange={(event) => { setSearch(event.target.value); setProductsPage(1); }}
                  placeholder="Buscar produto, slug, categoria ou e-mail do produtor"
                  aria-label="Buscar produtos"
                  style={searchInputStyle}
                />
                <button type="button" className={styles.button} onClick={() => void downloadOrdersCsv()}>
                  Exportar pedidos (CSV)
                </button>
              </div>

              {productsLoading ? (
                <div className={styles.productsEmpty}>
                  Carregando produtos...
                </div>
              ) : products.length === 0 ? (
                <div className={styles.productsEmpty}>
                  {search ? "Nenhum produto encontrado para essa busca." : "Nenhum produto cadastrado."}
                </div>
              ) : (
                <div className={styles.productsTable}>
                  <div className={styles.productsTableHead}>
                    <span>Produto</span>
                    <span>Produtor</span>
                    <span>Status</span>
                    <span>Pedidos</span>
                  </div>

                  {products.map((product) => (
                    <div
                      className={styles.productsRow}
                      key={product.id}
                    >
                      <div>
                        <strong className={styles.productName}>
                          {product.name}
                        </strong>

                        {product.category && (
                          <span
                            className={styles.productMeta}
                          >
                            {product.category}
                          </span>
                        )}
                      </div>

                      <span
                        className={styles.productMeta}
                      >
                        {product.producer?.profile
                          ?.displayName ||
                          "Não informado"}
                      </span>

                      <span
                        className={`${styles.status} ${
                          product.status === "PUBLISHED" ||
                          product.status === "ACTIVE"
                            ? styles.statusPositive
                            : styles.statusNeutral
                        }`}
                      >
                        {statusLabel(product.status)}
                      </span>

                      <span
                        className={styles.productMeta}
                      >
                        {formatNumber(
                          product._count?.orders || 0,
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <PaginationControls label="produtos" page={productsMeta.page} pages={productsMeta.pages} total={productsMeta.total} onPage={setProductsPage} />
            </section>

            <section className={styles.productsSection}>
              <div className={styles.productsHeader}>
                <div>
                  <div className={styles.sectionKicker}>Vendas</div>
                  <h2 className={styles.sectionTitle}>Pedidos</h2>
                </div>
                <span className={styles.productCount}>{formatNumber(ordersMeta.total)}</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 14px" }}>
                <input
                  value={ordersSearch}
                  onChange={(event) => { setOrdersSearch(event.target.value); setOrdersPage(1); }}
                  placeholder="Buscar por pedido, cupom, comprador, e-mail ou produto"
                  aria-label="Buscar pedidos"
                  style={searchInputStyle}
                />
              </div>
              {ordersLoading ? (
                <div className={styles.productsEmpty}>Carregando pedidos...</div>
              ) : orders.length === 0 ? (
                <div className={styles.productsEmpty}>
                  {ordersSearch ? "Nenhum pedido encontrado para essa busca." : "Nenhum pedido registrado ainda."}
                </div>
              ) : (
                <div className={styles.productsTable}>
                  <div className={styles.productsTableHead}>
                    <span>Produto</span>
                    <span>Comprador</span>
                    <span>Status</span>
                    <span>Total</span>
                  </div>
                  {orders.map((order) => (
                    <div className={styles.productsRow} key={order.id}>
                      <div>
                        <strong className={styles.productName}>{order.product?.name || "Produto removido"}</strong>
                        <span className={styles.productMeta}>
                          {order.couponCode ? `Cupom ${order.couponCode}` : "Sem cupom"}
                        </span>
                      </div>
                      <span className={styles.productMeta}>
                        {order.customer?.name || "—"}
                        {order.customer?.email ? ` · ${order.customer.email}` : ""}
                      </span>
                      <span className={`${styles.status} ${order.status === "PAID" ? styles.statusPositive : styles.statusNeutral}`}>
                        {statusLabel(order.status)}
                      </span>
                      <span className={styles.productMeta}>{formatMoney(order.total || 0)}</span>
                    </div>
                  ))}
                </div>
              )}
              <PaginationControls label="pedidos" page={ordersMeta.page} pages={ordersMeta.pages} total={ordersMeta.total} onPage={setOrdersPage} />
            </section>

            <section className={styles.productsSection}>
              <div className={styles.productsHeader}>
                <div>
                  <div className={styles.sectionKicker}>Contas</div>
                  <h2 className={styles.sectionTitle}>Usuários</h2>
                </div>
                <span className={styles.productCount}>{formatNumber(usersMeta.total)}</span>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "0 0 14px" }}>
                <input
                  value={usersSearch}
                  onChange={(event) => { setUsersSearch(event.target.value); setUsersPage(1); }}
                  placeholder="Buscar por nome ou e-mail"
                  aria-label="Buscar usuários"
                  style={searchInputStyle}
                />
              </div>
              {usersLoading ? (
                <div className={styles.productsEmpty}>Carregando usuários...</div>
              ) : users.length === 0 ? (
                <div className={styles.productsEmpty}>
                  {usersSearch ? "Nenhum usuário encontrado para essa busca." : "Nenhum usuário cadastrado ainda."}
                </div>
              ) : (
                <div className={styles.productsTable}>
                  <div className={styles.productsTableHead}>
                    <span>Usuário</span>
                    <span>Perfis</span>
                    <span>Status</span>
                    <span>Cadastro</span>
                  </div>
                  {users.map((user) => (
                    <div className={styles.productsRow} key={user.id}>
                      <div>
                        <strong className={styles.productName}>{user.name || "Sem nome"}</strong>
                        <span className={styles.productMeta}>{user.email}</span>
                      </div>
                      <span className={styles.productMeta}>{(user.roles || []).join(", ") || "—"}</span>
                      <span className={`${styles.status} ${user.status === "ACTIVE" ? styles.statusPositive : styles.statusNeutral}`}>
                        {statusLabel(user.status)}
                      </span>
                      <span className={styles.productMeta}>
                        {user.createdAt ? new Intl.DateTimeFormat("pt-BR").format(new Date(user.createdAt)) : "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <PaginationControls label="usuários" page={usersMeta.page} pages={usersMeta.pages} total={usersMeta.total} onPage={setUsersPage} />
            </section>
          </>
        ) : null}
      </div>
    </main>
  );
}
