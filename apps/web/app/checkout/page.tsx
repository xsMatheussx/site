"use client";

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import CouponSummary from "../components/CouponSummary";
import styles from "./Checkout.module.css";
import { apiErrorMessage } from "../../lib/api-error";
import { isValidDocument, maskDocumentInput, onlyDigits } from "../../lib/document";
import { trackEvent } from "../../lib/analytics";

const API =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Quote = {
  product?: {
    id: string;
    name: string;
    slug: string;
    description?: string | null;
    type?: string | null;
  };
  offer?: {
    id: string;
    name: string;
    price: number;
  };
  coupon?: { code: string; percentOff: number } | null;
  subtotal?: number;
  discount?: number;
  total?: number;
};

function CheckoutContent() {
  const searchParams = useSearchParams();

  const slug = searchParams.get("slug") || "";
  const ref = searchParams.get("ref") || "";

  const [data, setData] = useState<Quote | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [document, setDocument] = useState("");
  const [loadedSlug, setLoadedSlug] = useState("");
  const loading = Boolean(slug) && loadedSlug !== slug;
  const [buying, setBuying] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [couponMessage, setCouponMessage] = useState("");
  const [applyingCoupon, setApplyingCoupon] = useState(false);

  useEffect(() => {
    if (!slug) return;

    fetch(`${API}/checkout/quote/${encodeURIComponent(slug)}`)
      .then(async (response) => {
        const result = await response.json();

        if (!response.ok) {
          throw new Error(
            apiErrorMessage(response.status, result, "Não foi possível carregar o produto."),
          );
        }

        return result as Quote;
      })
      .then(setData)
      .catch((err) => {
        setError(
          err?.message ||
            "Não foi possível carregar o checkout.",
        );
      })
      .finally(() => setLoadedSlug(slug));
  }, [slug]);

  const loadError = slug ? error : "Produto não informado.";
  const product = data?.product;
  const offer = data?.offer;

  const discount = data?.discount || 0;
  const total = data?.total ?? offer?.price;

  async function applyCoupon() {
    const code = couponInput.trim();
    setCouponMessage("");
    if (!code) {
      setAppliedCoupon("");
      return;
    }
    setApplyingCoupon(true);
    try {
      const response = await fetch(
        `${API}/checkout/quote/${encodeURIComponent(slug)}?couponCode=${encodeURIComponent(code)}`,
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(apiErrorMessage(response.status, result, "Cupom inválido."));
      }
      setData(result as Quote);
      setAppliedCoupon(result.coupon?.code || code.toUpperCase());
      setCouponMessage(
        `Cupom ${result.coupon?.code || code.toUpperCase()} aplicado: ${result.coupon?.percentOff}% de desconto.`,
      );
    } catch (err: any) {
      setAppliedCoupon("");
      setCouponMessage(err?.message || "Cupom inválido.");
    } finally {
      setApplyingCoupon(false);
    }
  }

  async function buy() {
    setMessage("");
    setError("");

    if (!name.trim()) {
      setError("Informe seu nome.");
      return;
    }

    if (!email.trim()) {
      setError("Informe seu e-mail.");
      return;
    }

    if (!isValidDocument(document)) {
      setError("Informe um CPF ou CNPJ válido para concluir a compra.");
      return;
    }

    setBuying(true);

    try {
      // Se estiver logado, envia o token para a compra ficar
      // vinculada à conta e aparecer na biblioteca.
      const token =
        typeof window !== "undefined"
          ? localStorage.getItem("tz_access_token") || ""
          : "";
      const orderResponse = await fetch(
        `${API}/checkout/orders`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token
              ? { Authorization: `Bearer ${token}` }
              : {}),
          },
          body: JSON.stringify({
            slug,
            name: name.trim(),
            email: email.trim(),
            document: onlyDigits(document),
            method: "PIX",
            affiliateCode: ref || undefined,
            couponCode: appliedCoupon || undefined,
          }),
        },
      );

      const order = await orderResponse.json();

      if (!orderResponse.ok || !order.orderId) {
        throw new Error(
          apiErrorMessage(orderResponse.status, order, "Não foi possível criar o pedido."),
        );
      }

      setMessage(
        "Pagamento de teste aprovado. Liberando seu acesso...",
      );

      const confirmResponse = await fetch(
        `${API}/checkout/orders/${order.orderId}/confirm`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          // Prova de posse do pedido emitida na criação.
          body: JSON.stringify({ checkoutToken: order.checkoutToken }),
        },
      );

      const result = await confirmResponse.json();

      if (!confirmResponse.ok || !result.accessUrl) {
        throw new Error(
          apiErrorMessage(confirmResponse.status, result, "Não foi possível confirmar o pagamento."),
        );
      }

      // URL relativa: funciona em qualquer domínio/celular,
      // não só em localhost.
      trackEvent("PURCHASE", { productSlug: slug ?? undefined });
      window.location.assign(result.accessUrl);
    } catch (err: any) {
      setError(
        err?.message ||
          "Ocorreu um erro no pagamento.",
      );
    } finally {
      setBuying(false);
    }
  }

  if (loading) {
    return (
      <main className={styles.checkout}>
        <header className={styles.header}>
          <div className={styles.headerInner}>
            <Link href="/" className={styles.brand}>
              <span className={styles.brandMark}>
                <Image src="/tz-mark.svg" alt="" width={40} height={40} />
              </span>
              <span>TZ STORE</span>
            </Link>

            <span className={styles.secure}>
              Compra protegida
            </span>
          </div>
        </header>

        <div className={styles.content}>
          <div className={styles.loading}>
            <div className={styles.loadingBox} />
            <div
              className={`${styles.loadingBox} ${styles.loadingBoxSmall}`}
            />
          </div>
        </div>
      </main>
    );
  }

  if (loadError && !product) {
    return (
      <main className={styles.checkout}>
        <header className={styles.header}>
          <div className={styles.headerInner}>
            <Link href="/" className={styles.brand}>
              <span className={styles.brandMark}>
                <Image src="/tz-mark.svg" alt="" width={40} height={40} />
              </span>
              <span>TZ STORE</span>
            </Link>

            <span className={styles.secure}>
              Compra protegida
            </span>
          </div>
        </header>

        <div className={styles.content}>
          <div className={styles.loadError}>
            <span>Checkout</span>

            <h1>
              Não foi possível carregar esta compra.
            </h1>

            <p>{loadError}</p>

            <Link
              href="/marketplace"
              className={styles.backButton}
            >
              Voltar ao marketplace
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className={styles.checkout}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link href="/" className={styles.brand}>
            <span className={styles.brandMark}>
              <Image src="/tz-mark.svg" alt="" width={40} height={40} />
            </span>

            <span>TZ STORE</span>
          </Link>

          <span className={styles.secure}>
            Compra protegida
          </span>
        </div>
      </header>

      <div className={styles.content}>
        <Link
          href={`/product/${encodeURIComponent(
            product?.slug || slug,
          )}`}
          className={styles.back}
        >
          ← Voltar ao produto
        </Link>

        <div className={styles.layout}>
          <section className={styles.formArea}>
            <div className={styles.heading}>
              <span className={styles.kicker}>
                Finalizar compra
              </span>

              <h1 className={styles.title}>Seus dados</h1>

              <p className={styles.subtitle}>
                Preencha seus dados para continuar.
              </p>
            </div>

            <div className={styles.form}>
              <div className={styles.field}>
                <label htmlFor="name">
                  Nome completo
                </label>

                <input
                  id="name"
                  className={styles.input}
                  type="text"
                  autoComplete="name"
                  placeholder="Seu nome"
                  value={name}
                  onChange={(e) =>
                    setName(e.target.value)
                  }
                  disabled={buying}
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="email">E-mail</label>

                <input
                  id="email"
                  className={styles.input}
                  type="email"
                  autoComplete="email"
                  placeholder="voce@email.com"
                  value={email}
                  onChange={(e) =>
                    setEmail(e.target.value)
                  }
                  disabled={buying}
                />

                <small>
                  Usaremos este e-mail para identificar sua
                  compra.
                </small>
              </div>

              <div className={styles.field}>
                <label htmlFor="document">CPF ou CNPJ</label>

                <input
                  id="document"
                  className={styles.input}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="000.000.000-00"
                  value={document}
                  onChange={(e) => setDocument(maskDocumentInput(e.target.value))}
                  disabled={buying}
                  aria-invalid={document.length > 0 && !isValidDocument(document)}
                />

                <small>
                  Obrigatório para emitir a compra e confirmar o pagamento.
                </small>
              </div>

              <div className={styles.field}>
                <label htmlFor="coupon">Cupom de desconto</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="coupon"
                    className={styles.input}
                    type="text"
                    autoComplete="off"
                    placeholder="Ex.: PROMO20"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    disabled={buying}
                    style={{ flex: 1, textTransform: "uppercase" }}
                  />
                  <button
                    type="button"
                    className={styles.submit}
                    style={{ width: "auto", paddingInline: 18 }}
                    onClick={() => void applyCoupon()}
                    disabled={buying || applyingCoupon || !couponInput.trim()}
                  >
                    {applyingCoupon ? "Aplicando..." : "Aplicar"}
                  </button>
                </div>
                {couponMessage && <small role="status">{couponMessage}</small>}
              </div>

              <div className={styles.method}>
                <div>
                  <span>Método de pagamento</span>
                  <strong>PIX</strong>
                </div>

                <span className={styles.methodActive}>
                  Selecionado
                </span>
              </div>

              {error && (
                <div
                  className={`${styles.alert} ${styles.error}`}
                >
                  {error}
                </div>
              )}

              {message && (
                <div
                  className={`${styles.alert} ${styles.success}`}
                >
                  {message}
                </div>
              )}

              <button
                className={styles.submit}
                type="button"
                onClick={buy}
                disabled={buying}
              >
                {buying && (
                  <span className={styles.spinner} />
                )}

                {buying
                  ? "Processando..."
                  : "Pagar com PIX"}
              </button>

              <p className={styles.terms}>
                Ao continuar, você confirma os dados
                informados para esta compra.
              </p>
            </div>
          </section>

          <aside className={styles.summary}>
            <div className={styles.summaryLabel}>
              Resumo
            </div>

            <div className={styles.product}>
              <div className={styles.productMark}>
                TZ
              </div>

              <div>
                <strong>{product?.name}</strong>
                <span>
                  {offer?.name || "Oferta principal"}
                </span>
              </div>
            </div>

            <div className={styles.summaryLine} />

            <CouponSummary
              priceCents={offer?.price ?? total ?? 0}
              discountCents={discount}
              totalCents={total}
              couponCode={data?.coupon?.code}
            />

            <div className={styles.summaryNote}>
              Pagamento único. O acesso será disponibilizado
              após a confirmação.
            </div>
          </aside>
        </div>
      </div>

      <footer className={styles.footer}>
        <div className={styles.footerInner}>
          <span>© TZ Store</span>
          <span>Pagamento seguro.</span>
        </div>
      </footer>
    </main>
  );
}

export default function CheckoutPage() {
  return (
    <Suspense
      fallback={
        <main className={styles.checkout}>
          <div className={styles.content}>
            <div className={styles.loading}>
              <div className={styles.loadingBox} />
              <div
                className={`${styles.loadingBox} ${styles.loadingBoxSmall}`}
              />
            </div>
          </div>
        </main>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
