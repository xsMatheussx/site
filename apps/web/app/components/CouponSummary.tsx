import styles from "../checkout/Checkout.module.css";

export type CouponSummaryProps = {
  /** Preço da oferta em centavos. */
  priceCents: number;
  /** Desconto aplicado em centavos (0 = sem cupom). */
  discountCents?: number;
  /** Total em centavos; padrão: preço - desconto. */
  totalCents?: number;
  couponCode?: string | null;
};

function money(value: number) {
  return `R$ ${(value / 100).toFixed(2).replace(".", ",")}`;
}

/** Linhas de valores do resumo do checkout, incluindo o cupom. */
export default function CouponSummary({
  priceCents,
  discountCents = 0,
  totalCents,
  couponCode,
}: CouponSummaryProps) {
  const total = totalCents ?? Math.max(priceCents - discountCents, 0);
  return (
    <>
      <div className={styles.summaryRow}>
        <span>Produto</span>
        <strong>{money(priceCents)}</strong>
      </div>

      {discountCents > 0 && (
        <div className={styles.summaryRow}>
          <span>Cupom {couponCode}</span>
          <strong>-{money(discountCents)}</strong>
        </div>
      )}

      <div className={styles.summaryRow}>
        <span>Pagamento</span>
        <span>PIX</span>
      </div>

      <div className={styles.summaryTotal}>
        <span>Total</span>
        <strong>{money(total)}</strong>
      </div>
    </>
  );
}
