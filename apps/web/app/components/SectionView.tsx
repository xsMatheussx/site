"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { DashboardShell } from "./SiteShell";
import ContextStage from "./ContextStage";
import styles from "./SectionView.module.css";
import { useStoredToken } from "./useStoredToken";
import PaginationControls from "./PaginationControls";
import AccountSettings from "./AccountSettings";
import { AdminPayouts, AdminSettings, AdminUsers, AffiliatePayouts } from "./PayoutSections";
import StatementSection from "./StatementSection";
import AdminReviews from "./AdminReviews";
import { apiErrorMessage } from "../../lib/api-error";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Props = { area: "buyer" | "affiliate" | "admin"; section: string };

const labels: Record<string, string> = {
  orders: "Pedidos", profile: "Meu perfil", security: "Segurança", settings: "Configurações", payments: "Pagamentos",
  programs: "Programas", links: "Links", clicks: "Cliques", sales: "Vendas", commissions: "Comissões", payouts: "Pagamentos",
  users: "Usuários", products: "Produtos", reviews: "Avaliações", transactions: "Transações", refunds: "Reembolsos", disputes: "Disputas", webhooks: "Webhooks", logs: "Logs",
};

const endpoint: Record<string, string> = {
  "admin:products": "/admin/products",
  "admin:orders": "/admin/orders",
  "admin:users": "/admin/users",
  "admin:payments": "/admin/payments",
  "admin:refunds": "/admin/refunds",
  "admin:webhooks": "/admin/webhooks",
  "admin:logs": "/admin/logs",
  "admin:transactions": "/finance/entries",
  "admin:disputes": "/finance/disputes",
  "affiliate:programs": "/affiliates/opportunities",
  "affiliate:links": "/affiliates/links",
  "affiliate:clicks": "/affiliates/clicks",
  "affiliate:sales": "/affiliates/sales",
  "affiliate:commissions": "/affiliates/commissions",
  "buyer:orders": "/delivery/mine",
  "buyer:payments": "/account/payments",
};

// Seções cuja API aceita busca textual (?q=).
const searchable = new Set([
  "admin:products", "admin:orders",
  "affiliate:programs", "affiliate:links", "affiliate:clicks", "affiliate:sales", "affiliate:commissions", "buyer:payments",
]);

const statusLabels: Record<string, string> = {
  PENDING: "Pendente", PAID: "Pago", ACTIVE: "Ativo", INACTIVE: "Inativo",
  PUBLISHED: "Publicado", DRAFT: "Rascunho", ARCHIVED: "Arquivado",
  AVAILABLE: "Disponível", CANCELED: "Cancelado", CANCELLED: "Cancelado",
  REFUNDED: "Reembolsado", APPROVED: "Aprovado", OPEN: "Aberto",
  REQUESTED: "Solicitado", REJECTED: "Recusado", CHARGEBACK: "Chargeback", FAILED: "Falhou",
};

function statusLabel(status: string) {
  return statusLabels[status.toUpperCase()] || status;
}

function titleFor(area:string, section:string){ return labels[section] || "Área"; }
function money(v:number){ return new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v/100); }

