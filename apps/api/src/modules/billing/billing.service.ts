import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  BillingInterval,
  OrganizationRole,
  Plan,
  Subscription,
  SubscriptionInvoiceKind,
  SubscriptionStatus,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { PlatformFeeConfig, platformFeeConfig } from '../../common/platform-fee';
import { MailService } from '../mail/mail.service';
import { JobsService } from '../jobs/jobs.service';
import { WebhooksService } from '../integrations/webhooks.service';

export const BILLING_CYCLE_JOB = 'billing.run-cycle';
import { ChangePlanDto, CreatePlanDto, SubscribeDto, UpdatePlanDto } from './dto/billing.dto';
import { PagarmeRecurringProvider } from './pagarme-recurring.provider';
import { RecurringPaymentMethod } from './recurring-billing.provider';

/** Dias de carência (dunning) após fatura vencida antes da limitação. */
export const BILLING_GRACE_DAYS = 7;
const DAY_MS = 86400000;
const ROLE_RANK: Record<OrganizationRole, number> = { MEMBER: 1, ADMIN: 2, OWNER: 3 };

function addInterval(from: Date, interval: BillingInterval): Date {
  const d = new Date(from);
  if (interval === BillingInterval.YEARLY) d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + 1);
  return d;
}

function priceFor(plan: Plan, interval: BillingInterval): number {
  if (interval === BillingInterval.YEARLY) {
    if (plan.priceYearlyCents === null) {
      throw new BadRequestException(`O plano ${plan.name} não tem cobrança anual configurada.`);
    }
    return plan.priceYearlyCents;
  }
  return plan.priceMonthlyCents;
}

/** Preço mensal equivalente, para decidir upgrade vs downgrade. */
function monthlyEquivalent(plan: Plan, interval: BillingInterval): number {
  return interval === BillingInterval.YEARLY
    ? priceFor(plan, interval) / 12
    : plan.priceMonthlyCents;
}

