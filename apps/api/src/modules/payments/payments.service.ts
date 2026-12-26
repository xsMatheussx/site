import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { PagarmeProvider } from './providers/pagarme.provider';
import { MockPaymentProvider } from './providers/mock.provider';
import { SplitRule } from './providers/payment-provider.interface';
import { commissionAvailableAt } from '../../common/commission';
import { calculateItemSplit, calculateSaleSplit, platformFeeReversal } from '../../common/platform-fee';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { BillingService } from '../billing/billing.service';
import { KeysService } from '../keys/keys.service';
import { WebhooksService } from '../integrations/webhooks.service';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly pagarme: PagarmeProvider,
    private readonly mock: MockPaymentProvider,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly billing: BillingService,
    private readonly keys: KeysService,
    @Optional() private readonly outgoingWebhooks?: WebhooksService,
  ) {}

  provider() {
    return this.config.get('PAYMENT_PROVIDER', 'mock') === 'pagarme'
      ? this.pagarme
      : this.mock;
  }

  /**
   * Reembolso/chargeback cancela a comissão ainda não paga. Se ela estava
   * reservada num saque aberto, o valor do saque é reduzido (e o saque é
   * cancelado se zerar). Comissão já PAID não é revertida automaticamente:
   * fica registrada para acerto manual do admin.
   */
  private async cancelCommission(tx: any, commission: any) {
    if (!commission || commission.status === 'PAID' || commission.status === 'CANCELED') return;
    const payoutRequestId = commission.payoutRequestId;
    await tx.commission.update({
      where: { id: commission.id },
      data: { status: 'CANCELED', payoutRequestId: null, reservedAmount: null },
    });
    if (payoutRequestId) {
      const payout = await tx.payoutRequest.findUnique({ where: { id: payoutRequestId } });
      if (payout && (payout.status === 'REQUESTED' || payout.status === 'APPROVED')) {
        const amount = Math.max(0, payout.amount - (commission.reservedAmount ?? commission.amount));
        await tx.payoutRequest.update({
          where: { id: payout.id },
          data: {
            amount,
            status: amount === 0 ? 'CANCELED' : payout.status,
            adminNote: 'Valor ajustado: comissão cancelada por reembolso/chargeback.',
          },
        });
      }
    }
  }

  private async cancelCommissionForOrder(tx: any, orderId: string, orderItemId?: string) {
    const commissions = await tx.commission.findMany({
      where: { orderId, ...(orderItemId ? { orderItemId } : {}) },
    });
    for (const commission of commissions) await this.cancelCommission(tx, commission);
  }

  /**
   * Reembolso/chargeback reverte a taxa da plataforma na mesma
   * proporção do valor devolvido, por venda/item. Lançamento negativo
   * FEE mantém o extrato do admin fechando.
   */
  private async reversePlatformFee(
    tx: any,
    orderId: string,
    paymentId: string,
    refundAmount?: number,
    orderItemId?: string,
  ) {
    const sales = await tx.sale.findMany({
      where: { orderId, ...(orderItemId ? { orderItemId } : {}) },
      select: { amount: true, platformFee: true },
    });
    let remaining = refundAmount;
    for (const sale of sales) {
      if (sale.platformFee <= 0) continue;
      const portion =
        remaining === undefined ? sale.amount : Math.min(remaining, sale.amount);
      if (portion <= 0) continue;
      if (remaining !== undefined) remaining -= portion;
      const reversal = platformFeeReversal(sale.amount, sale.platformFee, portion);
      if (reversal <= 0) continue;
      await tx.financialEntry.create({
        data: {
          paymentId,
          orderId,
          type: 'FEE',
          amount: -reversal,
          description: 'Reversão da taxa da plataforma (reembolso/chargeback)',
        },
      });
    }
  }

  /**
   * Itens do pedido com produto/afiliado; pedido legado sem itens
   * (pré-migration em memória de teste) vira um item sintético.
   */
  async orderItems(tx: any, order: any) {
    const items = await tx.orderItem.findMany({
      where: { orderId: order.id },
      include: {
        product: true,
        affiliateLink: { include: { affiliate: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (items.length) return items;
    const product = await tx.product.findUniqueOrThrow({ where: { id: order.productId } });
    const affiliateLink = order.affiliateLinkId
      ? await tx.affiliateLink.findUnique({
          where: { id: order.affiliateLinkId },
          include: { affiliate: true },
        })
      : null;
    return [
      {
        id: null,
        orderId: order.id,
        productId: order.productId,
        offerId: order.offerId,
        producerId: product.producerId,
        organizationId: product.organizationId,
        affiliateLinkId: order.affiliateLinkId,
        couponId: order.couponId,
        couponCode: order.couponCode,
        quantity: 1,
        unitPrice: order.subtotal || order.total,
        subtotal: order.subtotal || order.total,
        discount: order.discount,
        total: order.total,
        isBump: false,
        status: 'PENDING',
        refundedAmount: 0,
        product,
        affiliateLink,
      },
    ];
  }

  /**
   * Split por item: taxa percentual do plano da org do item, fixo uma
   * vez por pedido (item de maior total), comissão do afiliado do
   * item sobre o líquido após a taxa daquele item.
   */
  async itemSplits(tx: any, order: any, items: any[], method: string) {
    const fixedItemId = items.reduce(
      (best: any, item: any) => (!best || item.total > best.total ? item : best),
      null,
    )?.id;
    const splits = [];
    const feeByOrg = new Map<string, any>();
    for (const item of items) {
      const affiliateId = item.affiliateLink?.affiliateId;
      const program = affiliateId
        ? await tx.affiliateProgram.findUnique({ where: { productId: item.productId } })
        : null;
      const linkValid =
        item.affiliateLink?.status === 'ACTIVE' &&
        item.affiliateLink?.productId === item.productId &&
        item.affiliateLink?.affiliate?.status === 'ACTIVE' &&
        item.affiliateLink?.affiliate?.userId !== item.product.producerId &&
        item.affiliateLink?.affiliate?.userId !== order.customer?.userId;
      const commissionProgram =
        program?.enabled && program?.active && linkValid ? program : null;
      const split = calculateItemSplit(
        item.total,
        method,
        commissionProgram?.commissionType,
        commissionProgram?.commissionValue,
        feeByOrg.get(item.organizationId) ??
          feeByOrg
            .set(
              item.organizationId,
              await this.billing.feeConfigForOrganization(item.organizationId, tx),
            )
            .get(item.organizationId),
        item.id === fixedItemId || items.length === 1,
      );
      splits.push({ item, affiliateId, commissionProgram, split });
    }
    return splits;
  }

  /**
   * Finaliza pedido pago (checkout confirm e webhook usam o mesmo
   * caminho): Sale/Commission por item, taxa, cupom consumido uma vez
   * por item, acesso e keys entregues por item. Idempotente.
   */
  async finalizePaidOrderInTx(tx: any, orderId: string, method: string) {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { customer: true, payment: true },
    });
    if (!order) throw new BadRequestException('Pedido não encontrado.');
    const items = await this.orderItems(tx, order);
    const splits = await this.itemSplits(tx, order, items, method);
    const sales: any[] = [];
    const keyDeliveries: Array<{ delivery: any; created: boolean }> = [];
    const newSales: Array<{ sale: any; item: any }> = [];

    for (const { item, affiliateId, commissionProgram, split } of splits) {
      let sale = item.id
        ? await tx.sale.findUnique({ where: { orderItemId: item.id } })
        : await tx.sale.findFirst({ where: { orderId, orderItemId: null } });
      if (!sale) {
        sale = await tx.sale.create({
          data: {
            orderId,
            orderItemId: item.id,
            productId: item.productId,
            producerId: item.producerId,
            organizationId: item.organizationId,
            affiliateId: affiliateId ?? null,
            affiliateLinkId: item.affiliateLinkId,
            amount: item.total,
            platformFee: split.platformFee,
            producerNet: split.producerNet,
            status: 'APPROVED',
          },
        });
        newSales.push({ sale, item });
        if (affiliateId && commissionProgram && split.commission > 0) {
          await tx.commission.create({
            data: {
              orderId,
              orderItemId: item.id,
              saleId: sale.id,
              affiliateId,
              amount: split.commission,
              status: 'PENDING',
              availableAt: commissionAvailableAt(),
            },
          });
        }
        if (split.platformFee > 0) {
          await tx.financialEntry.create({
            data: {
              paymentId: order.payment?.id,
              orderId,
              type: 'FEE',
              amount: split.platformFee,
              description: 'Taxa da plataforma TZ Store',
            },
          });
        }
        if (item.couponId) {
          await tx.coupon.update({
            where: { id: item.couponId },
            data: { usedCount: { increment: 1 } },
          });
        }
        await this.notifications.notify(tx, {
          userId: item.producerId,
          type: 'sale.created',
          title: 'Nova venda',
          message: `Você vendeu "${item.product.name}" por ${brl(item.total)}.`,
          link: '/producer/orders',
          metadata: { saleId: sale.id, orderId, orderItemId: item.id, amount: item.total },
        });
      }
      sales.push(sale);

      if (item.id && item.status === 'PENDING') {
        await tx.orderItem.update({ where: { id: item.id }, data: { status: 'PAID' } });
        item.status = 'PAID';
      }

      // Acesso digital por item (sem duplicar cliente+produto) e keys.
      const existingAccess = item.id
        ? await tx.access.findUnique({ where: { orderItemId: item.id }, select: { id: true } })
        : null;
      if (!existingAccess) {
        const byCustomer = await tx.access.findUnique({
          where: {
            customerId_productId: { customerId: order.customerId, productId: item.productId },
          },
          select: { id: true },
        });
        if (!byCustomer) {
          await tx.access.create({
            data: {
              orderId,
              orderItemId: item.id,
              customerId: order.customerId,
              productId: item.productId,
            },
          });
        }
      }
      const deliveries = await this.keys.deliverInTx(
        tx,
        {
          id: order.id,
          customerId: order.customerId,
          product: item.product,
          orderItemId: item.id ?? undefined,
          quantity: item.quantity,
        },
        sale.id,
      );
      keyDeliveries.push(...deliveries);
    }

    await tx.order.update({ where: { id: orderId }, data: { status: OrderStatus.PAID } });
    return { order, items, sales, newSales, keyDeliveries };
  }

  async onboardRecipient(
    userId: string,
    input: {
      provider: string;
      registerInformation: Record<string, unknown>;
      defaultBankAccount: Record<string, unknown>;
      metadata?: Record<string, unknown>;
    },
  ) {
    if (input.provider !== 'pagarme') {
      throw new BadRequestException(
        'Provider de recebimento não suportado.',
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profile: true,
        paymentAccount: true,
      },
    });

    if (!user) {
      throw new BadRequestException(
        'Usuário não encontrado.',
      );
    }

    if (
      !user.roles.includes('PRODUCER') &&
      !user.roles.includes('AFFILIATE')
    ) {
      throw new BadRequestException(
        'Usuário precisa ser produtor ou afiliado.',
      );
    }

    if (user.paymentAccount?.externalRecipientId) {
      const recipient = await this.pagarme.getRecipient(
        user.paymentAccount.externalRecipientId,
      );

      await this.prisma.paymentAccount.update({
        where: { userId },
        data: {
          status: recipient.status as any,
          metadata: {
            ...((user.paymentAccount.metadata as object) ?? {}),
            kycStatus: recipient.kycStatus,
            kycStatusReason: recipient.kycStatusReason,
          },
        },
      });

      return {
        recipientId: recipient.id,
        status: recipient.status,
        kycStatus: recipient.kycStatus,
        kycStatusReason: recipient.kycStatusReason,
      };
    }

    const recipient = await this.pagarme.createRecipient({
      code: `tz_${user.id}`,
      registerInformation: input.registerInformation,
      defaultBankAccount: input.defaultBankAccount,
      metadata: {
        userId: user.id,
        ...Object.fromEntries(
          Object.entries(input.metadata ?? {}).map(([k, v]) => [
            k,
            String(v),
          ]),
        ),
      },
    });

    await this.prisma.paymentAccount.upsert({
      where: { userId },
      create: {
        userId,
        provider: 'pagarme',
        externalRecipientId: recipient.id,
        status: recipient.status as any,
        metadata: {
          kycStatus: recipient.kycStatus,
          kycStatusReason: recipient.kycStatusReason,
        },
      },
      update: {
        provider: 'pagarme',
        externalRecipientId: recipient.id,
        status: recipient.status as any,
        metadata: {
          kycStatus: recipient.kycStatus,
          kycStatusReason: recipient.kycStatusReason,
        },
      },
    });

    return {
      recipientId: recipient.id,
      status: recipient.status,
      kycStatus: recipient.kycStatus,
      kycStatusReason: recipient.kycStatusReason,
    };
  }

  async getRecipientStatus(userId: string) {
    const account = await this.prisma.paymentAccount.findUnique({
      where: { userId },
    });

    if (!account?.externalRecipientId) {
      throw new BadRequestException(
        'Nenhum recebedor Pagar.me cadastrado.',
      );
    }

    const recipient = await this.pagarme.getRecipient(
      account.externalRecipientId,
    );

    await this.prisma.paymentAccount.update({
      where: { userId },
      data: {
        status: recipient.status as any,
        metadata: {
          ...((account.metadata as object) ?? {}),
          kycStatus: recipient.kycStatus,
          kycStatusReason: recipient.kycStatusReason,
        },
      },
    });

    return {
      recipientId: recipient.id,
      status: recipient.status,
      kycStatus: recipient.kycStatus,
      kycStatusReason: recipient.kycStatusReason,
    };
  }

  async createKycLink(userId: string) {
    const account = await this.prisma.paymentAccount.findUnique({
      where: { userId },
    });

    if (!account?.externalRecipientId) {
      throw new BadRequestException(
        'Crie o recebedor antes de iniciar o KYC.',
      );
    }

    const result = await this.pagarme.createKycLink(
      account.externalRecipientId,
    );

    return {
      url: result.url,
      expirationDate: result.expirationDate,
      base64: result.base64,
    };
  }

  /** Resposta pública do pagamento: nunca rawResponse/providerPaymentId. */
  private publicPayment<T extends Record<string, any>>(payment: T) {
    const { rawResponse: _raw, providerPaymentId: _pid, ...rest } = payment as any;
    return rest;
  }

  async createForOrder(
    orderId: string,
    paymentMethod: 'pix' | 'credit_card',
    cardToken?: string,
    billingAddress?: Record<string, unknown>,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: true,
        product: {
          include: {
            producer: true,
            affiliatePrograms: true,
          },
        },
        affiliateLink: {
          include: {
            affiliate: true,
          },
        },
      },
    });

    if (!order) {
      throw new BadRequestException(
        'Pedido não encontrado.',
      );
    }

    // Split agregado por recebedor: cada item gera líquido do seu
    // produtor e comissão do seu afiliado; recebedores repetidos
    // somam numa regra só. Taxa (+ comissão sem recebedor ativo, que
    // fica retida até o saque manual) vai para a plataforma.
    const split: SplitRule[] = [];
    const platformRecipient = this.config.get<string>('PAGARME_PLATFORM_RECIPIENT_ID');
    const items = await this.orderItems(this.prisma, order);
    const itemSplits = await this.itemSplits(this.prisma, order, items, paymentMethod);
    const byRecipient = new Map<string, { amount: number; liable: boolean }>();
    let platformAmount = 0;
    const addSplit = (recipientId: string, amount: number, liable: boolean) => {
      if (amount <= 0) return;
      const current = byRecipient.get(recipientId);
      byRecipient.set(recipientId, {
        amount: (current?.amount ?? 0) + amount,
        liable: current?.liable || liable,
      });
    };
    for (const { item, split } of itemSplits) {
      platformAmount += split.platformFee;
      const producerAccount = await this.prisma.paymentAccount.findUnique({
        where: { userId: item.producerId },
      });
      if (producerAccount?.externalRecipientId && producerAccount.status === 'ACTIVE') {
        addSplit(producerAccount.externalRecipientId, split.producerNet, true);
      } else {
        // Sem recebedor ativo o líquido fica retido na plataforma
        // (saque manual), nunca some nem vai para outro produtor.
        platformAmount += split.producerNet;
      }
      if (split.commission > 0 && item.affiliateLink?.affiliate) {
        const affiliateAccount = await this.prisma.paymentAccount.findUnique({
          where: { userId: item.affiliateLink.affiliate.userId },
        });
        if (affiliateAccount?.externalRecipientId && affiliateAccount.status === 'ACTIVE') {
          addSplit(affiliateAccount.externalRecipientId, split.commission, false);
        } else {
          platformAmount += split.commission;
        }
      }
    }
    for (const [recipientId, rule] of byRecipient) {
      split.push({ recipientId, amount: rule.amount, type: 'flat', liable: rule.liable });
    }
    if (platformRecipient && platformAmount > 0) {
      split.push({
        recipientId: platformRecipient,
        amount: platformAmount,
        type: 'flat',
        liable: false,
      });
    }

    const result =
      await this.provider().createPayment({
        orderId,
        code: order.id,
        amount: order.total,
        customer: {
          name: order.customer.name,
          email: order.customer.email,
          document:
            order.customer.document ??
            undefined,
        },
        paymentMethod,
        cardToken,
        billingAddress,
        split,
        metadata: {
          orderId,
        },
      });

    const payment = await this.prisma.payment.upsert({
      where: { orderId },
      create: {
        orderId,
        provider: this.config.get(
          'PAYMENT_PROVIDER',
          'mock',
        ),
        providerPaymentId: result.id,
        amount: order.total,
        method: paymentMethod,
        status: 'PENDING',
      },
      update: {
        providerPaymentId: result.id,
        method: paymentMethod,
        amount: order.total,
      },
    });
    return {
      ...this.publicPayment(payment),
      pix: (result as any).pix ?? (result as any).qrCode ?? undefined,
    };
  }

  /** Comissão sobre o líquido após a taxa da plataforma. */
  calculateCommission(
    total: number,
    type: string,
    value: number,
    method: string = 'pix',
  ) {
    return calculateSaleSplit(total, method, type, value).commission;
  }

  async confirm(paymentId: string) {
    const payment =
      await this.prisma.payment.findUnique({
        where: { id: paymentId },
      });

    if (!payment) {
      throw new BadRequestException(
        'Pagamento não encontrado.',
      );
    }

    if (payment.status === PaymentStatus.PAID) {
      return this.publicPayment(payment);
    }

    const provider = this.provider();

    const result =
      await provider.getPayment?.(
        payment.providerPaymentId ?? '',
      );

    if (
      result &&
      ['paid', 'captured', 'succeeded'].includes(
        String(
          (result as any).status ?? '',
        ).toLowerCase(),
      )
    ) {
      return this.publicPayment(await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PAID,
          paidAt: new Date(),
        },
      }));
    }

    if (this.config.get('PAYMENT_PROVIDER', 'mock') === 'mock') {
      return this.publicPayment(await this.prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: PaymentStatus.PAID,
          paidAt: new Date(),
        },
      }));
    }

    throw new BadRequestException(
      'Pagamento ainda não foi confirmado pelo provider.',
    );
  }

  async handleWebhook(
    providerName: string,
    rawBody: Buffer,
    signature: string | undefined,
    payload: any,
  ) {
    // Provider desconhecido não cai no mock: rejeita sem gravar nada.
    const configured = this.config.get('PAYMENT_PROVIDER', 'mock');
    if (providerName !== configured) {
      throw new BadRequestException('Provider de webhook desconhecido.');
    }
    const provider =
      providerName === 'pagarme'
        ? this.pagarme
        : this.mock;

    if (!provider.verifyWebhook(rawBody, signature)) {
      throw new BadRequestException(
        'Assinatura do webhook inválida.',
      );
    }

    const parsed = provider.parseWebhook(payload) as any;

    if (!parsed.id) {
      throw new BadRequestException(
        'Webhook sem identificador.',
      );
    }

    const existing =
      await this.prisma.webhookEvent.findUnique({
        where: {
          provider_externalEventId: {
            provider: providerName,
            externalEventId: parsed.id,
          },
        },
      });

    if (existing?.status === 'PROCESSED') {
      return {
        ok: true,
        duplicate: true,
      };
    }

    const event =
      existing ??
      (await this.prisma.webhookEvent.create({
        data: {
          provider: providerName,
          externalEventId: parsed.id,
          eventType: parsed.type,
          payload,
          status: 'RECEIVED',
        },
      }));

    if (
      parsed.recipientId &&
      /recipient\.updated|recipient_updated/i.test(
        parsed.type,
      )
    ) {
      const account =
        await this.prisma.paymentAccount.findFirst({
          where: {
            externalRecipientId:
              parsed.recipientId,
          },
        });

      if (account) {
        await this.prisma.paymentAccount.update({
          where: {
            id: account.id,
          },
          data: {
            status:
              (parsed.recipientStatus ??
                account.status) as any,
            metadata: {
              ...((account.metadata as object) ??
                {}),
              kycStatus:
                parsed.kycStatus,
              kycStatusReason:
                parsed.kycStatusReason,
            },
          },
        });
      }

      await this.prisma.webhookEvent.update({
        where: {
          id: event.id,
        },
        data: {
          status: 'PROCESSED',
          processedAt: new Date(),
        },
      });

      return {
        ok: true,
        duplicate: false,
        recipientUpdated:
          Boolean(account),
      };
    }

    if (parsed.paymentId) {
      const payment =
        await this.prisma.payment.findFirst({
          where: {
            provider: providerName,
            providerPaymentId:
              parsed.paymentId,
          },
        });

      if (payment) {
        const paid =
          [
            'paid',
            'captured',
            'succeeded',
          ].includes(
            (
              parsed.status ?? ''
            ).toLowerCase(),
          ) ||
          /paid|captur|succeed/i.test(
            parsed.type,
          );

        const normalized =
          (
            parsed.status ?? ''
          ).toLowerCase();

        const chargeback =
          normalized === 'chargedback' ||
          /chargeback/i.test(
            parsed.type,
          );

        const refunded =
          normalized === 'refunded' ||
          /refund/i.test(
            parsed.type,
          );

        const failed = [
          'failed',
          'canceled',
        ].includes(normalized);

        const newSalesRef: { current: Array<{ orderId: string; orderItemId: string | null; producerId: string; organizationId: string; productName: string; amount: number }> } = { current: [] };
        const keyDeliveryCreatedRef = { current: false };
        await this.prisma.$transaction(
          async (tx) => {
            if (paid) {
              const p = await tx.payment.update({
                where: { id: payment.id },
                data: { status: 'PAID', paidAt: new Date() },
              });
              const finalized = await this.finalizePaidOrderInTx(tx, p.orderId, payment.method);
              newSalesRef.current = finalized.newSales.map(({ item }: any) => ({
                orderId: p.orderId,
                orderItemId: item.id,
                producerId: item.producerId,
                organizationId: item.organizationId,
                productName: item.product.name,
                amount: item.total,
              }));
              keyDeliveryCreatedRef.current = finalized.keyDeliveries.some((d: any) => d.created);
            } else if (chargeback) {
              await tx.payment.update({
                where: {
                  id: payment.id,
                },
                data: {
                  status:
                    'CHARGEBACK',
                },
              });

              await tx.order.update({
                where: {
                  id: payment.orderId,
                },
                data: {
                  status:
                    'REFUNDED',
                },
              });

              await tx.access.updateMany({
                where: { orderId: payment.orderId },
                data: { status: 'REVOKED' },
              });
              await tx.orderItem.updateMany({
                where: { orderId: payment.orderId },
                data: { status: 'REFUNDED' },
              });
              await this.cancelCommissionForOrder(
                tx,
                payment.orderId,
              );
              await this.reversePlatformFee(tx, payment.orderId, payment.id);
              // Key entregue sai de circulação; reserva é liberada.
              await this.keys.handleRefundInTx(tx, payment.orderId, 'CHARGEBACK');

              await tx.dispute.upsert({
                where: {
                  providerDisputeId:
                    parsed.id,
                },
                create: {
                  paymentId:
                    payment.id,
                  providerDisputeId:
                    parsed.id,
                  status:
                    'OPEN',
                  amount:
                    payment.amount,
                  reason:
                    parsed.type,
                },
                update: {
                  status:
                    'OPEN',
                },
              });
            } else if (refunded) {
              await tx.payment.update({
                where: {
                  id: payment.id,
                },
                data: {
                  status:
                    'REFUNDED',
                },
              });

              await tx.order.update({
                where: {
                  id: payment.orderId,
                },
                data: {
                  status:
                    'REFUNDED',
                },
              });

              await tx.access.updateMany({
                where: { orderId: payment.orderId },
                data: { status: 'REVOKED' },
              });
              await tx.orderItem.updateMany({
                where: { orderId: payment.orderId },
                data: { status: 'REFUNDED' },
              });
            await this.cancelCommissionForOrder(tx, payment.orderId);
            await this.reversePlatformFee(tx, payment.orderId, payment.id);
            await this.keys.handleRefundInTx(tx, payment.orderId, 'REFUND');
            } else if (failed) {
              await tx.payment.update({
                where: {
                  id: payment.id,
                },
                data: {
                  status:
                    'FAILED',
                },
              });
              await this.keys.releaseForOrderInTx(tx, payment.orderId);
            }

            await tx.webhookEvent.update({
              where: { id: event.id },
              data: { status: 'PROCESSED', processedAt: new Date() },
            });
          },
          { timeout: 30000, maxWait: 10000 },
        );
        if (keyDeliveryCreatedRef.current) {
          await this.keys.sendDeliveryEmail(payment.orderId).catch(() => false);
        }
        for (const newSale of newSalesRef.current) {
          if (this.outgoingWebhooks) {
            await this.outgoingWebhooks.emit(newSale.organizationId, 'sale.paid', {
              orderId: newSale.orderId,
              orderItemId: newSale.orderItemId,
              productName: newSale.productName,
              amountCents: newSale.amount,
            });
          }
          const producer = await this.prisma.user.findUnique({
            where: { id: newSale.producerId },
            select: { email: true, deletedAt: true, status: true },
          });
          if (producer && !producer.deletedAt && producer.status === 'ACTIVE') {
            await this.mail.sendNewSale(
              producer.email,
              newSale.productName,
              brl(newSale.amount),
              `new-sale:${newSale.orderId}:${newSale.orderItemId ?? 'legacy'}`,
            );
          }
        }
      }
    } else {
      await this.prisma.webhookEvent.update({
        where: {
          id: event.id,
        },
        data: {
          status: 'PROCESSED',
          processedAt: new Date(),
        },
      });
    }

    return {
      ok: true,
      duplicate: false,
    };
  }

  /**
   * Reembolso total do pagamento (admin). Parcial por valor continua
   * aceito para compatibilidade, mas o caminho certo para devolver um
   * item do carrinho é refundOrderItem, que fecha comissão/taxa/key
   * daquele item sem tocar nos outros.
   */
  async refundPayment(
    paymentId: string,
    amount?: number,
    reason?: string,
    requestedByUserId?: string,
  ) {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new BadRequestException('Pagamento não encontrado.');
    if (!payment.providerPaymentId) {
      throw new BadRequestException('Pagamento sem ID externo.');
    }
    const refundAmount = amount ?? payment.amount;
    if (!Number.isInteger(refundAmount) || refundAmount <= 0 || refundAmount > payment.amount) {
      throw new BadRequestException('Valor de reembolso inválido.');
    }
    const provider = this.provider();
    const result = await provider.refundPayment?.(payment.providerPaymentId, refundAmount);
    if (!result) throw new BadRequestException('Provider não suporta reembolso.');
    const full = refundAmount >= payment.amount;
    return this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.create({
        data: {
          paymentId,
          amount: refundAmount,
          reason,
          providerRefundId: result.id,
          status: 'REFUNDED',
        },
      });
      await tx.payment.update({
        where: { id: paymentId },
        data: { status: full ? PaymentStatus.REFUNDED : payment.status },
      });
      await tx.order.update({
        where: { id: payment.orderId },
        data: { status: full ? OrderStatus.REFUNDED : OrderStatus.PARTIALLY_REFUNDED },
      });
      if (full) {
        await tx.access.updateMany({
          where: { orderId: payment.orderId },
          data: { status: 'REVOKED' },
        });
        await tx.orderItem.updateMany({
          where: { orderId: payment.orderId },
          data: { status: 'REFUNDED' },
        });
        await this.cancelCommissionForOrder(tx, payment.orderId);
        await this.keys.handleRefundInTx(tx, payment.orderId, 'REFUND');
      }
      await tx.financialEntry.create({
        data: {
          paymentId,
          orderId: payment.orderId,
          type: 'REFUND',
          amount: -refundAmount,
        },
      });
      await this.reversePlatformFee(tx, payment.orderId, paymentId, refundAmount);
      if (requestedByUserId) {
        await tx.auditLog.create({
          data: {
            userId: requestedByUserId,
            action: 'payments.refunded',
            entity: 'Payment',
            entityId: paymentId,
            metadata: { orderId: payment.orderId, amount: refundAmount, full },
          },
        });
      }
      return refund;
    });
  }

  /**
   * Reembolso parcial de UM item: devolve o total do item no gateway,
   * cancela comissão do item, reverte a taxa do item, revoga acesso e
   * key entregue do item (nunca volta ao estoque). Pedido vira
   * PARTIALLY_REFUNDED, ou REFUNDED se todos os itens forem devolvidos.
   */
  async refundOrderItem(
    orderId: string,
    orderItemId: string,
    reason?: string,
    requestedByUserId?: string,
  ) {
    const item = await this.prisma.orderItem.findFirst({
      where: { id: orderItemId, orderId },
      include: { order: { include: { payment: true } } },
    });
    if (!item) throw new BadRequestException('Item do pedido não encontrado.');
    if (item.status === 'REFUNDED') {
      throw new BadRequestException('Este item já foi reembolsado.');
    }
    if (item.status !== 'PAID') {
      throw new BadRequestException('Só é possível reembolsar item de pedido pago.');
    }
    const payment = item.order.payment;
    if (!payment?.providerPaymentId) {
      throw new BadRequestException('Pagamento sem ID externo.');
    }
    const provider = this.provider();
    const result = await provider.refundPayment?.(payment.providerPaymentId, item.total);
    if (!result) throw new BadRequestException('Provider não suporta reembolso.');

    return this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.create({
        data: {
          paymentId: payment.id,
          orderItemId: item.id,
          amount: item.total,
          reason,
          providerRefundId: result.id,
          status: 'REFUNDED',
        },
      });
      await tx.orderItem.update({
        where: { id: item.id },
        data: { status: 'REFUNDED', refundedAmount: item.total },
      });
      const remaining = await tx.orderItem.count({
        where: { orderId, status: { not: 'REFUNDED' } },
      });
      const allRefunded = remaining === 0;
      await tx.order.update({
        where: { id: orderId },
        data: {
          status: allRefunded ? OrderStatus.REFUNDED : OrderStatus.PARTIALLY_REFUNDED,
        },
      });
      if (allRefunded) {
        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentStatus.REFUNDED },
        });
      }
      await tx.access.updateMany({
        where: { orderItemId: item.id },
        data: { status: 'REVOKED' },
      });
      await this.cancelCommissionForOrder(tx, orderId, item.id);
      await tx.financialEntry.create({
        data: {
          paymentId: payment.id,
          orderId,
          type: 'REFUND',
          amount: -item.total,
          description: `Reembolso do item ${item.id}`,
        },
      });
      await this.reversePlatformFee(tx, orderId, payment.id, item.total, item.id);
      await this.keys.handleRefundInTx(tx, orderId, 'REFUND', item.id);
      await tx.auditLog.create({
        data: {
          userId: requestedByUserId,
          action: 'payments.item_refunded',
          entity: 'OrderItem',
          entityId: item.id,
          metadata: { orderId, amount: item.total, reason: reason ?? null },
        },
      });
      return { refund, orderStatus: allRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED' };
    });
  }

  async reconcile(
    providerPaymentId: string,
  ) {
    const payment =
      await this.prisma.payment.findFirst({
        where: {
          providerPaymentId,
        },
      });

    if (!payment) {
      throw new BadRequestException(
        'Pagamento local não encontrado.',
      );
    }

    const remote =
      await this.provider().getPayment?.(
        providerPaymentId,
      );

    if (!remote) {
      throw new BadRequestException(
        'Provider não suporta consulta.',
      );
    }

    const remoteAny = remote as any;
    return {
      local: this.publicPayment(payment),
      remote: {
        id: remoteAny?.id ?? providerPaymentId,
        status: remoteAny?.status ?? null,
        amount: remoteAny?.amount ?? null,
      },
    };
  }
}