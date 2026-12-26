import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  RecurringBillingProvider,
  RecurringChargeInput,
  RecurringCustomerInput,
  RecurringGatewayStatus,
  RecurringPlanInput,
  RecurringSubscriptionInput,
} from './recurring-billing.provider';

/**
 * Adapter de cobrança recorrente sobre a API Core v5 do Pagar.me,
 * seguindo os padrões do PagarmeProvider de pagamentos avulsos
 * (Basic auth com a secret key, HMAC-SHA1 no webhook).
 *
 * Verificado na documentação pública v5 (2026-12-26):
 * - POST /plans: name, payment_methods (credit_card|boleto|debit_card;
 *   Pix NÃO é recorrente), interval (month|year), interval_count,
 *   trial_period_days, billing_type, items/pricing_scheme em centavos.
 * - Eventos de webhook: subscription.created/canceled/expired,
 *   charge.paid, charge.payment_failed, charge.refunded.
 *
 * TODO-verificar com credenciais de sandbox reais (não inventado):
 * - Corpo exato de POST /subscriptions na v5 (plan_id, customer_id,
 *   payment_method, card.card_token vs card_id) e campos da resposta
 *   (current_invoice / invoice id da primeira cobrança).
 * - Troca de plano: endpoint/verbo exatos (aqui PATCH
 *   /subscriptions/:id com plan_id como melhor hipótese; se recusar,
 *   o BillingService audita e mantém o estado local — nunca finge).
 * - Cancelamento: DELETE /subscriptions/:id (hipótese REST v5).
 * - Boleto recorrente: campos de vencimento/instruções e onde vem a
 *   URL do boleto na invoice/charge.
 * - Header/algoritmo de assinatura do webhook de assinaturas
 *   (reaproveita o HMAC-SHA1 já usado nos pagamentos avulsos).
 *
 * PAGARME_API_BASE_URL permite apontar para um stub local em teste;
 * fora de teste, só o host oficial é aceito (ver baseUrl()).
 */
@Injectable()
export class PagarmeRecurringProvider implements RecurringBillingProvider {
  readonly name = 'pagarme';

  constructor(private readonly config: ConfigService) {}

  private secretKey(): string | undefined {
    return this.config.get<string>('PAGARME_SECRET_KEY') || undefined;
  }

