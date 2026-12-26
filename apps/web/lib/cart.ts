"use client";

/**
 * Carrinho multi-item da TZ Store.
 *
 * Persistência só no cliente (localStorage `tz_cart_v1`), seguindo o
 * padrão das outras flags locais (tz_session etc.): guarda slug,
 * quantidade, cupom/afiliado e um snapshot de exibição (nome/capa/tipo).
 * Preço NUNCA vem daqui — toda cotação é do backend
 * (POST /checkout/quote-cart) e o pedido é criado com o payload de
 * carrinho (POST /checkout/orders).
 *
 * Regra de quantidade: key de jogo (GAME_KEY) aceita quantidade
 * (1..MAX_KEY_QUANTITY, uma key entregue por unidade); produto de
 * acesso digital é sempre 1.
 */

import { useSyncExternalStore } from "react";

export const CART_STORAGE_KEY = "tz_cart_v1";
export const CART_CHANGED_EVENT = "tz-cart-changed";
export const MAX_KEY_QUANTITY = 10;

export type CartItem = {
  slug: string;
  quantity: number;
  couponCode?: string;
  affiliateCode?: string;
  /** Snapshot só para exibição no drawer; preço vem da cotação. */
  name?: string;
  coverUrl?: string | null;
  type?: string | null;
  platform?: string | null;
};

export function isKeyProduct(type?: string | null): boolean {
  return type === "GAME_KEY";
}

export function clampQuantity(type: string | null | undefined, quantity: number): number {
  if (!isKeyProduct(type)) return 1;
  if (!Number.isFinite(quantity)) return 1;
  return Math.min(MAX_KEY_QUANTITY, Math.max(1, Math.trunc(quantity)));
}

function sanitize(raw: unknown): CartItem[] {
  if (!Array.isArray(raw)) return [];
  const items: CartItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<CartItem>;
    if (typeof item.slug !== "string" || !item.slug.trim()) continue;
    if (items.some((existing) => existing.slug === item.slug)) continue;
    items.push({
      slug: item.slug,
      quantity: clampQuantity(item.type, Number(item.quantity) || 1),
      couponCode: typeof item.couponCode === "string" && item.couponCode ? item.couponCode : undefined,
      affiliateCode:
        typeof item.affiliateCode === "string" && item.affiliateCode ? item.affiliateCode : undefined,
      name: typeof item.name === "string" ? item.name : undefined,
      coverUrl: typeof item.coverUrl === "string" ? item.coverUrl : null,
      type: typeof item.type === "string" ? item.type : null,
      platform: typeof item.platform === "string" ? item.platform : null,
    });
  }
  return items;
}

export function readCart(): CartItem[] {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    return raw ? sanitize(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

function writeCart(items: CartItem[]): CartItem[] {
  const clean = sanitize(items);
  try {
    if (clean.length === 0) localStorage.removeItem(CART_STORAGE_KEY);
    else localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // localStorage indisponível: o carrinho vive só nesta tela.
  }
  window.dispatchEvent(new Event(CART_CHANGED_EVENT));
  return clean;
}

/** Adiciona (ou soma quantidade, se já estiver no carrinho). */
export function addToCart(item: CartItem): CartItem[] {
  const items = readCart();
  const existing = items.find((entry) => entry.slug === item.slug);
  if (existing) {
    existing.quantity = clampQuantity(
      existing.type ?? item.type,
      existing.quantity + (Number(item.quantity) || 1),
    );
    existing.name = item.name ?? existing.name;
    existing.coverUrl = item.coverUrl ?? existing.coverUrl;
    existing.type = item.type ?? existing.type;
    existing.platform = item.platform ?? existing.platform;
    if (item.affiliateCode) existing.affiliateCode = item.affiliateCode;
    return writeCart(items);
  }
  return writeCart([
    ...items,
    { ...item, quantity: clampQuantity(item.type, Number(item.quantity) || 1) },
  ]);
}

export function removeFromCart(slug: string): CartItem[] {
  return writeCart(readCart().filter((item) => item.slug !== slug));
}

export function setCartQuantity(
  slug: string,
  quantity: number,
  type?: string | null,
): CartItem[] {
  return writeCart(
    readCart().map((item) =>
      item.slug === slug
        ? {
            ...item,
            // Tipo vindo da cotação corrige snapshot antigo sem tipo.
            type: type ?? item.type,
            quantity: clampQuantity(type ?? item.type, quantity),
          }
        : item,
    ),
  );
}

export function setCartCoupon(slug: string, couponCode: string): CartItem[] {
  const code = couponCode.trim().toUpperCase();
  return writeCart(
    readCart().map((item) =>
      item.slug === slug ? { ...item, couponCode: code || undefined } : item,
    ),
  );
}

export function clearCart(): CartItem[] {
  return writeCart([]);
}

export function cartCount(items: CartItem[]): number {
  return items.reduce((total, item) => total + item.quantity, 0);
}

// Snapshot estável para useSyncExternalStore: só muda de referência
// quando o conteúdo serializado muda.
let cachedRaw: string | null = null;
let cachedItems: CartItem[] = [];
const EMPTY: CartItem[] = [];

function getCartSnapshot(): CartItem[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(CART_STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedItems = raw ? sanitize(safeParse(raw)) : EMPTY;
  }
  return cachedItems;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function subscribeCart(callback: () => void) {
  window.addEventListener(CART_CHANGED_EVENT, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(CART_CHANGED_EVENT, callback);
    window.removeEventListener("storage", callback);
  };
}

export function useCart(): CartItem[] {
  return useSyncExternalStore(subscribeCart, getCartSnapshot, () => EMPTY);
}

/* ------------------------------------------------------------------ */
/* Tipos do contrato de checkout multi-item + order bump (backend).   */
/* Valores monetários em centavos, como no restante da API.           */
/* ------------------------------------------------------------------ */

export type BumpProduct = {
  id: string;
  name: string;
  slug: string;
  coverUrl?: string | null;
  type?: string | null;
  platform?: string | null;
};

export type OrderBumpOffer = {
  product: BumpProduct;
  offerPrice: number;
  discountPercent: number;
  bumpPrice: number;
  /** Presente no quote-cart: slug do item que originou a oferta. */
  forSlug?: string;
};

export type CartQuoteItem = {
  slug: string;
  product: BumpProduct & {
    keyAvailability?: { platformLabel?: string | null; inStock: boolean } | null;
  };
  offer?: { id: string; name: string; price: number } | null;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  discount: number;
  total: number;
  coupon?: { code: string; percentOff: number } | null;
  isBump?: boolean;
  bumpForSlug?: string | null;
};

export type CartQuote = {
  items: CartQuoteItem[];
  subtotal: number;
  discount: number;
  total: number;
  minOrderTotal?: number;
  orderBump: OrderBumpOffer | null;
};

export type OrderItemResult = {
  id: string;
  productName: string;
  slug?: string;
  quantity: number;
  total?: number;
  isBump?: boolean;
  status?: string;
  accessId?: string | null;
  keyDeliveries?: Array<{
    id: string;
    platform?: string | null;
    platformLabel?: string | null;
    maskedKey: string;
    libraryUrl?: string | null;
  }>;
};

export type OrderConfirmation = {
  paid?: boolean;
  items?: OrderItemResult[];
  accessId?: string | null;
  accessUrl?: string | null;
  keyDelivery?: {
    id?: string;
    platformLabel?: string | null;
    maskedKey?: string;
    libraryUrl?: string | null;
  } | null;
};
