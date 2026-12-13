import { BadRequestException, Injectable } from '@nestjs/common';
import { OrderStatus, PaymentStatus } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { PagarmeProvider } from './providers/pagarme.provider';
import { MockPaymentProvider } from './providers/mock.provider';
import { SplitRule } from './providers/payment-provider.interface';
import { commissionAvailableAt } from '../../common/commission';
import { calculateSaleSplit, platformFeeReversal } from '../../common/platform-fee';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly pagarme: PagarmeProvider,
    private readonly mock: MockPaymentProvider,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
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
  private async cancelCommissionForOrder(tx: any, orderId: string) {
    const commission = await tx.commission.findUnique({ where: { orderId } });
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

  /**
   * Reembolso/chargeback reverte a taxa da plataforma na mesma
   * proporção do valor devolvido (total = taxa inteira). O
   * lançamento negativo FEE mantém o extrato do admin fechando.
   */
  private async reversePlatformFee(
    tx: any,
    orderId: string,
    paymentId: string,
    refundAmount?: number,
  ) {
    const sale = await tx.sale.findUnique({
      where: { orderId },
      select: { amount: true, platformFee: true },
    });
    if (!sale || sale.platformFee <= 0) return;
    const reversal = platformFeeReversal(
      sale.amount,
      sale.platformFee,
      refundAmount ?? sale.amount,
    );
    if (reversal <= 0) return;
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

    const producerAccount =
      await this.prisma.paymentAccount.findUnique({
        where: {
          userId: order.product.producerId,
        },
      });

    const split: SplitRule[] = [];

    const platformRecipient = this.config.get<string>(
      'PAGARME_PLATFORM_RECIPIENT_ID',
    );

    // Divisão da venda: taxa da plataforma sobre o total pago,
    // comissão do afiliado sobre o líquido após a taxa e o restante
    // do produtor (ver common/platform-fee.ts). A taxa sai do
    // produtor, nunca é somada ao preço do comprador.
    const program = order.product.affiliatePrograms[0];
    const linkValid =
      order.affiliateLink?.status === 'ACTIVE' &&
      order.affiliateLink?.productId === order.productId &&
      order.affiliateLink?.affiliate?.status === 'ACTIVE' &&
      order.affiliateLink?.affiliate?.userId !== order.product.producerId &&
      order.affiliateLink?.affiliate?.userId !== order.customer.userId;
    const commissionProgram =
      program?.enabled && program?.active && linkValid ? program : null;
    const saleSplit = calculateSaleSplit(
      order.total,
      paymentMethod,
      commissionProgram?.commissionType,
      commissionProgram?.commissionValue,
    );

    if (producerAccount?.externalRecipientId && producerAccount.status === 'ACTIVE') {
      split.push({
        recipientId: producerAccount.externalRecipientId,
        amount: saleSplit.producerNet,
        type: 'flat',
        liable: true,
      });

      let affiliatePayable = false;
      if (saleSplit.commission > 0 && order.affiliateLink?.affiliate) {
        const affiliateAccount = await this.prisma.paymentAccount.findUnique({
          where: { userId: order.affiliateLink.affiliate.userId },
        });
        if (affiliateAccount?.externalRecipientId && affiliateAccount.status === 'ACTIVE') {
          affiliatePayable = true;
          split.push({
            recipientId: affiliateAccount.externalRecipientId,
            amount: saleSplit.commission,
            type: 'flat',
            liable: false,
          });
        }
      }

      // Plataforma fica com a taxa. Comissão de afiliado ainda sem
      // recebedor ativo também fica retida na plataforma até o
      // saque manual, nunca vai para o produtor.
      const platformAmount =
        saleSplit.platformFee + (affiliatePayable ? 0 : saleSplit.commission);
      if (platformRecipient && platformAmount > 0) {
        split.push({
          recipientId: platformRecipient,
          amount: platformAmount,
          type: 'flat',
          liable: false,
        });
      }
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

        const newSaleEmailRef: { current: { orderId: string; producerId: string; productName: string; amount: number } | null } = { current: null };
        await this.prisma.$transaction(
          async (tx) => {
            if (paid) {
              const p =
                await tx.payment.update({
                  where: {
                    id: payment.id,
                  },
                  data: {
                    status:
                      'PAID',
                    paidAt:
                      new Date(),
                  },
                });

              const order =
                await tx.order.update({
                  where: {
                    id: p.orderId,
                  },
                  data: {
                    status:
                      'PAID',
                  },
                });

              const product =
                await tx.product.findUniqueOrThrow(
                  {
                    where: {
                      id: order.productId,
                    },
                  },
                );

              const affiliateId =
                order.affiliateLinkId
                  ? (
                      await tx.affiliateLink.findUnique(
                        {
                          where: {
                            id: order.affiliateLinkId,
                          },
                        },
                      )
                    )?.affiliateId
                  : undefined;

              const existingSale = await tx.sale.findUnique({
                where: { orderId: order.id },
                select: { id: true },
              });

              // Taxa da plataforma + comissão sobre o líquido após
              // a taxa, igual ao checkout (common/platform-fee.ts).
              const webhookProgram = affiliateId
                ? await tx.affiliateProgram.findUnique({
                    where: { productId: order.productId },
                  })
                : null;
              const webhookLinkForSplit = order.affiliateLinkId
                ? await tx.affiliateLink.findUnique({
                    where: { id: order.affiliateLinkId },
                    include: { affiliate: { select: { userId: true, status: true } } },
                  })
                : null;
              const webhookLinkValidForSplit =
                webhookLinkForSplit?.status === 'ACTIVE' &&
                webhookLinkForSplit?.productId === order.productId &&
                webhookLinkForSplit?.affiliate?.status === 'ACTIVE' &&
                webhookLinkForSplit?.affiliate?.userId !== product.producerId;
              const commissionProgram =
                webhookProgram?.enabled && webhookProgram?.active && webhookLinkValidForSplit
                  ? webhookProgram
                  : null;
              const saleSplit = calculateSaleSplit(
                order.total,
                payment.method,
                commissionProgram?.commissionType,
                commissionProgram?.commissionValue,
              );

              const sale =
                await tx.sale.upsert({
                  where: {
                    orderId: order.id,
                  },
                  create: {
                    orderId: order.id,
                    productId:
                      product.id,
                    producerId:
                      product.producerId,
                    affiliateId,
                    affiliateLinkId:
                      order.affiliateLinkId,
                    amount:
                      order.total,
                    platformFee: saleSplit.platformFee,
                    producerNet: saleSplit.producerNet,
                    status:
                      'APPROVED',
                  },
                  update: {
                    status:
                      'APPROVED',
                  },
                });

              if (affiliateId) {
                const program =
                  await tx.affiliateProgram.findUnique(
                    {
                      where: {
                        productId:
                          order.productId,
                      },
                    },
                  );

                const webhookLink = order.affiliateLinkId
                  ? await tx.affiliateLink.findUnique({
                      where: { id: order.affiliateLinkId },
                      include: { affiliate: { select: { userId: true, status: true } } },
                    })
                  : null;
                const webhookLinkValid =
                  webhookLink?.status === 'ACTIVE' &&
                  webhookLink?.productId === order.productId &&
                  webhookLink?.affiliate?.status === 'ACTIVE' &&
                  webhookLink?.affiliate?.userId !== product.producerId;
                if (
                  program?.enabled &&
                  program?.active &&
                  webhookLinkValid &&
                  !(await tx.commission.findUnique(
                    {
                      where: {
                        saleId:
                          sale.id,
                      },
                    },
                  ))
                ) {
                  const amount = saleSplit.commission;

                  if (amount > 0) {
                    await tx.commission.create({
                      data: {
                        orderId:
                          order.id,
                        saleId:
                          sale.id,
                        affiliateId,
                        amount,
                        status:
                          'PENDING',
                        availableAt:
                          commissionAvailableAt(),
                      },
                    });
                  }
                }
              }

              if (!existingSale && saleSplit.platformFee > 0) {
                await tx.financialEntry.create({
                  data: {
                    paymentId: payment.id,
                    orderId: order.id,
                    type: 'FEE',
                    amount: saleSplit.platformFee,
                    description: 'Taxa da plataforma TZ Store',
                  },
                });
              }
              if (!existingSale && order.couponId) {
                await tx.coupon.update({
                  where: { id: order.couponId },
                  data: { usedCount: { increment: 1 } },
                });
              }
              if (!existingSale) {
                newSaleEmailRef.current = { orderId: order.id, producerId: product.producerId, productName: product.name, amount: order.total };
                await this.notifications.notify(tx, {
                  userId: product.producerId,
                  type: 'sale.created',
                  title: 'Nova venda',
                  message: `Você vendeu "${product.name}" por ${brl(order.total)}.`,
                  link: '/producer/orders',
                  metadata: { saleId: sale.id, orderId: order.id, amount: order.total },
                });
              }

              // Cria se não existir; nunca reativa acesso revogado/
              // expirado num webhook repetido ou tardio.
              const existingAccess = await tx.access.findUnique({
                where: { orderId: order.id },
                select: { id: true },
              });
              if (!existingAccess) {
                const byCustomer = await tx.access.findUnique({
                  where: {
                    customerId_productId: {
                      customerId: order.customerId,
                      productId: order.productId,
                    },
                  },
                  select: { id: true },
                });
                if (!byCustomer) {
                  await tx.access.create({
                    data: {
                      orderId: order.id,
                      customerId: order.customerId,
                      productId: order.productId,
                    },
                  });
                }
              }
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
                where: {
                  orderId:
                    payment.orderId,
                },
                data: {
                  status:
                    'REVOKED',
                },
              });

              await this.cancelCommissionForOrder(
                tx,
                payment.orderId,
              );
              await this.reversePlatformFee(tx, payment.orderId, payment.id);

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
                where: {
                  orderId:
                    payment.orderId,
                },
                data: {
                  status:
                    'REVOKED',
                },
              });
            await this.cancelCommissionForOrder(tx, payment.orderId);
            await this.reversePlatformFee(tx, payment.orderId, payment.id);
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
            }

            await tx.webhookEvent.update({
              where: {
                id: event.id,
              },
              data: {
                status:
                  'PROCESSED',
                processedAt:
                  new Date(),
              },
            });
          },
        );
        const newSaleEmail = newSaleEmailRef.current;
        if (newSaleEmail) {
          // E-mail de venda nova ao produtor, fora da transação e só
          // na criação da venda (webhook repetido não duplica).
          const producer = await this.prisma.user.findUnique({
            where: { id: newSaleEmail.producerId },
            select: { email: true, deletedAt: true, status: true },
          });
          if (producer && !producer.deletedAt && producer.status === 'ACTIVE') {
            await this.mail.sendNewSale(producer.email, newSaleEmail.productName, brl(newSaleEmail.amount), `new-sale:${newSaleEmail.orderId}`);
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

  async refundPayment(
    paymentId: string,
    amount?: number,
    reason?: string,
    requestedByUserId?: string,
  ) {
    void requestedByUserId;

    const payment =
      await this.prisma.payment.findUnique({
        where: { id: paymentId },
      });

    if (!payment) {
      throw new BadRequestException(
        'Pagamento não encontrado.',
      );
    }

    if (!payment.providerPaymentId) {
      throw new BadRequestException(
        'Pagamento sem ID externo.',
      );
    }

    const provider = this.provider();

    const result =
      await provider.refundPayment?.(
        payment.providerPaymentId,
        amount,
      );

    if (!result) {
      throw new BadRequestException(
        'Provider não suporta reembolso.',
      );
    }

    return this.prisma.$transaction(
      async (tx) => {
        const refund =
          await tx.refund.create({
            data: {
              paymentId,
              amount:
                amount ?? payment.amount,
              reason,
              providerRefundId:
                result.id,
              status:
                'REFUNDED',
            },
          });

        await tx.payment.update({
          where: {
            id: paymentId,
          },
          data: {
            status:
              PaymentStatus.REFUNDED,
          },
        });

        await tx.order.update({
          where: {
            id: payment.orderId,
          },
          data: {
            status:
              OrderStatus.REFUNDED,
          },
        });

        await tx.access.updateMany({
          where: {
            orderId:
              payment.orderId,
          },
          data: {
            status:
              'REVOKED',
          },
        });

        await this.cancelCommissionForOrder(tx, payment.orderId);

        await tx.financialEntry.create({
          data: {
            paymentId,
            orderId:
              payment.orderId,
            type:
              'REFUND',
            amount: -(
              amount ??
              payment.amount
            ),
          },
        });

        await this.reversePlatformFee(
          tx,
          payment.orderId,
          paymentId,
          amount ?? payment.amount,
        );

        return refund;
      },
    );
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