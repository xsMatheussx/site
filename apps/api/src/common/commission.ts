/**
 * Prazo de garantia da comissão de afiliado: a comissão nasce PENDING
 * e só vira AVAILABLE (sacável) depois deste prazo, que é a janela em
 * que reembolso/chargeback ainda cancela a comissão sem prejuízo.
 * Configurável por COMMISSION_GUARANTEE_DAYS (padrão: 7 dias).
 */
export function commissionGuaranteeDays(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.COMMISSION_GUARANTEE_DAYS ?? 7);
  if (!Number.isFinite(raw) || raw < 0) return 7;
  return Math.floor(raw);
}

export function commissionAvailableAt(from: Date = new Date(), env: NodeJS.ProcessEnv = process.env): Date {
  return new Date(from.getTime() + commissionGuaranteeDays(env) * 86400000);
}
