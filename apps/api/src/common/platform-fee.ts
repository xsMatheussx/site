/**
 * Taxa de plataforma da TZ Store (decisão do dono, 2026-12-13).
 *
 * Padrões (configuráveis por ambiente, sem deploy de código):
 * - Pix:           4,9% + R$ 1,99 por venda
 * - Cartão/boleto: 8,9% + R$ 1,99 por venda
 *
 * Referência de mercado pesquisada em 2026-12-13: Hotmart 9,9% +
 * R$ 2,49; Kiwify 8,99% + R$ 2,49; Eduzz 4,9% + R$ 2,49 (venda
 * direta) / 8,9% (com afiliado); Cakto Pix 0% + R$ 2,49 e cartão
 * 4,99% + R$ 2,49. A TZ fica abaixo das grandes no Pix e no cartão,
 * mas com margem positiva para a plataforma em toda venda.
 *
 * Ordem do cálculo (padrão das plataformas de infoproduto):
 * 1. Taxa da plataforma sobre o valor final pago pelo comprador
 *    (já com desconto de cupom). A taxa é descontada do produtor,
 *    nunca somada ao preço de quem compra.
 * 2. Comissão do afiliado sobre o líquido após a taxa
 *    (percentual) ou o valor fixo limitado a esse líquido.
 * 3. Produtor recebe o restante. Nunca negativo: a taxa tem teto
 *    no valor da venda e a comissão é limitada ao líquido.
 *
 * Venda mínima: total abaixo de MIN_ORDER_TOTAL_CENTS (padrão
 * R$ 5,00) é recusado no checkout, para a parte fixa da taxa não
 * engolir a venda inteira.
 *
 * Reembolso/chargeback: a taxa é revertida na mesma proporção do
 * valor devolvido (reembolso total devolve a taxa inteira).
 *
 * Variáveis de ambiente:
 * - PLATFORM_FEE_PIX_PERCENT        (ex.: "4.9")
 * - PLATFORM_FEE_PIX_FIXED_CENTS    (ex.: "199")
 * - PLATFORM_FEE_CARD_PERCENT       (ex.: "8.9")
 * - PLATFORM_FEE_CARD_FIXED_CENTS   (ex.: "199")
 * - PLATFORM_FEE_BOLETO_PERCENT / _FIXED_CENTS (padrão: igual ao cartão)
 * - MIN_ORDER_TOTAL_CENTS           (ex.: "500")
 */

export type PaymentMethodKind = 'pix' | 'credit_card' | 'boleto' | string;

export type PlatformFeeConfig = {
  pixPercent: number;
  pixFixedCents: number;
  cardPercent: number;
  cardFixedCents: number;
  boletoPercent: number;
  boletoFixedCents: number;
  minOrderTotalCents: number;
};

function parsePercent(raw: string | undefined, fallback: number): number {
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(String(raw).replace(',', '.'));
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : fallback;
}

function parseCents(raw: string | undefined, fallback: number): number {
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function platformFeeConfig(
  env: NodeJS.ProcessEnv = process.env,
): PlatformFeeConfig {
  const cardPercent = parsePercent(env.PLATFORM_FEE_CARD_PERCENT, 8.9);
  const cardFixedCents = parseCents(env.PLATFORM_FEE_CARD_FIXED_CENTS, 199);
  return {
    pixPercent: parsePercent(env.PLATFORM_FEE_PIX_PERCENT, 4.9),
    pixFixedCents: parseCents(env.PLATFORM_FEE_PIX_FIXED_CENTS, 199),
    cardPercent,
    cardFixedCents,
    boletoPercent: parsePercent(env.PLATFORM_FEE_BOLETO_PERCENT, cardPercent),
    boletoFixedCents: parseCents(env.PLATFORM_FEE_BOLETO_FIXED_CENTS, cardFixedCents),
    minOrderTotalCents: parseCents(env.MIN_ORDER_TOTAL_CENTS, 500),
  };
}

export function feeRateFor(
  method: PaymentMethodKind,
  config: PlatformFeeConfig = platformFeeConfig(),
): { percent: number; fixedCents: number } {
  const normalized = String(method ?? '').toLowerCase();
  if (normalized === 'pix') {
    return { percent: config.pixPercent, fixedCents: config.pixFixedCents };
  }
  if (normalized === 'boleto') {
    return { percent: config.boletoPercent, fixedCents: config.boletoFixedCents };
  }
  // credit_card e qualquer método futuro: faixa do cartão.
  return { percent: config.cardPercent, fixedCents: config.cardFixedCents };
}

/** Taxa em centavos sobre o total pago, com teto no próprio total. */
export function calculatePlatformFee(
  totalCents: number,
  method: PaymentMethodKind,
  config: PlatformFeeConfig = platformFeeConfig(),
): number {
  if (!Number.isFinite(totalCents) || totalCents <= 0) return 0;
  const { percent, fixedCents } = feeRateFor(method, config);
  const fee = Math.round((totalCents * percent) / 100) + fixedCents;
  return Math.min(totalCents, Math.max(0, fee));
}

export type SaleSplit = {
  total: number;
  platformFee: number;
  commission: number;
  producerNet: number;
};

/**
 * Divide o valor pago entre plataforma, afiliado e produtor.
 * commissionType/Value vêm do programa de afiliados (pode ser null).
 */
export function calculateSaleSplit(
  totalCents: number,
  method: PaymentMethodKind,
  commissionType?: string | null,
  commissionValue?: number | null,
  config: PlatformFeeConfig = platformFeeConfig(),
): SaleSplit {
  const total = Math.max(0, Math.floor(totalCents) || 0);
  const platformFee = calculatePlatformFee(total, method, config);
  const afterFee = total - platformFee;
  let commission = 0;
  if (commissionType === 'PERCENTAGE' && commissionValue) {
    commission = Math.floor((afterFee * commissionValue) / 100);
  } else if (commissionType && commissionValue) {
    commission = commissionValue;
  }
  commission = Math.min(afterFee, Math.max(0, Math.floor(commission) || 0));
  return {
    total,
    platformFee,
    commission,
    producerNet: afterFee - commission,
  };
}

/** Parte da taxa revertida num reembolso (proporcional ao devolvido). */
export function platformFeeReversal(
  totalCents: number,
  platformFeeCents: number,
  refundCents: number,
): number {
  if (totalCents <= 0 || platformFeeCents <= 0 || refundCents <= 0) return 0;
  if (refundCents >= totalCents) return platformFeeCents;
  return Math.min(
    platformFeeCents,
    Math.round((platformFeeCents * refundCents) / totalCents),
  );
}

/**
 * Split de UM item de pedido multi-item: percentual da taxa incide por
 * item (plano da organização do item), mas a parte fixa é cobrada uma
 * única vez por pedido — `includeFixed` só no item de maior total.
 * Sem isso, carrinho com N itens pagaria N vezes o fixo.
 */
export function calculateItemSplit(
  totalCents: number,
  method: PaymentMethodKind,
  commissionType?: string | null,
  commissionValue?: number | null,
  config: PlatformFeeConfig = platformFeeConfig(),
  includeFixed = true,
): SaleSplit {
  const effective: PlatformFeeConfig = includeFixed
    ? config
    : { ...config, pixFixedCents: 0, cardFixedCents: 0, boletoFixedCents: 0 };
  return calculateSaleSplit(totalCents, method, commissionType, commissionValue, effective);
}