  private baseUrl(): string {
    const override = this.config.get<string>('PAGARME_API_BASE_URL');
    if (!override) return 'https://api.pagar.me/core/v5';
    const url = new URL(override);
    const isOfficial = url.hostname === 'api.pagar.me';
    const isLocalStub =
      this.config.get<string>('NODE_ENV') !== 'production' &&
      ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!isOfficial && !isLocalStub) {
      throw new ServiceUnavailableException(
        'PAGARME_API_BASE_URL só aceita api.pagar.me (ou stub local fora de produção).',
      );
    }
    return override.replace(/\/$/, '');
  }

  status(): RecurringGatewayStatus {
    const provider = this.config.get<string>('PAYMENT_PROVIDER', 'mock');
    const key = this.secretKey();
    const base = this.config.get<string>('PAGARME_API_BASE_URL') ?? '';
    const stub = /localhost|127\.0\.0\.1/.test(base);
    const configured = provider === 'pagarme' && Boolean(key);
    return {
      configured,
      provider,
      mode: !configured
        ? 'disabled'
        : stub
          ? 'stub'
          : key!.startsWith('sk_test')
            ? 'sandbox'
            : 'live',
      recurringMethods: ['credit_card', 'boleto'],
      invoiceMethods: ['credit_card', 'boleto', 'pix'],
      webhookPath: '/api/v1/billing/webhook/pagarme',
      detail: configured
        ? 'Cobrança recorrente ativa via Pagar.me (cartão/boleto); Pix é cobrança avulsa da fatura.'
        : 'Gateway recorrente não configurado: faturas ficam PENDING para confirmação manual do admin.',
    };
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const key = this.secretKey();
    if (!key) {
      throw new ServiceUnavailableException('PAGARME_SECRET_KEY não configurada');
    }
    const response = await fetch(`${this.baseUrl()}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new BadRequestException({
        provider: 'pagarme',
        status: response.status,
        details: data,
      });
    }
    return data;
  }

  async createCustomer(input: RecurringCustomerInput): Promise<{ id: string }> {
    const document = input.document?.replace(/\D/g, '') || undefined;
    const data = await this.request('POST', '/customers', {
      name: input.name,
      email: input.email,
      document,
      type: document?.length === 14 ? 'company' : 'individual',
      code: input.organizationId,
      metadata: { organizationId: input.organizationId },
    });
    if (!data?.id) throw new BadRequestException('Pagar.me não retornou customer_id');
    return { id: String(data.id) };
  }

  async ensurePlan(input: RecurringPlanInput): Promise<{ id: string }> {
    // Mapeamento explícito por env tem prioridade sobre criar plano:
    // PAGARME_PLAN_MAP='{"basico:MONTHLY":"plan_x",...}'
    const mapRaw = this.config.get<string>('PAGARME_PLAN_MAP');
    if (mapRaw) {
      try {
        const map = JSON.parse(mapRaw) as Record<string, string>;
        const mapped =
          map[`${input.planSlug}:${input.interval}`] ?? map[input.planSlug];
        if (mapped) return { id: mapped };
      } catch {
        throw new ServiceUnavailableException('PAGARME_PLAN_MAP não é JSON válido.');
      }
    }
    const data = await this.request('POST', '/plans', {
      name: `${input.name} (${input.interval === 'YEARLY' ? 'anual' : 'mensal'})`.slice(0, 64),
      description: `TZ Store plano ${input.planSlug}`,
      payment_methods: ['credit_card', 'boleto'],
      installments: [1],
      currency: input.currency || 'BRL',
      interval: input.interval === 'YEARLY' ? 'year' : 'month',
      interval_count: 1,
      trial_period_days: input.trialDays ?? 0,
      billing_type: 'prepaid',
      items: [
        {
          name: input.name,
          quantity: 1,
          pricing_scheme: { scheme_type: 'unit', price: input.amountCents },
        },
      ],
      metadata: { planId: input.planId, planSlug: input.planSlug, interval: input.interval },
    });
    if (!data?.id) throw new BadRequestException('Pagar.me não retornou plan_id');
    return { id: String(data.id) };
  }

  async createSubscription(
    input: RecurringSubscriptionInput,
  ): Promise<{ id: string; status: string; currentInvoiceId?: string }> {
    if (input.paymentMethod === 'pix') {
      throw new BadRequestException(
        'Pix não é método recorrente no Pagar.me; use cartão/boleto ou cobrança avulsa da fatura.',
      );
    }
    if (input.paymentMethod === 'credit_card' && !input.cardToken) {
      throw new BadRequestException('cardToken é obrigatório para assinatura com cartão.');
    }
    const data = await this.request('POST', '/subscriptions', {
      plan_id: input.providerPlanId,
      customer_id: input.providerCustomerId,
      payment_method: input.paymentMethod,
      ...(input.paymentMethod === 'credit_card'
        ? { card: { card_token: input.cardToken } }
        : {}),
      code: input.subscriptionId,
      metadata: {
        organizationId: input.organizationId,
        subscriptionId: input.subscriptionId,
        ...(input.metadata ?? {}),
      },
    });
    if (!data?.id) throw new BadRequestException('Pagar.me não retornou subscription_id');
    const currentInvoiceId =
      data.current_invoice?.id ?? data.invoice?.id ?? data.invoices?.[0]?.id;
    return {
      id: String(data.id),
      status: String(data.status ?? 'pending'),
      currentInvoiceId: currentInvoiceId ? String(currentInvoiceId) : undefined,
    };
  }

  async cancelSubscription(providerSubscriptionId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
    );
  }

  async changeSubscriptionPlan(
    providerSubscriptionId: string,
    providerPlanId: string,
  ): Promise<{ status: string }> {
    const data = await this.request(
      'PATCH',
      `/subscriptions/${encodeURIComponent(providerSubscriptionId)}`,
      { plan_id: providerPlanId },
    );
    return { status: String(data?.status ?? 'pending') };
  }

  async chargeInvoice(
    input: RecurringChargeInput,
  ): Promise<{ id: string; status: string; checkoutUrl?: string }> {
    if (input.paymentMethod === 'credit_card' && !input.cardToken) {
      throw new BadRequestException('cardToken é obrigatório para cobrança com cartão.');
    }
    const payment: any =
      input.paymentMethod === 'pix'
        ? { payment_method: 'pix', pix: { expires_in: 3600 } }
        : input.paymentMethod === 'boleto'
          ? { payment_method: 'boleto', boleto: { due_at: new Date(Date.now() + 3 * 86400000).toISOString() } }
          : {
              payment_method: 'credit_card',
              credit_card: { card_token: input.cardToken },
            };
    const document = input.customer.document?.replace(/\D/g, '') || undefined;
    const data = await this.request('POST', '/orders', {
      code: input.invoiceId,
      items: [{ amount: input.amountCents, description: input.description, quantity: 1 }],
      customer: {
        name: input.customer.name,
        email: input.customer.email,
        document,
        type: document?.length === 14 ? 'company' : 'individual',
      },
      payments: [payment],
      closed: true,
      metadata: {
        invoiceId: input.invoiceId,
        organizationId: input.organizationId,
        kind: 'subscription_invoice',
        ...(input.metadata ?? {}),
      },
    });
    const charge = data?.charges?.[0];
    if (!charge?.id) throw new BadRequestException('Pagar.me não retornou charge_id');
    const checkoutUrl =
      charge.last_transaction?.url ??
      charge.last_transaction?.qr_code_url ??
      data.checkouts?.[0]?.payment_url;
    return {
      id: String(charge.id),
      status: String(charge.status ?? 'pending'),
      checkoutUrl: checkoutUrl ? String(checkoutUrl) : undefined,
    };
  }

  verifyWebhook(rawBody: Buffer, signature?: string): boolean {
    const key =
      this.config.get<string>('PAGARME_WEBHOOK_SECRET') || this.secretKey();
    if (!key || !signature) return false;
    const clean = signature.startsWith('sha1=') ? signature.slice(5) : signature;
    const expected = createHmac('sha1', key).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(clean, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
