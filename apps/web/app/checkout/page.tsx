"use client";

/**
 * Checkout multi-item + order bump.
 *
 * Dois modos, um fluxo só (POST /checkout/quote-cart →
 * POST /checkout/orders com payload de carrinho + idempotencyKey →
 * POST /checkout/orders/:id/confirm):
 * - /checkout?slug=...&ref=...  compra direta de um produto (link do
 *   produto/afiliado continua funcionando; quantidade editável aqui);
 * - /checkout                   carrinho persistido (lib/cart.ts).
 *
 * Preços, descontos, cupom por item e a oferta de order bump vêm
 * sempre da cotação do backend — nada é calculado/inventado no front.
 */

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import CartButton from "../components/CartButton";
import styles from "./Checkout.module.css";
import { apiErrorMessage } from "../../lib/api-error";
import { getSessionSnapshot } from "../../lib/api-session";
import { isValidDocument, maskDocumentInput, onlyDigits } from "../../lib/document";
import { trackEvent } from "../../lib/analytics";
import {
  CartItem,
  CartQuote,
  OrderConfirmation,
  clampQuantity,
  isKeyProduct,
  removeFromCart,
  setCartCoupon,
  setCartQuantity,
  useCart,
} from "../../lib/cart";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

function money(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function CheckoutHeader() {
  return (
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <Link href="/" className={styles.brand}>
          <span className={styles.brandMark}>
            <Image src="/tz-mark.svg" alt="" width={40} height={40} />
          </span>
          <span>TZ STORE</span>
        </Link>
        <span className={styles.headerActions}>
          <CartButton />
          <span className={styles.secure}>Compra protegida</span>
        </span>
      </div>
    </header>
  );
}

function CheckoutContent() {
  const searchParams = useSearchParams();
  const slugParam = searchParams.get("slug") || "";
  const refParam = searchParams.get("ref") || "";
  const directMode = Boolean(slugParam);

  const persistedCart = useCart();
  const [directItems, setDirectItems] = useState<CartItem[]>(() =>
    slugParam
      ? [{ slug: slugParam, quantity: 1, affiliateCode: refParam || undefined }]
      : [],
  );
  const items = directMode ? directItems : persistedCart;

  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const [quotedFingerprint, setQuotedFingerprint] = useState("");
  const [acceptBumpForSlug, setAcceptBumpForSlug] = useState<string | null>(null);
  const [declinedBumpKey, setDeclinedBumpKey] = useState("");
  const [couponInputs, setCouponInputs] = useState<Record<string, string>>({});
  const [couponMessages, setCouponMessages] = useState<Record<string, string>>({});
  const pendingCouponRef = useRef<{ slug: string; previous?: string } | null>(null);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [document, setDocument] = useState("");
  const [buying, setBuying] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<{
    result: OrderConfirmation;
    total?: number;
  } | null>(null);

  // Uma chave por tentativa de checkout: reutilizada no retry com o
  // mesmo carrinho (idempotência de verdade) e regenerada quando o
  // carrinho muda ou depois do sucesso.
  const idempotencyRef = useRef<{ key: string; fingerprint: string } | null>(null);

  const fingerprint = useMemo(
    () =>
      [
        ...items.map(
          (item) =>
            `${item.slug}:${item.quantity}:${item.couponCode || ""}:${item.affiliateCode || ""}`,
        ),
        `bump:${acceptBumpForSlug || ""}`,
      ].join("|"),
    [items, acceptBumpForSlug],
  );
  const quoting = items.length > 0 && quotedFingerprint !== fingerprint && !confirmation;

  function updateItems(next: CartItem[]) {
    if (directMode) setDirectItems(next);
  }

  function changeQuantity(slug: string, quantity: number, type?: string | null) {
    if (directMode) {
      updateItems(
        directItems.map((item) =>
          item.slug === slug
            ? { ...item, quantity: clampQuantity(type ?? item.type, quantity) }
            : item,
        ),
      );
    } else {
      setCartQuantity(slug, quantity, type);
    }
  }

  function removeItem(slug: string) {
    if (directMode) updateItems(directItems.filter((item) => item.slug !== slug));
    else removeFromCart(slug);
    if (acceptBumpForSlug === slug) setAcceptBumpForSlug(null);
  }

  function applyCoupon(slug: string) {
    const code = (couponInputs[slug] || "").trim().toUpperCase();
    const current = items.find((item) => item.slug === slug);
    pendingCouponRef.current = { slug, previous: current?.couponCode };
    setCouponMessages((prev) => ({ ...prev, [slug]: "" }));
    if (directMode) {
      updateItems(
        directItems.map((item) =>
          item.slug === slug ? { ...item, couponCode: code || undefined } : item,
        ),
      );
    } else {
      setCartCoupon(slug, code);
    }
  }

  // Cotação do carrinho (com bump aceito, se houver).
  useEffect(() => {
    if (items.length === 0 || confirmation) return;
    let active = true;
    const timer = setTimeout(() => {
      fetch(`${API}/checkout/quote-cart`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((item) => ({
            slug: item.slug,
            quantity: item.quantity,
            couponCode: item.couponCode || undefined,
            affiliateCode: item.affiliateCode || undefined,
          })),
          acceptBumpForSlug: acceptBumpForSlug || undefined,
        }),
      })
        .then(async (response) => {
          const result = await response.json().catch(() => null);
          if (!response.ok) {
            throw new Error(
              apiErrorMessage(response.status, result, "Não foi possível cotar seu carrinho."),
            );
          }
          return result as CartQuote;
        })
        .then((result) => {
          if (!active) return;
          setQuote(result);
          setQuoteError("");
          setQuotedFingerprint(fingerprint);
          const pending = pendingCouponRef.current;
          if (pending) {
            pendingCouponRef.current = null;
            const quoted = result.items?.find((item) => item.slug === pending.slug);
            setCouponMessages((prev) => ({
              ...prev,
              [pending.slug]: quoted?.coupon
                ? `Cupom ${quoted.coupon.code} aplicado: ${quoted.coupon.percentOff}% de desconto neste item.`
                : "",
            }));
          }
        })
        .catch((err) => {
          if (!active) return;
          const pending = pendingCouponRef.current;
          if (pending) {
            // Cupom recusado: volta ao estado anterior e avisa no item,
            // sem derrubar a cotação do restante do carrinho.
            pendingCouponRef.current = null;
            setCouponMessages((prev) => ({
              ...prev,
              [pending.slug]: err?.message || "Cupom inválido para este item.",
            }));
            if (directMode) {
              setDirectItems((prev) =>
                prev.map((item) =>
                  item.slug === pending.slug
                    ? { ...item, couponCode: pending.previous }
                    : item,
                ),
              );
            } else {
              setCartCoupon(pending.slug, pending.previous || "");
            }
            return;
          }
          setQuoteError(err?.message || "Não foi possível cotar seu carrinho.");
          setQuotedFingerprint(fingerprint);
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
    // items/acceptBumpForSlug estão resumidos no fingerprint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint, confirmation]);

  const bumpOffer = quote?.orderBump || null;
  const bumpKey = bumpOffer
    ? `${bumpOffer.forSlug || items[0]?.slug || ""}:${bumpOffer.product.slug}`
    : "";
  const bumpAlreadyInCart = bumpOffer
    ? items.some((item) => item.slug === bumpOffer.product.slug)
    : false;
  const showBumpOffer =
    Boolean(bumpOffer) &&
    !acceptBumpForSlug &&
    !bumpAlreadyInCart &&
    declinedBumpKey !== bumpKey;

  async function buy() {
    setMessage("");
    setError("");
    if (items.length === 0) {
      setError("Seu carrinho está vazio.");
      return;
    }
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
      const token = typeof window !== "undefined" ? getSessionSnapshot() : "";
      const headers = {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };

      if (!idempotencyRef.current || idempotencyRef.current.fingerprint !== fingerprint) {
        idempotencyRef.current = { key: crypto.randomUUID(), fingerprint };
      }

      const orderResponse = await fetch(`${API}/checkout/orders`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          items: items.map((item) => ({
            slug: item.slug,
            quantity: item.quantity,
            couponCode: item.couponCode || undefined,
            affiliateCode: item.affiliateCode || undefined,
          })),
          acceptBumpForSlug: acceptBumpForSlug || undefined,
          idempotencyKey: idempotencyRef.current.key,
          name: name.trim(),
          email: email.trim(),
          document: onlyDigits(document),
          method: "PIX",
        }),
      });
      const order = await orderResponse.json().catch(() => null);
      if (!orderResponse.ok || !order?.orderId) {
        throw new Error(
          apiErrorMessage(orderResponse.status, order, "Não foi possível criar o pedido."),
        );
      }

      setMessage("Pagamento aprovado. Liberando seus itens...");

      const confirmResponse = await fetch(`${API}/checkout/orders/${order.orderId}/confirm`, {
        method: "POST",
        headers,
        body: JSON.stringify({ checkoutToken: order.checkoutToken }),
      });
      const confirmBody = await confirmResponse.json().catch(() => null);
      const result = confirmBody as OrderConfirmation | null;
      if (
        !confirmResponse.ok ||
        !result ||
        (!result.accessUrl && !(result.items && result.items.length > 0) && !result.keyDelivery)
      ) {
        throw new Error(
          apiErrorMessage(confirmResponse.status, confirmBody, "Não foi possível confirmar o pagamento."),
        );
      }

      trackEvent("PURCHASE", { productSlug: items[0]?.slug });
      // Sucesso: nova chave para a próxima compra e itens comprados
      // fora do carrinho persistido (inclui o bump, se estava lá).
      idempotencyRef.current = null;
      const purchasedSlugs = new Set(items.map((item) => item.slug));
      if (bumpOffer) purchasedSlugs.add(bumpOffer.product.slug);
      purchasedSlugs.forEach((slug) => removeFromCart(slug));
      setConfirmation({ result, total: typeof order.total === "number" ? order.total : quote?.total });
    } catch (err: any) {
      setError(err?.message || "Ocorreu um erro no pagamento.");
    } finally {
      setBuying(false);
    }
  }

  if (confirmation) {
    const { result, total } = confirmation;
    const confirmedItems = result.items || [];
    return (
      <main className={styles.checkout}>
        <CheckoutHeader />
        <div className={styles.content}>
          <section className={styles.confirmation} aria-label="Compra confirmada">
            <span className={styles.kicker}>Compra confirmada</span>
            <h1 className={styles.title}>Pagamento aprovado.</h1>
            <p className={styles.subtitle}>
              Seus itens já estão liberados. Keys ficam mascaradas aqui e na sua
              biblioteca até você revelar.
            </p>

            {confirmedItems.length > 0 ? (
              <ul className={styles.confirmList}>
                {confirmedItems.map((item) => (
                  <li className={styles.confirmItem} key={item.id}>
                    <div className={styles.confirmHead}>
                      <strong>{item.productName}</strong>
                      {item.isBump ? <span className={styles.bumpBadge}>Oferta extra</span> : null}
                    </div>
                    <span className={styles.itemMeta}>
                      {item.quantity} {item.quantity === 1 ? "unidade" : "unidades"}
                      {typeof item.total === "number" ? ` · ${money(item.total)}` : ""}
                      {item.status ? ` · ${item.status}` : ""}
                    </span>
                    {(item.keyDeliveries || []).map((delivery) => (
                      <span className={styles.keyLine} key={delivery.id}>
                        <code>{delivery.maskedKey}</code>
                        <span>
                          {delivery.platformLabel || delivery.platform || "Key digital"} ·{" "}
                          <Link href={delivery.libraryUrl || "/account"}>ver na biblioteca</Link>
                        </span>
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            ) : result.keyDelivery?.maskedKey ? (
              <p className={styles.keyLine}>
                <code>{result.keyDelivery.maskedKey}</code>
                <span>
                  {result.keyDelivery.platformLabel || "Key digital"} ·{" "}
                  <Link href={result.keyDelivery.libraryUrl || "/account"}>ver na biblioteca</Link>
                </span>
              </p>
            ) : null}

            {typeof total === "number" ? (
              <div className={styles.summaryTotal}>
                <span>Total pago</span>
                <strong>{money(total)}</strong>
              </div>
            ) : null}

            <div className={styles.confirmActions}>
              {result.accessUrl ? (
                <a className={styles.submit} href={result.accessUrl}>
                  Acessar minha compra
                </a>
              ) : null}
              <Link className={styles.backButton} href="/account">
                Minha biblioteca
              </Link>
              <Link className={styles.backButton} href="/marketplace">
                Continuar comprando
              </Link>
            </div>
          </section>
        </div>
      </main>
    );
  }

  if (items.length === 0) {
    return (
      <main className={styles.checkout}>
        <CheckoutHeader />
        <div className={styles.content}>
          <div className={styles.loadError}>
            <span>Checkout</span>
            <h1>Seu carrinho está vazio.</h1>
            <p>Adicione um produto ao carrinho ou compre direto pela página do produto.</p>
            <Link href="/marketplace" className={styles.backButton}>
              Explorar produtos
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const quotedItems = quote?.items || [];
  const belowMinimum =
    typeof quote?.minOrderTotal === "number" &&
    typeof quote?.total === "number" &&
    quote.total < quote.minOrderTotal;

  return (
    <main className={styles.checkout}>
      <CheckoutHeader />

      <div className={styles.content}>
        <Link href="/marketplace" className={styles.back}>
          ← Continuar comprando
        </Link>

        <div className={styles.layout}>
          <section className={styles.formArea}>
            <div className={styles.heading}>
              <span className={styles.kicker}>Finalizar compra</span>
              <h1 className={styles.title}>Seus dados</h1>
              <p className={styles.subtitle}>
                {items.length === 1
                  ? "Preencha seus dados para continuar."
                  : `Preencha seus dados para comprar ${items.length} produtos em um único pedido.`}
              </p>
            </div>

            <div className={styles.form}>
              <div className={styles.field}>
                <label htmlFor="name">Nome completo</label>
                <input
                  id="name"
                  className={styles.input}
                  type="text"
                  autoComplete="name"
                  placeholder="Seu nome"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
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
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={buying}
                />
                <small>Usaremos este e-mail para identificar sua compra.</small>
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
                <small>Obrigatório para emitir a compra e confirmar o pagamento.</small>
              </div>

              {showBumpOffer && bumpOffer ? (
                <section className={styles.bumpCard} aria-label="Oferta extra">
                  <span className={styles.bumpBadge}>
                    Oferta extra · −{bumpOffer.discountPercent}%
                  </span>
                  <div className={styles.bumpBody}>
                    <span className={styles.itemCover}>
                      {bumpOffer.product.coverUrl ? (
                        <Image
                          src={bumpOffer.product.coverUrl}
                          alt={`Capa de ${bumpOffer.product.name}`}
                          fill
                          sizes="64px"
                          className={styles.itemCoverImg}
                        />
                      ) : (
                        <span aria-hidden="true">{bumpOffer.product.name.charAt(0).toUpperCase()}</span>
                      )}
                    </span>
                    <div className={styles.bumpInfo}>
                      <strong>{bumpOffer.product.name}</strong>
                      <span>
                        Adicione agora por{" "}
                        <s>{money(bumpOffer.offerPrice)}</s>{" "}
                        <b className={styles.bumpPrice}>{money(bumpOffer.bumpPrice)}</b>
                      </span>
                      <small>Vai junto no mesmo pedido, com esse desconto só nesta compra.</small>
                    </div>
                  </div>
                  <div className={styles.bumpActions}>
                    <button
                      type="button"
                      className={styles.submit}
                      disabled={buying || quoting}
                      onClick={() =>
                        setAcceptBumpForSlug(bumpOffer.forSlug || items[0]?.slug || null)
                      }
                    >
                      Adicionar por {money(bumpOffer.bumpPrice)}
                    </button>
                    <button
                      type="button"
                      className={styles.bumpDecline}
                      disabled={buying}
                      onClick={() => setDeclinedBumpKey(bumpKey)}
                    >
                      Não, obrigado
                    </button>
                  </div>
                </section>
              ) : null}

              <div className={styles.method}>
                <div>
                  <span>Método de pagamento</span>
                  <strong>PIX</strong>
                </div>
                <span className={styles.methodActive}>Selecionado</span>
              </div>

              {error && <div className={`${styles.alert} ${styles.error}`}>{error}</div>}
              {message && <div className={`${styles.alert} ${styles.success}`}>{message}</div>}

              <button
                className={styles.submit}
                type="button"
                onClick={buy}
                disabled={buying || quoting || !quote || Boolean(quoteError) || belowMinimum}
              >
                {buying && <span className={styles.spinner} />}
                {buying
                  ? "Processando..."
                  : quoting
                    ? "Atualizando valores..."
                    : quote
                      ? `Pagar ${money(quote.total)} com PIX`
                      : "Pagar com PIX"}
              </button>

              <p className={styles.terms}>
                Ao continuar, você confirma os dados informados para esta compra.
              </p>
            </div>
          </section>

          <aside className={styles.summary} aria-label="Resumo do pedido">
            <div className={styles.summaryLabel}>
              {items.length === 1 ? "Resumo" : `Seu carrinho · ${items.length} produtos`}
            </div>

            {quoteError ? (
              <div className={`${styles.alert} ${styles.error}`} role="alert">
                {quoteError}
              </div>
            ) : null}

            <ul className={styles.itemList}>
              {(quotedItems.length > 0
                ? quotedItems
                : items.map((item) => ({
                    slug: item.slug,
                    product: {
                      id: item.slug,
                      name: item.name || item.slug,
                      slug: item.slug,
                      coverUrl: item.coverUrl,
                      type: item.type,
                      platform: item.platform,
                    },
                    quantity: item.quantity,
                    unitPrice: 0,
                    subtotal: 0,
                    discount: 0,
                    total: 0,
                    coupon: null,
                    isBump: false,
                    bumpForSlug: null,
                  }))
              ).map((quoted) => {
                const cartItem = items.find((item) => item.slug === quoted.slug);
                const type = quoted.product.type ?? cartItem?.type;
                const keyProduct = isKeyProduct(type);
                const outOfStock =
                  keyProduct &&
                  "keyAvailability" in quoted.product &&
                  quoted.product.keyAvailability &&
                  !quoted.product.keyAvailability.inStock;
                return (
                  <li className={styles.cartItem} key={`${quoted.slug}-${quoted.isBump ? "bump" : "item"}`}>
                    <span className={styles.itemCover}>
                      {quoted.product.coverUrl ? (
                        <Image
                          src={quoted.product.coverUrl}
                          alt={`Capa de ${quoted.product.name}`}
                          fill
                          sizes="64px"
                          className={styles.itemCoverImg}
                        />
                      ) : (
                        <span aria-hidden="true">{quoted.product.name.charAt(0).toUpperCase()}</span>
                      )}
                    </span>
                    <div className={styles.cartItemBody}>
                      <strong>
                        {quoted.product.name}
                        {quoted.isBump ? (
                          <span className={styles.bumpBadge}>Oferta extra</span>
                        ) : null}
                      </strong>
                      <span className={styles.itemMeta}>
                        {keyProduct
                          ? "Key de jogo · uma key por unidade"
                          : "Acesso digital · quantidade fixa em 1"}
                        {quote ? ` · ${money(quoted.unitPrice)} cada` : ""}
                      </span>
                      {outOfStock ? (
                        <span className={styles.itemWarning}>Sem keys em estoque no momento.</span>
                      ) : null}

                      <div className={styles.itemRow}>
                        {quoted.isBump ? (
                          <button
                            type="button"
                            className={styles.removeButton}
                            disabled={buying}
                            onClick={() => {
                              setAcceptBumpForSlug(null);
                              setDeclinedBumpKey(bumpKey);
                            }}
                          >
                            Remover oferta extra
                          </button>
                        ) : keyProduct ? (
                          <span className={styles.qty} aria-label={`Quantidade de ${quoted.product.name}`}>
                            <button
                              type="button"
                              disabled={buying || quoted.quantity <= 1}
                              onClick={() => changeQuantity(quoted.slug, quoted.quantity - 1, type)}
                              aria-label={`Diminuir quantidade de ${quoted.product.name}`}
                            >
                              −
                            </button>
                            <b>{quoted.quantity}</b>
                            <button
                              type="button"
                              disabled={buying}
                              onClick={() => changeQuantity(quoted.slug, quoted.quantity + 1, type)}
                              aria-label={`Aumentar quantidade de ${quoted.product.name}`}
                            >
                              +
                            </button>
                          </span>
                        ) : (
                          <span className={styles.itemMeta}>1 unidade</span>
                        )}
                        {quote ? <b>{money(quoted.total)}</b> : null}
                      </div>

                      {quote && quoted.discount > 0 ? (
                        <span className={styles.itemDiscount}>
                          {money(quoted.subtotal)} − {money(quoted.discount)} de desconto
                          {quoted.coupon?.code ? ` · cupom ${quoted.coupon.code}` : ""}
                          {quoted.isBump ? " · preço da oferta extra" : ""}
                        </span>
                      ) : null}

                      {!quoted.isBump ? (
                        <div className={styles.couponRow}>
                          <input
                            className={styles.couponInput}
                            type="text"
                            autoComplete="off"
                            placeholder="Cupom deste item"
                            aria-label={`Cupom de desconto para ${quoted.product.name}`}
                            value={couponInputs[quoted.slug] ?? cartItem?.couponCode ?? ""}
                            onChange={(e) =>
                              setCouponInputs((prev) => ({
                                ...prev,
                                [quoted.slug]: e.target.value.toUpperCase(),
                              }))
                            }
                            disabled={buying}
                          />
                          <button
                            type="button"
                            className={styles.couponButton}
                            disabled={buying || quoting}
                            onClick={() => applyCoupon(quoted.slug)}
                          >
                            Aplicar
                          </button>
                          <button
                            type="button"
                            className={styles.removeButton}
                            disabled={buying}
                            onClick={() => removeItem(quoted.slug)}
                          >
                            Remover
                          </button>
                        </div>
                      ) : null}
                      {couponMessages[quoted.slug] ? (
                        <span className={styles.itemMeta} role="status">
                          {couponMessages[quoted.slug]}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className={styles.summaryLine} />

            {quoting && !quote ? (
              <p className={styles.itemMeta} role="status">Cotando seu carrinho...</p>
            ) : quote ? (
              <>
                <div className={styles.summaryRow}>
                  <span>Subtotal</span>
                  <strong>{money(quote.subtotal)}</strong>
                </div>
                {quote.discount > 0 ? (
                  <div className={styles.summaryRow}>
                    <span>Descontos</span>
                    <strong className={styles.itemDiscount}>−{money(quote.discount)}</strong>
                  </div>
                ) : null}
                <div className={styles.summaryTotal}>
                  <span>Total</span>
                  <strong>{money(quote.total)}</strong>
                </div>
                {belowMinimum ? (
                  <p className={styles.itemWarning} role="alert">
                    O pedido mínimo é {money(quote.minOrderTotal || 0)}. Adicione outro
                    produto para continuar.
                  </p>
                ) : null}
              </>
            ) : null}

            <div className={styles.summaryNote}>
              Pagamento único. Keys e acessos são liberados após a confirmação,
              item por item, na sua biblioteca.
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
              <div className={`${styles.loadingBox} ${styles.loadingBoxSmall}`} />
            </div>
          </div>
        </main>
      }
    >
      <CheckoutContent />
    </Suspense>
  );
}