function brl(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Planos e assinaturas SaaS (Fase 1). Regras:
 * - A assinatura pertence à organização (tenant); OWNER/ADMIN gerencia.
 * - Organização sem assinatura (ou expirada/cancelada) usa os limites
 *   do plano gratuito configurado pelo admin.
 * - Fatura nasce PENDING e só vira PAID por confirmação no backend
 *   (webhook do gateway na Fase 2, confirmação manual do admin da
 *   plataforma, ou provider mock fora de produção). O frontend nunca
 *   confirma pagamento.
 * - Upgrade vale na hora, com fatura de proration proporcional ao
 *   restante do ciclo. Downgrade vale no fim do ciclo (pendingPlan).
 * - Cancelamento de plano pago vale no fim do ciclo; trial e plano
 *   gratuito cancelam na hora.
 * - Fatura vencida: PAST_DUE com carência de BILLING_GRACE_DAYS
 *   mantendo o plano; depois, EXPIRED e limites do gratuito.
 */
@Injectable()
export class BillingService implements OnModuleInit {
  private readonly logger = new Logger(BillingService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly outgoingWebhooks?: WebhooksService,
    @Optional() private readonly gateway?: PagarmeRecurringProvider,
  ) {}

  /** Status do gateway recorrente (admin/front): sem segredo exposto. */
  gatewayStatus() {
    if (!this.gateway) {
      return {
        configured: false,
        provider: process.env.PAYMENT_PROVIDER ?? 'mock',
        mode: 'disabled' as const,
        recurringMethods: ['credit_card', 'boleto'] as RecurringPaymentMethod[],
        invoiceMethods: ['credit_card', 'boleto', 'pix'] as RecurringPaymentMethod[],
        webhookPath: '/api/v1/billing/webhook/pagarme',
        detail: 'Gateway recorrente indisponível: confirmação manual do admin.',
      };
    }
    return this.gateway.status();
  }

  private gatewayConfigured(): boolean {
    return Boolean(this.gateway?.status().configured);
  }

  private async gatewayCustomer(
    userId: string,
    organizationId: string,
    dto: SubscribeDto | ChangePlanDto,
  ) {
    const [user, organization] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }),
      this.prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } }),
    ]);
    return {
      name: dto.customerName?.trim() || organization?.name || user?.name || 'Cliente TZ Store',
      email: dto.customerEmail?.trim() || user?.email || '',
      document: dto.customerDocument,
    };
  }

  /**
   * Sincroniza a assinatura local com o gateway (Fase 2). Falha do
   * gateway NÃO finge pagamento nem derruba a assinatura local: ela
   * fica PAST_DUE com fatura PENDING, auditada, para retry/manual.
   */
  private async syncGatewaySubscription(args: {
    userId: string;
    organizationId: string;
    subscriptionId: string;
    plan: Plan;
    interval: BillingInterval;
    amountCents: number;
    trialDays: number;
    dto: SubscribeDto | ChangePlanDto;
    invoiceId?: string | null;
  }): Promise<{ synced: boolean; detail: string }> {
    if (!this.gatewayConfigured() || args.amountCents <= 0 || args.plan.isFree) {
      return { synced: false, detail: 'manual_confirmation' };
    }
    const method: RecurringPaymentMethod = args.dto.paymentMethod ?? 'credit_card';
    try {
      const customer = await this.gatewayCustomer(args.userId, args.organizationId, args.dto);
      const sub = await this.prisma.subscription.findUnique({ where: { id: args.subscriptionId } });
      let providerCustomerId = sub?.providerCustomerId ?? null;
      if (!providerCustomerId) {
        providerCustomerId = (await this.gateway!.createCustomer({
          organizationId: args.organizationId, ...customer,
        })).id;
      }
      const planField = args.interval === BillingInterval.YEARLY
        ? 'providerPlanYearlyId' : 'providerPlanMonthlyId';
      let providerPlanId = (args.plan as any)[planField] as string | null;
      if (!providerPlanId) {
        providerPlanId = (await this.gateway!.ensurePlan({
          planId: args.plan.id, planSlug: args.plan.slug, name: args.plan.name,
          amountCents: args.amountCents, currency: args.plan.currency,
          interval: args.interval, trialDays: args.trialDays,
        })).id;
        await this.prisma.plan.update({
          where: { id: args.plan.id }, data: { [planField]: providerPlanId } as any,
        });
      }
      if (method === 'pix') {
        // Pix não é recorrente: cobra a fatura do ciclo avulsa.
        await this.prisma.subscription.update({
          where: { id: args.subscriptionId },
          data: { provider: 'pagarme', providerCustomerId, paymentMethod: method, providerStatus: 'pix_invoice' },
        });
        if (args.invoiceId) {
          await this.chargeInvoiceViaGateway(args.invoiceId, method, args.dto, customer);
        }
        return { synced: true, detail: 'pix_invoice_charge' };
      }
      const created = await this.gateway!.createSubscription({
        organizationId: args.organizationId,
        subscriptionId: args.subscriptionId,
        providerPlanId,
        providerCustomerId,
        paymentMethod: method,
        cardToken: args.dto.cardToken,
      });
      await this.prisma.subscription.update({
        where: { id: args.subscriptionId },
        data: {
          provider: 'pagarme', providerCustomerId,
          providerSubscriptionId: created.id, providerStatus: created.status,
          paymentMethod: method,
        },
      });
      if (args.invoiceId && created.currentInvoiceId) {
        await this.prisma.subscriptionInvoice.update({
          where: { id: args.invoiceId },
          data: { provider: 'pagarme', providerInvoiceId: created.currentInvoiceId, providerStatus: created.status },
        });
      }
      await this.prisma.auditLog.create({
        data: {
          userId: args.userId, action: 'billing.gateway_subscription_synced',
          entity: 'Organization', entityId: args.organizationId,
          metadata: { subscriptionId: args.subscriptionId, providerSubscriptionId: created.id, method },
        },
      });
      return { synced: true, detail: created.status };
    } catch (error: any) {
      const detail = String(error?.message ?? error).slice(0, 300);
      await this.prisma.auditLog.create({
        data: {
          userId: args.userId, action: 'billing.gateway_sync_failed',
          entity: 'Organization', entityId: args.organizationId,
          metadata: { subscriptionId: args.subscriptionId, detail },
        },
      }).catch(() => undefined);
      return { synced: false, detail };
    }
  }

  /** Cobrança avulsa de fatura no gateway; confirmação só por webhook. */
  async chargeInvoiceViaGateway(
    invoiceId: string,
    method: RecurringPaymentMethod,
    dto: SubscribeDto | ChangePlanDto = {} as SubscribeDto,
    customerOverride?: { name: string; email: string; document?: string },
  ) {
    if (!this.gatewayConfigured()) return { charged: false, detail: 'manual_confirmation' };
    const invoice = await this.prisma.subscriptionInvoice.findUnique({
      where: { id: invoiceId }, include: { plan: true, organization: true },
    });
    if (!invoice || invoice.status !== 'PENDING') return { charged: false, detail: 'invoice_not_pending' };
    const owner = await this.prisma.membership.findFirst({
      where: { organizationId: invoice.organizationId, role: { in: [OrganizationRole.OWNER, OrganizationRole.ADMIN] } },
      include: { user: { select: { name: true, email: true } } },
    });
    const customer = customerOverride ?? {
      name: dto.customerName?.trim() || invoice.organization.name,
      email: dto.customerEmail?.trim() || owner?.user.email || '',
      document: dto.customerDocument,
    };
    const charge = await this.gateway!.chargeInvoice({
      invoiceId: invoice.id, organizationId: invoice.organizationId,
      amountCents: invoice.amountCents, currency: invoice.currency,
      description: invoice.description ?? `Plano ${invoice.plan.name} TZ Store`,
      paymentMethod: method, cardToken: dto.cardToken, customer,
    });
    await this.prisma.subscriptionInvoice.update({
      where: { id: invoice.id },
      data: {
        provider: 'pagarme', providerPaymentId: charge.id,
        providerStatus: charge.status, checkoutUrl: charge.checkoutUrl ?? null,
      },
    });
    return { charged: true, detail: charge.status, checkoutUrl: charge.checkoutUrl };
  }

  private async syncGatewayCancel(organizationId: string, providerSubscriptionId: string | null) {
    if (!this.gatewayConfigured() || !providerSubscriptionId) return;
    try {
      await this.gateway!.cancelSubscription(providerSubscriptionId);
      await this.prisma.subscription.update({
        where: { organizationId }, data: { providerStatus: 'canceled' },
      });
    } catch (error: any) {
      await this.prisma.auditLog.create({
        data: {
          userId: null, action: 'billing.gateway_cancel_failed',
          entity: 'Organization', entityId: organizationId,
          metadata: { providerSubscriptionId, detail: String(error?.message ?? error).slice(0, 300) },
        },
      }).catch(() => undefined);
    }
  }

  onModuleInit() {
    if (!this.jobs) {
      this.logger.error(
        'JobsService indisponível (JobsModule fora do AppModule?); ciclo periódico de billing desligado (endpoint admin continua funcionando).',
      );
      return;
    }
    this.jobs.registerHandler(BILLING_CYCLE_JOB, async () => {
      await this.runBillingCycle();
    });
    const interval = Number(process.env.BILLING_JOB_INTERVAL_MS ?? 3600000);
    if (!Number.isFinite(interval) || interval <= 0) return;
    this.jobs.scheduleRepeatable(BILLING_CYCLE_JOB, interval);
  }

  // ---------------------------------------------------------- planos

  async listPublicPlans() {
    const data = await this.prisma.plan.findMany({
      where: { active: true, isPublic: true },
      orderBy: [{ sortOrder: 'asc' }, { priceMonthlyCents: 'asc' }],
    });
    return { data };
  }

  async adminListPlans(query: ListQueryDto) {
    return paginate(
      this.prisma.plan as any,
      {
        where: query.q
          ? { name: { contains: query.q.trim(), mode: 'insensitive' } }
          : {},
        include: { _count: { select: { subscriptions: true, invoices: true } } },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      },
      query,
    );
  }

  async createPlan(actorId: string, dto: CreatePlanDto) {
    const existing = await this.prisma.plan.findUnique({ where: { slug: dto.slug } });
    if (existing) throw new ConflictException('Slug de plano já está em uso.');
    const plan = await this.prisma.$transaction(async (tx) => {
      const created = await tx.plan.create({
        data: {
          name: dto.name.trim(),
          slug: dto.slug,
          description: dto.description ?? null,
          priceMonthlyCents: dto.priceMonthlyCents,
          priceYearlyCents: dto.priceYearlyCents ?? null,
          currency: (dto.currency ?? 'BRL').toUpperCase(),
          maxProducts: dto.maxProducts ?? null,
          maxAffiliates: dto.maxAffiliates ?? null,
          maxSalesPerMonth: dto.maxSalesPerMonth ?? null,
          reportsAccess: dto.reportsAccess ?? true,
          advancedReports: dto.advancedReports ?? false,
          feePixPercent: dto.feePixPercent ?? null,
          feePixFixedCents: dto.feePixFixedCents ?? null,
          feeCardPercent: dto.feeCardPercent ?? null,
          feeCardFixedCents: dto.feeCardFixedCents ?? null,
          trialDays: dto.trialDays ?? 0,
          isFree: dto.isFree ?? dto.priceMonthlyCents === 0,
          active: dto.active ?? true,
          isPublic: dto.isPublic ?? true,
          sortOrder: dto.sortOrder ?? 0,
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'billing.plan_created',
          entity: 'Plan',
          entityId: created.id,
          metadata: { slug: created.slug, priceMonthlyCents: created.priceMonthlyCents },
        },
      });
      return created;
    });
    return plan;
  }

  async updatePlan(actorId: string, planId: string, dto: UpdatePlanDto) {
    const plan = await this.prisma.plan.findUnique({ where: { id: planId } });
    if (!plan) throw new NotFoundException('Plano não encontrado.');
    if (dto.slug && dto.slug !== plan.slug) {
      const clash = await this.prisma.plan.findUnique({ where: { slug: dto.slug } });
      if (clash) throw new ConflictException('Slug de plano já está em uso.');
    }
    const { name, currency, ...rest } = dto;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.plan.update({
        where: { id: planId },
        data: {
          ...rest,
          ...(name ? { name: name.trim() } : {}),
          ...(currency ? { currency: currency.toUpperCase() } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'billing.plan_updated',
          entity: 'Plan',
          entityId: planId,
          metadata: { slug: row.slug, fields: Object.keys(dto) },
        },
      });
      return row;
    });
    return updated;
  }

  async deletePlan(actorId: string, planId: string) {
    const plan = await this.prisma.plan.findUnique({
      where: { id: planId },
      include: { _count: { select: { subscriptions: true, invoices: true } } },
    });
    if (!plan) throw new NotFoundException('Plano não encontrado.');
    if (plan._count.subscriptions > 0 || plan._count.invoices > 0) {
      throw new BadRequestException(
        'Plano com assinaturas/faturas não pode ser excluído. Desative-o (active=false).',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.plan.delete({ where: { id: planId } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'billing.plan_deleted',
          entity: 'Plan',
          entityId: planId,
          metadata: { slug: plan.slug },
        },
      });
    });
    return { ok: true };
  }

  // ------------------------------------------------------- acesso/uso

  private async requireOrg(
    userId: string,
    organizationId: string,
    minRole: OrganizationRole = OrganizationRole.MEMBER,
    platformRoles: UserRole[] = [],
  ) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
    });
    if (!organization) throw new NotFoundException('Organização não encontrada.');
    const membership = await this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    if (!membership) {
      if (platformRoles.includes(UserRole.ADMIN) && minRole === OrganizationRole.MEMBER) {
        return { organization, membership: null };
      }
      // Fora do tenant não confirma existência.
      throw new NotFoundException('Organização não encontrada.');
    }
    if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
      throw new ForbiddenException('Apenas administradores da organização gerenciam a assinatura.');
    }
    return { organization, membership };
  }

  async freePlan(client: any = this.prisma): Promise<Plan | null> {
    return client.plan.findFirst({
      where: { isFree: true, active: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /**
   * Plano que vale agora para limites/taxa: o da assinatura vigente
   * (trial, ativa, ou past-due dentro da carência); senão o gratuito.
   */
  async effectivePlan(
    organizationId: string,
    now: Date = new Date(),
    client: any = this.prisma,
  ): Promise<{ plan: Plan | null; subscription: (Subscription & { plan: Plan }) | null; fallbackFree: boolean }> {
    const subscription = await client.subscription.findUnique({
      where: { organizationId },
      include: { plan: true, pendingPlan: true },
    });
    if (subscription) {
      const vigente =
        subscription.status === SubscriptionStatus.TRIALING ||
        subscription.status === SubscriptionStatus.ACTIVE ||
        (subscription.status === SubscriptionStatus.PAST_DUE &&
          (!subscription.graceEndsAt || subscription.graceEndsAt > now));
      if (vigente) return { plan: subscription.plan, subscription, fallbackFree: false };
    }
    return { plan: await this.freePlan(client), subscription, fallbackFree: true };
  }

  async usage(organizationId: string, now: Date = new Date()) {
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [products, salesThisMonth, affiliateRows] = await Promise.all([
      this.prisma.product.count({ where: { organizationId } }),
      this.prisma.sale.count({
        where: { organizationId, createdAt: { gte: monthStart } },
      }),
      this.prisma.affiliateApplication.findMany({
        where: {
          status: 'APPROVED',
          affiliateProgram: { product: { organizationId } },
        },
        select: { affiliateId: true },
        distinct: ['affiliateId'],
      }),
    ]);
    return { products, affiliates: affiliateRows.length, salesThisMonth };
  }

  async current(userId: string, organizationId: string, platformRoles: UserRole[]) {
    const { organization, membership } = await this.requireOrg(
      userId,
      organizationId,
      OrganizationRole.MEMBER,
      platformRoles,
    );
    const { plan, subscription, fallbackFree } = await this.effectivePlan(organizationId);
    const usage = await this.usage(organizationId);
    return {
      organization: { id: organization.id, name: organization.name, slug: organization.slug },
      myRole: membership?.role ?? null,
      subscription,
      effectivePlan: plan,
      fallbackFree,
      gateway: this.gatewayStatus(),
      usage,
      limits: plan
        ? {
            maxProducts: plan.maxProducts,
            maxAffiliates: plan.maxAffiliates,
            maxSalesPerMonth: plan.maxSalesPerMonth,
            reportsAccess: plan.reportsAccess,
            advancedReports: plan.advancedReports,
          }
        : null,
    };
  }

  // ------------------------------------------------------ enforcement

  private limitError(plan: Plan, what: string, limit: number) {
    return new ForbiddenException(
      `Limite do plano ${plan.name} atingido: ${what} (máximo ${limit}). ` +
        'Faça upgrade do plano da organização para continuar.',
    );
  }

  async assertCanCreateProduct(organizationId: string) {
    const { plan } = await this.effectivePlan(organizationId);
    if (!plan || plan.maxProducts === null) return;
    const count = await this.prisma.product.count({ where: { organizationId } });
    if (count >= plan.maxProducts) throw this.limitError(plan, 'produtos', plan.maxProducts);
  }

  async assertCanAddAffiliate(organizationId: string) {
    const { plan } = await this.effectivePlan(organizationId);
    if (!plan || plan.maxAffiliates === null) return;
    const { affiliates } = await this.usage(organizationId);
    if (affiliates >= plan.maxAffiliates) {
      throw this.limitError(plan, 'afiliados aprovados', plan.maxAffiliates);
    }
  }

  async assertSalesLimit(organizationId: string, additionalItems = 1) {
    const { plan } = await this.effectivePlan(organizationId);
    if (!plan || plan.maxSalesPerMonth === null) return;
    const { salesThisMonth } = await this.usage(organizationId);
    // Sale é por item: carrinho com N itens da org conta N vendas.
    if (salesThisMonth + Math.max(1, additionalItems) > plan.maxSalesPerMonth) {
      throw new ForbiddenException(
        'Este produto atingiu o limite de vendas do plano da loja neste mês e está temporariamente indisponível.',
      );
    }
  }

  /** Relatórios do produtor: vale se alguma organização dele libera. */
  async assertReportsAccess(userId: string, platformRoles: UserRole[]) {
    if (platformRoles.includes(UserRole.ADMIN)) return;
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      select: { organizationId: true },
    });
    if (memberships.length === 0) return; // legado sem tenant: não bloqueia
    for (const m of memberships) {
      const { plan } = await this.effectivePlan(m.organizationId);
      if (!plan || plan.reportsAccess) return;
    }
    throw new ForbiddenException(
      'Relatórios não estão incluídos no plano atual da sua organização. Faça upgrade para exportar.',
    );
  }

  /** Taxa da plataforma com override do plano vigente da organização. */
  async feeConfigForOrganization(organizationId: string, client?: any): Promise<PlatformFeeConfig> {
    const base = platformFeeConfig();
    const { plan } = await this.effectivePlan(organizationId, new Date(), client ?? this.prisma);
    if (!plan) return base;
    return {
      ...base,
      pixPercent: plan.feePixPercent ?? base.pixPercent,
      pixFixedCents: plan.feePixFixedCents ?? base.pixFixedCents,
      cardPercent: plan.feeCardPercent ?? base.cardPercent,
      cardFixedCents: plan.feeCardFixedCents ?? base.cardFixedCents,
      boletoPercent: plan.feeCardPercent ?? base.boletoPercent,
      boletoFixedCents: plan.feeCardFixedCents ?? base.boletoFixedCents,
    };
  }

  // ------------------------------------------------------- assinatura

  private async audit(
    tx: any,
    userId: string | null,
    action: string,
    organizationId: string,
    metadata: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: { userId, action, entity: 'Organization', entityId: organizationId, metadata },
    });
  }

  private async billingRecipients(organizationId: string): Promise<string[]> {
    const rows = await this.prisma.membership.findMany({
      where: { organizationId, role: { in: [OrganizationRole.OWNER, OrganizationRole.ADMIN] } },
      include: { user: { select: { email: true } } },
    });
    return [...new Set(rows.map((r) => r.user.email))];
  }

  private async emailBilling(
    organizationId: string,
    subject: string,
    text: string,
    dedupeKey: string,
  ) {
    const recipients = await this.billingRecipients(organizationId);
    for (const to of recipients) {
      await this.mail.send(to, subject, text, { dedupeKey: `${dedupeKey}:${to}` });
    }
  }

  private async createInvoice(
    tx: any,
    args: {
      subscriptionId: string;
      organizationId: string;
      plan: Plan;
      kind: SubscriptionInvoiceKind;
      amountCents: number;
      periodStart: Date;
      periodEnd: Date;
      description: string;
      dedupeKey: string;
    },
  ) {
    return tx.subscriptionInvoice.upsert({
      where: { dedupeKey: args.dedupeKey },
      update: {},
      create: {
        subscriptionId: args.subscriptionId,
        organizationId: args.organizationId,
        planId: args.plan.id,
        kind: args.kind,
        status: 'PENDING',
        amountCents: args.amountCents,
        currency: args.plan.currency,
        description: args.description,
        periodStart: args.periodStart,
        periodEnd: args.periodEnd,
        dueAt: new Date(),
        dedupeKey: args.dedupeKey,
      },
    });
  }

  async subscribe(userId: string, organizationId: string, dto: SubscribeDto) {
    await this.requireOrg(userId, organizationId, OrganizationRole.ADMIN);
    const plan = await this.prisma.plan.findUnique({ where: { id: dto.planId } });
    if (!plan || !plan.active) throw new NotFoundException('Plano não encontrado ou inativo.');
    const interval = dto.billingInterval ?? BillingInterval.MONTHLY;
    const amount = priceFor(plan, interval);
    const now = new Date();

    const existing = await this.prisma.subscription.findUnique({
      where: { organizationId },
      include: { plan: true },
    });
    if (
      existing &&
      (
        [
          SubscriptionStatus.TRIALING,
          SubscriptionStatus.ACTIVE,
          SubscriptionStatus.PAST_DUE,
        ] as SubscriptionStatus[]
      ).includes(existing.status)
    ) {
      throw new ConflictException(
        'Esta organização já tem uma assinatura vigente. Use a troca de plano.',
      );
    }

    const wantsTrial =
      !plan.isFree && amount > 0 && plan.trialDays > 0 && !existing?.trialUsedAt;
    const periodEnd = wantsTrial
      ? new Date(now.getTime() + plan.trialDays * DAY_MS)
      : addInterval(now, interval);

    const { subscription, invoice } = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subscription.upsert({
        where: { organizationId },
        update: {
          planId: plan.id,
          pendingPlanId: null,
          billingInterval: interval,
          status: plan.isFree || amount === 0
            ? SubscriptionStatus.ACTIVE
            : wantsTrial
              ? SubscriptionStatus.TRIALING
              : SubscriptionStatus.PAST_DUE,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          trialEndsAt: wantsTrial ? periodEnd : null,
          trialUsedAt: wantsTrial ? now : (existing?.trialUsedAt ?? null),
          cancelAtPeriodEnd: false,
          canceledAt: null,
          graceEndsAt:
            !plan.isFree && amount > 0 && !wantsTrial
              ? new Date(now.getTime() + BILLING_GRACE_DAYS * DAY_MS)
              : null,
        },
        create: {
          organizationId,
          planId: plan.id,
          billingInterval: interval,
          status: plan.isFree || amount === 0
            ? SubscriptionStatus.ACTIVE
            : wantsTrial
              ? SubscriptionStatus.TRIALING
              : SubscriptionStatus.PAST_DUE,
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          trialEndsAt: wantsTrial ? periodEnd : null,
          trialUsedAt: wantsTrial ? now : null,
          graceEndsAt:
            !plan.isFree && amount > 0 && !wantsTrial
              ? new Date(now.getTime() + BILLING_GRACE_DAYS * DAY_MS)
              : null,
        },
        include: { plan: true, pendingPlan: true },
      });
      let inv = null;
      if (!plan.isFree && amount > 0 && !wantsTrial) {
        inv = await this.createInvoice(tx, {
          subscriptionId: sub.id,
          organizationId,
          plan,
          kind: SubscriptionInvoiceKind.INITIAL,
          amountCents: amount,
          periodStart: now,
          periodEnd,
          description: `Assinatura do plano ${plan.name}`,
          dedupeKey: `sub-initial:${sub.id}:${now.toISOString()}`,
        });
      }
      await this.audit(tx, userId, 'billing.subscription_created', organizationId, {
        planId: plan.id,
        planSlug: plan.slug,
        interval,
        status: sub.status,
        invoiceId: inv?.id ?? null,
      });
      return { subscription: sub, invoice: inv };
    });

    if (invoice) {
      await this.emailBilling(
        organizationId,
        `Fatura do plano ${plan.name} na TZ Store`,
        `Sua assinatura do plano ${plan.name} foi criada e a fatura de ${brl(amount)} está aguardando pagamento.\n\n` +
          'O plano fica ativo durante o período de carência; sem pagamento, a organização volta aos limites do plano gratuito.',
        `billing-invoice:${invoice.id}`,
      );
    }
    const gateway = await this.syncGatewaySubscription({
      userId, organizationId, subscriptionId: subscription.id, plan, interval,
      amountCents: amount, trialDays: wantsTrial ? plan.trialDays : 0, dto,
      invoiceId: invoice?.id ?? null,
    });
    await this.outgoingWebhooks?.emit(organizationId, 'subscription.changed', { subscriptionId: subscription.id, planId: plan.id, status: subscription.status });
    const fresh = await this.prisma.subscription.findUnique({
      where: { id: subscription.id }, include: { plan: true, pendingPlan: true },
    });
    return { subscription: fresh ?? subscription, invoice, gateway };
  }

  async changePlan(userId: string, organizationId: string, dto: ChangePlanDto) {
    await this.requireOrg(userId, organizationId, OrganizationRole.ADMIN);
    const sub = await this.prisma.subscription.findUnique({
      where: { organizationId },
      include: { plan: true, pendingPlan: true },
    });
    if (
      !sub ||
      sub.status === SubscriptionStatus.CANCELED ||
      sub.status === SubscriptionStatus.EXPIRED
    ) {
      return this.subscribe(userId, organizationId, dto);
    }
    const target = await this.prisma.plan.findUnique({ where: { id: dto.planId } });
    if (!target || !target.active) throw new NotFoundException('Plano não encontrado ou inativo.');
    const interval = dto.billingInterval ?? sub.billingInterval;
    const targetAmount = priceFor(target, interval);
    const now = new Date();

    if (target.id === sub.planId && interval === sub.billingInterval) {
      if (!sub.pendingPlanId) throw new BadRequestException('Este já é o plano atual.');
      const cleared = await this.prisma.$transaction(async (tx) => {
        const row = await tx.subscription.update({
          where: { id: sub.id },
          data: { pendingPlanId: null, cancelAtPeriodEnd: false },
          include: { plan: true, pendingPlan: true },
        });
        await this.audit(tx, userId, 'billing.pending_change_canceled', organizationId, {
          planId: target.id,
        });
        return row;
      });
      return { subscription: cleared, invoice: null, effective: 'immediate' as const };
    }

    const currentEquivalent = monthlyEquivalent(sub.plan, sub.billingInterval);
    const targetEquivalent = monthlyEquivalent(target, interval);
    const isUpgrade = targetEquivalent > currentEquivalent;

    if (!isUpgrade) {
      // Downgrade (ou troca equivalente): vale no fim do ciclo atual.
      const updated = await this.prisma.$transaction(async (tx) => {
        const row = await tx.subscription.update({
          where: { id: sub.id },
          data: { pendingPlanId: target.id, cancelAtPeriodEnd: false },
          include: { plan: true, pendingPlan: true },
        });
        await this.audit(tx, userId, 'billing.downgrade_scheduled', organizationId, {
          fromPlanId: sub.planId,
          toPlanId: target.id,
          effectiveAt: sub.currentPeriodEnd.toISOString(),
        });
        return row;
      });
      return { subscription: updated, invoice: null, effective: 'period_end' as const };
    }

    // Upgrade: imediato, com proration do restante do ciclo.
    const periodMs = Math.max(1, sub.currentPeriodEnd.getTime() - sub.currentPeriodStart.getTime());
    const remainingFraction = Math.min(
      1,
      Math.max(0, (sub.currentPeriodEnd.getTime() - now.getTime()) / periodMs),
    );
    const intervalChanged = interval !== sub.billingInterval;
    const currentAmount = priceFor(sub.plan, sub.billingInterval);
    const prorationCents =
      sub.status === SubscriptionStatus.TRIALING
        ? 0
        : intervalChanged
          ? Math.max(0, targetAmount - Math.round(currentAmount * remainingFraction))
          : Math.max(0, Math.round((targetAmount - currentAmount) * remainingFraction));
    const newPeriodEnd = intervalChanged ? addInterval(now, interval) : sub.currentPeriodEnd;

    const { subscription, invoice } = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscription.update({
        where: { id: sub.id },
        data: {
          planId: target.id,
          pendingPlanId: null,
          billingInterval: interval,
          cancelAtPeriodEnd: false,
          ...(intervalChanged
            ? { currentPeriodStart: now, currentPeriodEnd: newPeriodEnd }
            : {}),
        },
        include: { plan: true, pendingPlan: true },
      });
      let inv = null;
      if (prorationCents > 0) {
        inv = await this.createInvoice(tx, {
          subscriptionId: sub.id,
          organizationId,
          plan: target,
          kind: SubscriptionInvoiceKind.PRORATION,
          amountCents: prorationCents,
          periodStart: now,
          periodEnd: newPeriodEnd,
          description: `Upgrade para o plano ${target.name} (proporcional ao restante do ciclo)`,
          dedupeKey: `sub-proration:${sub.id}:${target.id}:${now.toISOString()}`,
        });
      }
      await this.audit(tx, userId, 'billing.upgrade_applied', organizationId, {
        fromPlanId: sub.planId,
        toPlanId: target.id,
        prorationCents,
        invoiceId: inv?.id ?? null,
      });
      return { subscription: row, invoice: inv };
    });

    if (invoice) {
      await this.emailBilling(
        organizationId,
        `Upgrade para o plano ${target.name} na TZ Store`,
        `O upgrade para o plano ${target.name} já está ativo. A fatura proporcional de ${brl(prorationCents)} está aguardando pagamento.`,
        `billing-invoice:${invoice.id}`,
      );
    }
    let gateway: { synced: boolean; detail: string } = { synced: false, detail: 'manual_confirmation' };
    if (this.gatewayConfigured()) {
      const subRow = await this.prisma.subscription.findUnique({ where: { id: sub.id } });
      try {
        if (subRow?.providerSubscriptionId) {
          const planField = interval === BillingInterval.YEARLY ? 'providerPlanYearlyId' : 'providerPlanMonthlyId';
          let providerPlanId = (target as any)[planField] as string | null;
          if (!providerPlanId) {
            providerPlanId = (await this.gateway!.ensurePlan({
              planId: target.id, planSlug: target.slug, name: target.name,
              amountCents: targetAmount, currency: target.currency, interval, trialDays: 0,
            })).id;
            await this.prisma.plan.update({ where: { id: target.id }, data: { [planField]: providerPlanId } as any });
          }
          const changed = await this.gateway!.changeSubscriptionPlan(subRow.providerSubscriptionId, providerPlanId);
          gateway = { synced: true, detail: changed.status };
        } else {
          gateway = await this.syncGatewaySubscription({
            userId, organizationId, subscriptionId: sub.id, plan: target, interval,
            amountCents: targetAmount, trialDays: 0, dto, invoiceId: invoice?.id ?? null,
          });
        }
        if (invoice && (dto.paymentMethod === 'pix' || !subRow?.providerSubscriptionId)) {
          await this.chargeInvoiceViaGateway(invoice.id, dto.paymentMethod ?? 'pix', dto).catch(() => undefined);
        }
      } catch (error: any) {
        gateway = { synced: false, detail: String(error?.message ?? error).slice(0, 300) };
        await this.prisma.auditLog.create({
          data: { userId, action: 'billing.gateway_change_failed', entity: 'Organization', entityId: organizationId, metadata: { detail: gateway.detail } },
        }).catch(() => undefined);
      }
    }
    await this.outgoingWebhooks?.emit(organizationId, 'subscription.changed', { subscriptionId: subscription.id, planId: target.id, status: subscription.status });
    return { subscription, invoice, effective: 'immediate' as const, gateway };
  }

  async cancel(userId: string, organizationId: string) {
    await this.requireOrg(userId, organizationId, OrganizationRole.ADMIN);
    const sub = await this.prisma.subscription.findUnique({
      where: { organizationId },
      include: { plan: true },
    });
    if (!sub || sub.status === SubscriptionStatus.CANCELED || sub.status === SubscriptionStatus.EXPIRED) {
      throw new BadRequestException('Não há assinatura vigente para cancelar.');
    }
    const now = new Date();
    const immediate =
      sub.plan.isFree ||
      sub.status === SubscriptionStatus.TRIALING ||
      sub.status === SubscriptionStatus.PAST_DUE;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscription.update({
        where: { id: sub.id },
        data: immediate
          ? {
              status: SubscriptionStatus.CANCELED,
              canceledAt: now,
              cancelAtPeriodEnd: false,
              pendingPlanId: null,
              graceEndsAt: null,
            }
          : { cancelAtPeriodEnd: true, pendingPlanId: null },
        include: { plan: true, pendingPlan: true },
      });
      await this.audit(tx, userId, 'billing.subscription_canceled', organizationId, {
        planId: sub.planId,
        immediate,
        effectiveAt: immediate ? now.toISOString() : sub.currentPeriodEnd.toISOString(),
      });
      return row;
    });
    if (immediate) await this.syncGatewayCancel(organizationId, sub.providerSubscriptionId);
    await this.outgoingWebhooks?.emit(organizationId, 'subscription.changed', { subscriptionId: sub.id, planId: sub.planId, status: updated.status });
    await this.emailBilling(
      organizationId,
      'Assinatura cancelada na TZ Store',
      immediate
        ? `A assinatura do plano ${sub.plan.name} foi cancelada e a organização voltou aos limites do plano gratuito.`
        : `A assinatura do plano ${sub.plan.name} foi cancelada e continua ativa até ${sub.currentPeriodEnd.toLocaleDateString('pt-BR')}. Depois disso, a organização volta aos limites do plano gratuito.`,
      `billing-canceled:${sub.id}:${now.toISOString()}`,
    );
    return { subscription: updated, effective: immediate ? 'immediate' : 'period_end' };
  }

  async reactivate(userId: string, organizationId: string) {
    await this.requireOrg(userId, organizationId, OrganizationRole.ADMIN);
    const sub = await this.prisma.subscription.findUnique({ where: { organizationId } });
    if (!sub || sub.status !== SubscriptionStatus.ACTIVE || !sub.cancelAtPeriodEnd) {
      throw new BadRequestException('Não há cancelamento agendado para desfazer.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscription.update({
        where: { id: sub.id },
        data: { cancelAtPeriodEnd: false },
        include: { plan: true, pendingPlan: true },
      });
      await this.audit(tx, userId, 'billing.subscription_reactivated', organizationId, {
        planId: sub.planId,
      });
      return row;
    });
    return { subscription: updated };
  }

  async listInvoices(
    userId: string,
    organizationId: string,
    platformRoles: UserRole[],
    query: ListQueryDto,
  ) {
    await this.requireOrg(userId, organizationId, OrganizationRole.MEMBER, platformRoles);
    return paginate(
      this.prisma.subscriptionInvoice as any,
      {
        where: { organizationId },
        include: { plan: { select: { id: true, name: true, slug: true } } },
        orderBy: { createdAt: 'desc' },
      },
      query,
    );
  }

  /**
   * Confirmação de pagamento NO BACKEND. Chamadores legítimos:
   * webhook assinado do gateway (Fase 2), confirmação manual do
   * admin da plataforma e provider mock fora de produção. Nunca é
   * chamada a partir de resposta do frontend.
   */
  async confirmInvoicePayment(
    invoiceId: string,
    source: 'gateway_webhook' | 'admin_manual' | 'mock_provider',
    actorId: string | null,
    providerRefs?: { provider?: string; providerInvoiceId?: string; providerPaymentId?: string },
  ) {
    const invoice = await this.prisma.subscriptionInvoice.findUnique({
      where: { id: invoiceId },
      include: { subscription: { include: { plan: true } }, plan: true },
    });
    if (!invoice) throw new NotFoundException('Fatura não encontrada.');
    if (invoice.status === 'PAID') return { invoice, alreadyPaid: true };
    if (invoice.status === 'VOID') throw new BadRequestException('Fatura cancelada não pode ser paga.');

    const now = new Date();
    const sub = invoice.subscription;
    const updated = await this.prisma.$transaction(async (tx) => {
      const paid = await tx.subscriptionInvoice.update({
        where: { id: invoiceId },
        data: {
          status: 'PAID',
          paidAt: now,
          provider: providerRefs?.provider ?? invoice.provider,
          providerInvoiceId: providerRefs?.providerInvoiceId ?? invoice.providerInvoiceId,
          providerPaymentId: providerRefs?.providerPaymentId ?? invoice.providerPaymentId,
          metadata: { ...(invoice.metadata as object ?? {}), confirmedVia: source },
        },
      });
      // Fatura inicial/renovação paga ativa o ciclo; proration paga
      // não mexe no ciclo (upgrade já estava ativo).
      if (invoice.kind !== SubscriptionInvoiceKind.PRORATION) {
        const periodStart = invoice.periodStart ?? now;
        await tx.subscription.update({
          where: { id: sub.id },
          data: {
            status: SubscriptionStatus.ACTIVE,
            planId: invoice.planId,
            currentPeriodStart: periodStart,
            currentPeriodEnd: invoice.periodEnd ?? addInterval(periodStart, sub.billingInterval),
            trialEndsAt: null,
            graceEndsAt: null,
          },
        });
      }
      await this.audit(tx, actorId, 'billing.invoice_paid', invoice.organizationId, {
        invoiceId,
        amountCents: invoice.amountCents,
        source,
      });
      return paid;
    });
    await this.outgoingWebhooks?.emit(invoice.organizationId, 'subscription.changed', {
      subscriptionId: sub.id, planId: invoice.planId, status: 'ACTIVE', invoiceId, invoiceStatus: 'PAID',
    });
    return { invoice: updated, alreadyPaid: false };
  }

  /** Falha de cobrança reportada pelo gateway (Fase 2) ou admin. */
  async failInvoicePayment(invoiceId: string, reason: string, actorId: string | null) {
    const invoice = await this.prisma.subscriptionInvoice.findUnique({
      where: { id: invoiceId },
      include: { plan: true },
    });
    if (!invoice) throw new NotFoundException('Fatura não encontrada.');
    if (invoice.status === 'PAID') throw new BadRequestException('Fatura já paga.');
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.subscriptionInvoice.update({
        where: { id: invoiceId },
        data: {
          failedAt: now,
          attemptCount: { increment: 1 },
          metadata: { ...(invoice.metadata as object ?? {}), lastFailure: reason },
        },
      });
      await this.audit(tx, actorId, 'billing.invoice_payment_failed', invoice.organizationId, {
        invoiceId,
        reason,
        attemptCount: row.attemptCount,
      });
      return row;
    });
    await this.emailBilling(
      invoice.organizationId,
      `Pagamento do plano ${invoice.plan.name} não confirmado`,
      `Não conseguimos confirmar o pagamento da fatura de ${brl(invoice.amountCents)} do plano ${invoice.plan.name}.\n\n` +
        `Regularize em até ${BILLING_GRACE_DAYS} dias para manter os limites do plano; depois disso a organização volta aos limites do plano gratuito.`,
      `billing-failed:${invoice.id}:${updated.attemptCount}`,
    );
    await this.outgoingWebhooks?.emit(invoice.organizationId, 'subscription.changed', {
      subscriptionId: invoice.subscriptionId, planId: invoice.planId, invoiceId, invoiceStatus: 'FAILED',
    });
    return { invoice: updated };
  }

  /**
   * Webhook do gateway recorrente. Assinatura verificada no backend,
   * idempotente via WebhookEvent, e só então confirma/falha fatura.
   * Evento desconhecido é gravado e ignorado sem fingir efeito.
   */
  async handleGatewayWebhook(rawBody: Buffer, signature: string | undefined, payload: any) {
    if (!this.gateway || !this.gateway.verifyWebhook(rawBody, signature)) {
      throw new BadRequestException('Assinatura do webhook inválida.');
    }
    const type = String(payload?.type ?? payload?.event ?? 'unknown');
    const data = payload?.data ?? payload;
    const externalId = String(
      payload?.id ?? data?.id ?? `${type}:${data?.subscription?.id ?? data?.charge?.id ?? data?.invoice?.id ?? ''}:${data?.status ?? ''}`,
    );
    if (!externalId || externalId.endsWith('::')) {
      throw new BadRequestException('Webhook sem identificador.');
    }
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { provider_externalEventId: { provider: 'pagarme-billing', externalEventId: externalId } },
    });
    if (existing?.status === 'PROCESSED') return { ok: true, duplicate: true };
    const event = existing ?? (await this.prisma.webhookEvent.create({
      data: { provider: 'pagarme-billing', externalEventId: externalId, eventType: type, payload, status: 'RECEIVED' },
    }));

    const charge = data?.charge ?? (type.startsWith('charge.') ? data : undefined);
    const gwInvoice = data?.invoice ?? (type.startsWith('invoice.') ? data : undefined);
    const gwSub = data?.subscription ?? (type.startsWith('subscription.') ? data : undefined);
    const metadata = data?.metadata ?? charge?.metadata ?? gwInvoice?.metadata ?? gwSub?.metadata ?? {};
    const providerInvoiceId = gwInvoice?.id ? String(gwInvoice.id) : undefined;
    const providerPaymentId = charge?.id ? String(charge.id) : undefined;
    const providerSubscriptionId = gwSub?.id
      ? String(gwSub.id)
      : data?.subscription_id ? String(data.subscription_id) : undefined;

    const findInvoice = async () => {
      if (metadata.invoiceId) {
        const byMeta = await this.prisma.subscriptionInvoice.findUnique({ where: { id: String(metadata.invoiceId) } });
        if (byMeta) return byMeta;
      }
      if (providerInvoiceId) {
        const byInv = await this.prisma.subscriptionInvoice.findFirst({ where: { providerInvoiceId } });
        if (byInv) return byInv;
      }
      if (providerPaymentId) {
        const byPay = await this.prisma.subscriptionInvoice.findFirst({ where: { providerPaymentId } });
        if (byPay) return byPay;
      }
      if (providerSubscriptionId) {
        const subRow = await this.prisma.subscription.findFirst({ where: { providerSubscriptionId } });
        if (subRow) {
          return this.prisma.subscriptionInvoice.findFirst({
            where: { subscriptionId: subRow.id, status: 'PENDING' },
            orderBy: { createdAt: 'asc' },
          });
        }
      }
      return null;
    };

    let action = 'ignored';
    const status = String(charge?.status ?? gwInvoice?.status ?? gwSub?.status ?? '').toLowerCase();
    const paid = /paid|captured|succeeded/.test(status) || /charge\.paid|invoice\.paid/.test(type);
    const failed = /failed|refused/.test(status) || /payment_failed|invoice\.payment_failed/.test(type);
    const canceled = /subscription\.(canceled|cancelled|expired)/.test(type);

    if (paid) {
      const invoice = await findInvoice();
      if (invoice) {
        await this.confirmInvoicePayment(invoice.id, 'gateway_webhook', null, {
          provider: 'pagarme', providerInvoiceId, providerPaymentId,
        });
        action = 'invoice_paid';
      }
    } else if (failed) {
      const invoice = await findInvoice();
      if (invoice && invoice.status !== 'PAID') {
        await this.failInvoicePayment(invoice.id, `Gateway: ${type} ${status}`.trim(), null);
        // Dunning: PAST_DUE com carência (job expira depois).
        await this.prisma.subscription.updateMany({
          where: { id: invoice.subscriptionId, status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING] } },
          data: { status: SubscriptionStatus.PAST_DUE, graceEndsAt: new Date(Date.now() + BILLING_GRACE_DAYS * DAY_MS) },
        });
        action = 'invoice_failed';
      }
    } else if (canceled && providerSubscriptionId) {
      const subRow = await this.prisma.subscription.findFirst({ where: { providerSubscriptionId } });
      if (subRow && subRow.status !== SubscriptionStatus.CANCELED) {
        await this.prisma.subscription.update({
          where: { id: subRow.id },
          data: {
            status: SubscriptionStatus.CANCELED, canceledAt: new Date(),
            cancelAtPeriodEnd: false, pendingPlanId: null, graceEndsAt: null,
            providerStatus: status || 'canceled',
          },
        });
        await this.prisma.auditLog.create({
          data: { userId: null, action: 'billing.gateway_subscription_canceled', entity: 'Organization', entityId: subRow.organizationId, metadata: { providerSubscriptionId, type } },
        });
        await this.outgoingWebhooks?.emit(subRow.organizationId, 'subscription.changed', {
          subscriptionId: subRow.id, planId: subRow.planId, status: 'CANCELED',
        });
        action = 'subscription_canceled';
      }
    } else if (/subscription\.created/.test(type) && providerSubscriptionId && metadata.subscriptionId) {
      await this.prisma.subscription.updateMany({
        where: { id: String(metadata.subscriptionId) },
        data: { provider: 'pagarme', providerSubscriptionId, providerStatus: status || 'created' },
      });
      action = 'subscription_linked';
    }

    await this.prisma.webhookEvent.update({
      where: { id: event.id }, data: { status: 'PROCESSED', processedAt: new Date() },
    });
    return { ok: true, duplicate: false, action };
  }

  // ------------------------------------------------------------ job

  /**
   * Ciclo de billing: fim de trial, renovação, downgrade agendado,
   * cancelamento no fim do ciclo, carência vencida e aviso de trial
   * acabando. Idempotente (dedupeKey de fatura/e-mail). Chamado pelo
   * timer interno e pelo endpoint admin de operação/teste.
   */
  async runBillingCycle(now: Date = new Date()) {
    if (this.running) return { skipped: true };
    this.running = true;
    const counters = {
      trialEndingNotified: 0,
      trialsConverted: 0,
      renewed: 0,
      downgradesApplied: 0,
      canceled: 0,
      expired: 0,
      freeRolled: 0,
    };
    try {
      // Aviso de trial acabando (<= 3 dias).
      const endingTrials = await this.prisma.subscription.findMany({
        where: {
          status: SubscriptionStatus.TRIALING,
          trialEndsAt: { gt: now, lte: new Date(now.getTime() + 3 * DAY_MS) },
        },
        include: { plan: true },
      });
      for (const sub of endingTrials) {
        await this.emailBilling(
          sub.organizationId,
          `Seu trial do plano ${sub.plan.name} está acabando`,
          `O período de teste do plano ${sub.plan.name} termina em ${sub.trialEndsAt?.toLocaleDateString('pt-BR')}. ` +
            `Ao final, será gerada a fatura de ${brl(priceFor(sub.plan, sub.billingInterval))} para manter o plano.`,
          `billing-trial-ending:${sub.id}:${sub.trialEndsAt?.toISOString()}`,
        );
        counters.trialEndingNotified++;
      }

      const due = await this.prisma.subscription.findMany({
        where: {
          OR: [
            { status: SubscriptionStatus.TRIALING, trialEndsAt: { lte: now } },
            { status: SubscriptionStatus.ACTIVE, currentPeriodEnd: { lte: now } },
            { status: SubscriptionStatus.PAST_DUE, graceEndsAt: { lte: now } },
          ],
        },
        include: { plan: true, pendingPlan: true },
      });

      for (const sub of due) {
        if (sub.status === SubscriptionStatus.PAST_DUE) {
          await this.prisma.$transaction(async (tx) => {
            await tx.subscription.update({
              where: { id: sub.id },
              data: { status: SubscriptionStatus.EXPIRED, graceEndsAt: null, pendingPlanId: null },
            });
            await tx.subscriptionInvoice.updateMany({
              where: { subscriptionId: sub.id, status: 'PENDING' },
              data: { status: 'FAILED', failedAt: now },
            });
            await this.audit(tx, null, 'billing.subscription_expired', sub.organizationId, {
              planId: sub.planId,
              reason: 'grace_period_ended',
            });
          });
          await this.emailBilling(
            sub.organizationId,
            `Plano ${sub.plan.name} suspenso por falta de pagamento`,
            `A carência de pagamento do plano ${sub.plan.name} terminou e a organização voltou aos limites do plano gratuito. ` +
              'Você pode assinar novamente quando quiser; seus produtos e dados continuam salvos.',
            `billing-expired:${sub.id}:${now.toISOString().slice(0, 10)}`,
          );
          counters.expired++;
          continue;
        }

        if (sub.cancelAtPeriodEnd) {
          await this.syncGatewayCancel(sub.organizationId, sub.providerSubscriptionId);
          await this.prisma.$transaction(async (tx) => {
            await tx.subscription.update({
              where: { id: sub.id },
              data: {
                status: SubscriptionStatus.CANCELED,
                canceledAt: now,
                cancelAtPeriodEnd: false,
                pendingPlanId: null,
              },
            });
            await this.audit(tx, null, 'billing.subscription_canceled', sub.organizationId, {
              planId: sub.planId,
              immediate: false,
              source: 'billing_cycle',
            });
          });
          counters.canceled++;
          continue;
        }

        const nextPlan = sub.pendingPlan ?? sub.plan;
        const amount = priceFor(nextPlan, sub.billingInterval);
        const periodStart = sub.currentPeriodEnd > now ? sub.currentPeriodEnd : now;
        const periodEnd = addInterval(periodStart, sub.billingInterval);
        const wasTrial = sub.status === SubscriptionStatus.TRIALING;

        const invoice = await this.prisma.$transaction(async (tx) => {
          await tx.subscription.update({
            where: { id: sub.id },
            data: {
              planId: nextPlan.id,
              pendingPlanId: null,
              status:
                nextPlan.isFree || amount === 0
                  ? SubscriptionStatus.ACTIVE
                  : SubscriptionStatus.PAST_DUE,
              currentPeriodStart: periodStart,
              currentPeriodEnd: periodEnd,
              trialEndsAt: null,
              graceEndsAt:
                nextPlan.isFree || amount === 0
                  ? null
                  : new Date(now.getTime() + BILLING_GRACE_DAYS * DAY_MS),
            },
          });
          let inv = null;
          if (!nextPlan.isFree && amount > 0) {
            inv = await this.createInvoice(tx, {
              subscriptionId: sub.id,
              organizationId: sub.organizationId,
              plan: nextPlan,
              kind: SubscriptionInvoiceKind.RENEWAL,
              amountCents: amount,
              periodStart,
              periodEnd,
              description: wasTrial
                ? `Primeira cobrança do plano ${nextPlan.name} após o trial`
                : `Renovação do plano ${nextPlan.name}`,
              dedupeKey: `sub-renewal:${sub.id}:${periodStart.toISOString()}`,
            });
          }
          await this.audit(tx, null, 'billing.cycle_processed', sub.organizationId, {
            fromPlanId: sub.planId,
            toPlanId: nextPlan.id,
            wasTrial,
            invoiceId: inv?.id ?? null,
          });
          return inv;
        });

        if (sub.pendingPlan) counters.downgradesApplied++;
        if (wasTrial) counters.trialsConverted++;
        else if (nextPlan.isFree || amount === 0) counters.freeRolled++;
        else counters.renewed++;

        if (invoice && sub.paymentMethod === 'pix' && this.gatewayConfigured()) {
          // Pix não renova sozinho: cobra a fatura do ciclo avulsa.
          await this.chargeInvoiceViaGateway(invoice.id, 'pix').catch(() => undefined);
        }
        if (invoice) {
          await this.emailBilling(
            sub.organizationId,
            `Fatura do plano ${nextPlan.name} na TZ Store`,
            `A fatura de ${brl(amount)} do plano ${nextPlan.name} foi gerada e está aguardando pagamento.\n\n` +
              `Você tem ${BILLING_GRACE_DAYS} dias de carência mantendo os limites do plano.`,
            `billing-invoice:${invoice.id}`,
          );
        }
      }
      return counters;
    } finally {
      this.running = false;
    }
  }
}