export default function SectionView({area,section}:Props){
  const [data,setData]=useState<any[]>([]); const [loadedKey,setLoadedKey]=useState(""); const [fetchError,setFetchError]=useState(""); const [search,setSearch]=useState(""); const [page,setPage]=useState(1); const [meta,setMeta]=useState({page:1,pages:1,total:0});
  const authToken=useStoredToken();
  const key=`${area}:${section}`; const url=endpoint[key];
  const needsAuth=Boolean(url && !authToken && !url.includes("opportunities"));
  const requestKey=`${key}|${search.trim()}|${page}|${authToken ? "auth" : "anon"}`;
  const loading=Boolean(url) && !needsAuth && loadedKey!==requestKey;
  const error=needsAuth ? "Faça login para acessar esta área." : fetchError;
  const title=titleFor(area,section);
  const desc=useMemo(()=> area==="admin"?"Gestão e acompanhamento da plataforma.":area==="affiliate"?"Acompanhe sua operação de afiliado.":"Gerencie sua conta e suas compras.",[area]);
  useEffect(()=>{
    if(!url || needsAuth) return;
    let active=true;
    const timer=setTimeout(()=>{
      const params=new URLSearchParams({page:String(page),limit:"20"}); if(searchable.has(key)&&search.trim())params.set("q",search.trim()); const qs=`?${params}`;
      fetch(`${API}${url}${qs}`,{headers:authToken?{Authorization:`Bearer ${authToken}`}:{}}).then(async r=>{const j=await r.json();if(!r.ok)throw new Error(apiErrorMessage(r.status,j,"Não foi possível carregar esta área."));return j;}).then(j=>{if(active){setFetchError("");setData(Array.isArray(j)?j:j?.data?j.data:[]);setMeta(j?.meta?{page:j.meta.page,pages:j.meta.pages,total:j.meta.total}:{page:1,pages:1,total:Array.isArray(j)?j.length:0});}}).catch(e=>{if(active)setFetchError(e.message||"Não foi possível carregar esta área. Tente novamente.");}).finally(()=>{if(active)setLoadedKey(requestKey);});
    },search?350:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[url,key,search,page,authToken,needsAuth,requestKey]);
  const isAccountSection=area==="buyer" && ["profile","security","settings"].includes(section);
  const customSection = key==="affiliate:payouts" ? <AffiliatePayouts />
    : key==="admin:payouts" ? <AdminPayouts />
    : key==="admin:settings" ? <AdminSettings />
    : key==="admin:users" ? <AdminUsers />
    : key==="admin:reviews" ? <AdminReviews />
    : null;
  const unsupported=!url && !isAccountSection && !customSection;
  return <DashboardShell area={area} title={title} description={desc}>
    <div className={styles.page}>
      <div className={styles.toolbar}><div><div className={styles.kicker}>{area}</div><h1 className={styles.title}>{title}</h1><p className={styles.description}>{desc}</p></div><div className={styles.actions}><Link href={area==="admin"?"/admin":area==="affiliate"?"/affiliate":"/account"} className={`${styles.button} ${styles.buttonPrimary}`}>Voltar ao dashboard</Link></div></div>
      {!unsupported && !isAccountSection && !error && !loading && <ContextStage area={area} section={section} count={data.length} />}
      {!unsupported && searchable.has(key) && <div style={{display:"flex",margin:"0 0 14px"}}><input value={search} onChange={(e)=>{setSearch(e.target.value);setPage(1);}} placeholder={`Buscar em ${title.toLowerCase()}`} aria-label={`Buscar em ${title}`} style={{flex:"1 1 260px",minHeight:42,padding:"0 13px",borderRadius:11,border:"1px solid rgba(255,255,255,.14)",background:"rgba(255,255,255,.04)",color:"inherit",font:"inherit",fontSize:13}} /></div>}
      {customSection ?? (isAccountSection?<AccountSettings section={section} />:unsupported?<div className={styles.empty}><h2>Esta área ainda não tem uma API correspondente.</h2><p>O projeto não possui atualmente um modelo ou endpoint para expor dados de <strong>{title.toLowerCase()}</strong>. A navegação permanece funcional sem inventar dados.</p></div>:error?<div className={styles.error}>{error}</div>:loading?<div className={styles.loading}>Carregando...</div>:data.length===0?<div className={styles.empty}><h2>Nenhum registro encontrado.</h2><p>{search?"Tente outro termo de busca.":"Quando houver dados disponíveis, eles aparecerão aqui."}</p></div>:<div className={styles.table}><div className={styles.head}><span>Registro</span><span>Detalhes</span><span>Status</span><span>Valor</span></div>{data.map((item:any,i:number)=>{const orderItems=Array.isArray(item?.items)?item.items:Array.isArray(item?.order?.items)?item.order.items:[];const name=item.name||item.productName||item.product?.name||item.sale?.product?.name||item.link?.product?.name||(orderItems.length>0?`Pedido com ${orderItems.length} ${orderItems.length===1?"item":"itens"}`:null)||item.id||`Registro ${i+1}`;const detailBase=item.email||item.customer?.email||item.product?.slug||item.code||item.link?.code||item.type||item.method||"—";const detail=[detailBase,typeof item?.quantity==="number"&&item.quantity>1?`${item.quantity} unidades`:null,item?.isBump?"oferta extra (order bump)":null].filter(Boolean).join(" · ");const status=item.status||item.order?.status||"—";const value=typeof item.amount==="number"?money(item.amount):typeof item.total==="number"?money(item.total):typeof item.price==="number"?money(item.price):typeof item.commissionValue==="number"?money(item.commissionValue):"—";return <div className={styles.row} key={String(item.id||i)}><span className={styles.recordCell}><strong>{name}</strong>{orderItems.length>0&&<span className={styles.orderItems}>{orderItems.map((orderItem:any,j:number)=><span key={String(orderItem?.id||j)}>{orderItem?.productName||orderItem?.product?.name||orderItem?.slug||"Item"}{typeof orderItem?.quantity==="number"?` × ${orderItem.quantity}`:""}{orderItem?.isBump?" · oferta extra":""}{typeof orderItem?.total==="number"?` · ${money(orderItem.total)}`:""}</span>)}</span>}</span><span className={styles.muted}>{String(detail)}</span><span className={styles.status}>{statusLabel(String(status))}</span><span>{value}</span></div>})}</div>)}
      {!unsupported && !customSection && !error && !loading && <PaginationControls label={title.toLowerCase()} page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
      {(key==="affiliate:commissions" || key==="affiliate:payouts") && <StatementSection kind="affiliate" />}
    </div>
  </DashboardShell>;
}
