/**
 * Interface do gateway de cobrança recorrente (Fase 2).
 *
 * Regras inegociáveis:
 * - Fatura só vira PAID por confirmação no backend (webhook assinado
 *   do gateway ou reconciliação manual do admin). O frontend nunca
 *   confirma pagamento e resposta positiva de criação de assinatura
 *   NÃO é confirmação financeira.
 * - Cartão nunca passa pelo nosso servidor: só token gerado no
 *   gateway (card_token) com a chave pública, ou boleto/Pix avulso.
 * - Pix não é método recorrente no Pagar.me (docs v5: planos aceitam
 *   credit_card, boleto ou debit_card). Pix aqui é cobrança avulsa
 *   da fatura do ciclo, via /orders, confirmada por webhook.
 */
export type RecurringPaymentMethod = 'credit_card' | 'boleto' | 'pix';

export type RecurringCustomerInput = {
  organizationId: string;
  name: string;
  email: string;
  document?: string;
};

export type RecurringPlanInput = {
  planId: string;
  planSlug: string;
  name: string;
  amountCents: number;
  currency: string;
  interval: 'MONTHLY' | 'YEARLY';
  trialDays?: number;
};

export type RecurringSubscriptionInput = {
  organizationId: string;
  subscriptionId: string;
  providerPlanId: string;
  providerCustomerId: string;
  paymentMethod: RecurringPaymentMethod;
  /** Token de cartão gerado no gateway; nunca o número do cartão. */
  cardToken?: string;
  metadata?: Record<string, string>;
};

export type RecurringChargeInput = {
  invoiceId: string;
  organizationId: string;
  amountCents: number;
  currency: string;
  description: string;
  paymentMethod: RecurringPaymentMethod;
  cardToken?: string;
  customer: { name: string; email: string; document?: string };
  metadata?: Record<string, string>;
};

export type RecurringGatewayStatus = {
  configured: boolean;
  provider: string;
  mode: 'disabled' | 'sandbox' | 'live' | 'stub';
  /** Métodos recorrentes de verdade (Pix é avulso, não recorrente). */
  recurringMethods: RecurringPaymentMethod[];
  invoiceMethods: RecurringPaymentMethod[];
  webhookPath: string;
  detail: string;
};

export interface RecurringBillingProvider {
  readonly name: string;
  status(): RecurringGatewayStatus;
  createCustomer(input: RecurringCustomerInput): Promise<{ id: string }>;
  /** Cria (ou reaproveita via mapeamento) o plano no gateway. */
  ensurePlan(input: RecurringPlanInput): Promise<{ id: string }>;
  createSubscription(
    input: RecurringSubscriptionInput,
  ): Promise<{ id: string; status: string; currentInvoiceId?: string }>;
  cancelSubscription(providerSubscriptionId: string): Promise<void>;
  /**
   * Troca o plano da assinatura no gateway. A forma exata desta
   * chamada precisa de confirmação em sandbox (ver provider); se o
   * gateway recusar, o chamador mantém o estado local e audita.
   */
  changeSubscriptionPlan(
    providerSubscriptionId: string,
    providerPlanId: string,
  ): Promise<{ status: string }>;
  /** Cobrança avulsa de uma fatura (proration, Pix, boleto). */
  chargeInvoice(
    input: RecurringChargeInput,
  ): Promise<{ id: string; status: string; checkoutUrl?: string }>;
  /** Valida a assinatura do webhook do provedor (backend). */
  verifyWebhook(rawBody: Buffer, signature?: string): boolean;
}
