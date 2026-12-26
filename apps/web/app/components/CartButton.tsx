"use client";

/**
 * Botão de carrinho do header público + drawer com os itens.
 * Preços do drawer vêm de POST /checkout/quote-cart (nunca do
 * snapshot local); se a cotação falhar, mostra os itens sem preço
 * e o checkout recota de qualquer forma.
 */

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  CartQuote,
  cartCount,
  isKeyProduct,
  removeFromCart,
  setCartQuantity,
  useCart,
} from "../../lib/cart";
import styles from "./CartButton.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

function money(cents: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

export default function CartButton() {
  const items = useCart();
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoteError, setQuoteError] = useState("");
  const count = cartCount(items);

  // Recota ao abrir e a cada mudança de itens/quantidade/cupom.
  const fingerprint = items
    .map((item) => `${item.slug}:${item.quantity}:${item.couponCode || ""}`)
    .join("|");

  useEffect(() => {
    if (!open || items.length === 0) return;
    let active = true;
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
      }),
    })
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok) throw new Error("quote");
        return result as CartQuote;
      })
      .then((result) => {
        if (active) {
          setQuote(result);
          setQuoteError("");
        }
      })
      .catch(() => {
        if (active) {
          setQuote(null);
          setQuoteError("Não foi possível cotar agora. Os valores finais aparecem no checkout.");
        }
      });
    return () => {
      active = false;
    };
    // fingerprint cobre itens/quantidade/cupom; items é derivado dele.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fingerprint]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const quoteBySlug = new Map((quote?.items || []).map((item) => [item.slug, item]));

  return (
    <>
      <button
        type="button"
        className={styles.cartButton}
        onClick={() => setOpen(true)}
        aria-label={count > 0 ? `Abrir carrinho, ${count} ${count === 1 ? "item" : "itens"}` : "Abrir carrinho"}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 4h2l2.4 12.2a1.6 1.6 0 0 0 1.6 1.3h8.9a1.6 1.6 0 0 0 1.6-1.3L21 8H6" />
          <circle cx="9.5" cy="20.5" r="1.4" />
          <circle cx="17.5" cy="20.5" r="1.4" />
        </svg>
        <span className={styles.cartLabel}>Carrinho</span>
        {count > 0 ? <span className={styles.cartCount}>{count}</span> : null}
      </button>

      {open ? (
        <div className={styles.overlay} role="presentation" onClick={() => setOpen(false)}>
          <aside
            className={styles.drawer}
            role="dialog"
            aria-modal="true"
            aria-label="Seu carrinho"
            onClick={(event) => event.stopPropagation()}
          >
            <div className={styles.drawerHead}>
              <div>
                <span className={styles.kicker}>TZ STORE</span>
                <h2>Seu carrinho</h2>
              </div>
              <button type="button" className={styles.close} onClick={() => setOpen(false)} aria-label="Fechar carrinho">
                ×
              </button>
            </div>

            {items.length === 0 ? (
              <div className={styles.empty}>
                <strong>Seu carrinho está vazio.</strong>
                <p>Adicione um jogo ou produto digital para comprar vários itens de uma vez.</p>
                <Link href="/marketplace" className={styles.primary} onClick={() => setOpen(false)}>
                  Explorar produtos
                </Link>
              </div>
            ) : (
              <>
                <ul className={styles.list}>
                  {items.map((item) => {
                    const quoted = quoteBySlug.get(item.slug);
                    const name = quoted?.product?.name || item.name || item.slug;
                    const cover = quoted?.product?.coverUrl || item.coverUrl;
                    const type = quoted?.product?.type ?? item.type;
                    return (
                      <li className={styles.item} key={item.slug}>
                        <span className={styles.cover}>
                          {cover ? (
                            <Image src={cover} alt={`Capa de ${name}`} fill sizes="56px" className={styles.coverImg} />
                          ) : (
                            <span aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
                          )}
                        </span>
                        <div className={styles.itemBody}>
                          <strong>{name}</strong>
                          <span className={styles.itemMeta}>
                            {isKeyProduct(type) ? "Key de jogo" : "Acesso digital · quantidade 1"}
                            {quoted ? ` · ${money(quoted.unitPrice)} cada` : ""}
                          </span>
                          <div className={styles.itemRow}>
                            {isKeyProduct(type) ? (
                              <span className={styles.qty} aria-label={`Quantidade de ${name}`}>
                                <button
                                  type="button"
                                  onClick={() => setCartQuantity(item.slug, item.quantity - 1, type)}
                                  disabled={item.quantity <= 1}
                                  aria-label={`Diminuir quantidade de ${name}`}
                                >
                                  −
                                </button>
                                <b>{item.quantity}</b>
                                <button
                                  type="button"
                                  onClick={() => setCartQuantity(item.slug, item.quantity + 1, type)}
                                  aria-label={`Aumentar quantidade de ${name}`}
                                >
                                  +
                                </button>
                              </span>
                            ) : (
                              <span className={styles.qtyFixed}>1 unidade</span>
                            )}
                            {quoted ? <b className={styles.itemTotal}>{money(quoted.total)}</b> : null}
                          </div>
                          {quoted && quoted.discount > 0 ? (
                            <span className={styles.itemDiscount}>
                              Desconto de {money(quoted.discount)}
                              {quoted.coupon?.code ? ` · cupom ${quoted.coupon.code}` : ""}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className={styles.remove}
                          onClick={() => removeFromCart(item.slug)}
                          aria-label={`Remover ${name} do carrinho`}
                        >
                          Remover
                        </button>
                      </li>
                    );
                  })}
                </ul>

                {quoteError ? <p className={styles.note} role="status">{quoteError}</p> : null}

                {quote ? (
                  <div className={styles.totals}>
                    <div><span>Subtotal</span><b>{money(quote.subtotal)}</b></div>
                    {quote.discount > 0 ? (
                      <div className={styles.discountRow}><span>Descontos</span><b>−{money(quote.discount)}</b></div>
                    ) : null}
                    <div className={styles.grandTotal}><span>Total</span><b>{money(quote.total)}</b></div>
                  </div>
                ) : null}

                <Link href="/checkout" className={styles.primary} onClick={() => setOpen(false)}>
                  Finalizar compra
                </Link>
                <button type="button" className={styles.secondary} onClick={() => setOpen(false)}>
                  Continuar comprando
                </button>
              </>
            )}
          </aside>
        </div>
      ) : null}
    </>
  );
}
