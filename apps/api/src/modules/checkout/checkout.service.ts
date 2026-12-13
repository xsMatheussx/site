import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { DeliveryService } from '../delivery/delivery.service';
import { CouponsService } from '../coupons/coupons.service';
import { commissionAvailableAt } from '../../common/commission';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService, brl } from '../notifications/notifications.service';
import { EngagementService } from '../engagement/engagement.service';
import { MailService } from '../mail/mail.service';
import { ForbiddenException } from '@nestjs/common';
import { checkoutTokenFor, isValidCheckoutToken } from '../../common/checkout-token';
import { INVALID_DOCUMENT_MESSAGE, parseDocument } from '../../common/document';
import { calculateSaleSplit, platformFeeConfig } from '../../common/platform-fee';

@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly delivery: DeliveryService,
    private readonly coupons: CouponsService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly engagement: EngagementService,
    private readonly mail: MailService,
  ) {}

  async quote(slug: string, couponCode?: string) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: {
        offers: {
          where: { status: 'ACTIVE' },
          orderBy: { price: 'asc' },
        },
        producer: { select: { id: true, name: true, profile: { select: { name: true } } } },
      },
    });

    if (!product || product.status !== 'PUBLISHED') {
      throw new NotFoundException('Produto não encontrado.');
    }

    const now = new Date();

    const offer = product.offers.find(
      (item) =>
        (!item.startsAt || item.startsAt <= now) &&
        (!item.endsAt || item.endsAt >= now),
    );

    if (!offer) {
      throw new BadRequestException('Produto sem oferta ativa.');
    }

    let coupon: { code: string; percentOff: number } | null = null;
    let discount = 0;
    if (couponCode) {
      const validated = await this.coupons.validateForCheckout(product.id, couponCode, offer.price);
      coupon = { code: validated.coupon.code, percentOff: validated.coupon.percentOff };
      discount = validated.discount;
    }

    const total = offer.price - discount;
    return {
      coupon,
      subtotal: offer.price,
      discount,
      total,
      // A taxa da plataforma sai do produtor, nunca é somada aqui:
      // o comprador paga exatamente `total`.
      minOrderTotal: platformFeeConfig().minOrderTotalCents,
      product: {
        id: product.id,
        name: product.name,
        slug: product.slug,
        description: product.description,
        coverUrl: product.coverUrl,
        rating: await this.engagement.ratingSummary(product.id),
        producer: {
          id: product.producer.id,
          name: product.producer.profile?.name?.trim() || product.producer.name,
        },
      },
      offer,
    };
  }

  async create(
    userId: string | undefined,
    body: any,
  ) {
    if (!(await this.settings.isEnabled('checkoutEnabled'))) {
      throw new ForbiddenException('O checkout está temporariamente fechado.');
    }
    const quote = await this.quote(body.slug, body.couponCode);

    // CPF/CNPJ válido é obrigatório na compra (nota, antifraude e
    // exigência do gateway). Comprador logado pode reaproveitar o
    // documento já salvo numa compra anterior.
    const informedDocument = body.document ? parseDocument(body.document) : null;
    if (body.document && !informedDocument) {
      throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
    }
    if (quote.total < platformFeeConfig().minOrderTotalCents) {
      throw new BadRequestException(
        'O valor mínimo de compra é R$ 5,00. Ajuste o cupom ou escolha outra oferta.',
      );
    }

    let customer = userId
      ? await this.prisma.customer.findFirst({
          where: { userId },
        })
      : null;

    // Comprador logado que já comprou como convidado: reaproveita o
    // customer e vincula, para a compra aparecer na biblioteca.
    // Só se o e-mail DA CONTA estiver verificado e for o mesmo da
    // compra de convidado — nunca pelo e-mail arbitrário do body,
    // senão daria para herdar a biblioteca de outra pessoa.
    if (!customer && userId) {
      const account = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, emailVerifiedAt: true },
      });
      const guest = account?.emailVerifiedAt
        ? await this.prisma.customer.findFirst({
            where: { email: account.email, userId: null },
          })
        : null;
      if (guest) {
        customer = await this.prisma.customer.update({
          where: { id: guest.id },
          data: { userId },
        });
      }
    }

    if (!customer) {
      if (!informedDocument) {
        throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
      }
      customer = await this.prisma.customer.create({
        data: {
          userId,
          name: body.name,
          email: body.email,
          document: informedDocument.digits,
        },
      });
    } else if (informedDocument && customer.document !== informedDocument.digits) {
      customer = await this.prisma.customer.update({
        where: { id: customer.id },
        data: { document: informedDocument.digits },
      });
    } else if (!parseDocument(customer.document)) {
      throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
    }

    const link = body.affiliateCode
      ? await this.prisma.affiliateLink.findUnique({
          where: { code: body.affiliateCode },
          include: { affiliate: { select: { id: true, userId: true, status: true } } },
        })
      : null;

    if (body.affiliateCode) {
      // Escopo do link: precisa ser deste produto, estar ativo, com
      // programa habilitado e afiliado ativo — e nunca autoafiliação
      // (comprador ou produtor usando o próprio link).
      const program = link
        ? await this.prisma.affiliateProgram.findUnique({
            where: { productId: quote.product.id },
            select: { enabled: true, active: true },
          })
        : null;
      const producer = await this.prisma.product.findUnique({
        where: { id: quote.product.id },
        select: { producerId: true },
      });
      const invalid =
        !link ||
        link.status !== 'ACTIVE' ||
        link.productId !== quote.product.id ||
        link.affiliate.status !== 'ACTIVE' ||
        !program?.enabled ||
        !program?.active ||
        (userId && link.affiliate.userId === userId) ||
        link.affiliate.userId === producer?.producerId;
      if (invalid) {
        throw new BadRequestException('Link de afiliado inválido.');
      }
    }

    // Pedido na transação; cupom só é consumido no pagamento.
    // A comissão do afiliado incide sobre order.total (valor final
    // já com desconto) no confirm().
    const order = await this.prisma.$transaction(async (tx) => {
      let couponId: string | undefined;
      if (quote.coupon) {
        // Lock da linha do cupom: serializa criações simultâneas.
        const rows = await tx.$queryRaw<Array<{ id: string; active: boolean; maxUses: number | null; usedCount: number }>>`
          SELECT id, active, "maxUses", "usedCount" FROM "Coupon"
          WHERE "productId" = ${quote.product.id} AND code = ${quote.coupon.code}
          FOR UPDATE`;
        const coupon = rows[0];
        if (!coupon || !coupon.active) throw new BadRequestException('Cupom inválido.');
        if (coupon.maxUses !== null) {
          // Reserva temporária: pedidos aguardando pagamento (últimos
          // 30 min) contam contra o limite, mas NÃO consomem o cupom
          // — pedido abandonado libera a vaga e usedCount só sobe na
          // venda confirmada (confirm/webhook).
          const reserved = await tx.order.count({
            where: {
              couponId: coupon.id,
              status: { in: [OrderStatus.PENDING, OrderStatus.AWAITING_PAYMENT] },
              createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) },
            },
          });
          if (coupon.usedCount + reserved >= coupon.maxUses) {
            throw new BadRequestException('Cupom inválido.');
          }
        }
        couponId = coupon.id;
      }
      return tx.order.create({
        data: {
          customerId: customer.id,
          productId: quote.product.id,
          offerId: quote.offer.id,
          affiliateLinkId: link?.id,
          couponId,
          couponCode: quote.coupon?.code,
          amount: quote.total,
          subtotal: quote.subtotal,
          discount: quote.discount,
          total: quote.total,
          status: OrderStatus.AWAITING_PAYMENT,
        },
      });
    });

    const method =
      (body.method || 'pix')
        .toString()
        .toLowerCase() === 'credit_card'
        ? 'credit_card'
        : 'pix';

    const payment = await this.payments.createForOrder(
      order.id,
      method,
      body.cardToken,
      body.billingAddress,
    );

    return {
      orderId: order.id,
      checkoutToken: checkoutTokenFor(order.id),
      subtotal: order.subtotal,
      discount: order.discount,
      total: order.total,
      couponCode: order.couponCode,
      payment,
    };
  }

  async confirm(orderId: string, proof: { userId?: string; checkoutToken?: string } = {}) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payment: true,
        customer: true,
        product: true,
        affiliateLink: {
          include: {
            affiliate: {
              include: {
                user: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(
        'Pedido não encontrado.',
      );
    }

    // Prova de posse do pedido: dono logado ou checkoutToken da
    // criação. orderId sozinho (conhecido por afiliado/produtor)
    // não libera acesso nem reconfirma pagamento.
    const ownsOrder = Boolean(proof.userId && order.customer.userId === proof.userId);
    if (!ownsOrder && !isValidCheckoutToken(orderId, proof.checkoutToken)) {
      throw new ForbiddenException('Não foi possível confirmar este pedido.');
    }

    if (!order.payment) {
      throw new BadRequestException(
        'Pagamento inexistente.',
      );
    }

    const paid = await this.payments.confirm(
      order.payment.id,
    );

    const { sale, saleCreated } = await this.prisma.$transaction(
      async (tx) => {
        const existing = await tx.sale.findUnique({
          where: { orderId },
        });

        if (existing) {
          return { sale: existing, saleCreated: false };
        }

        const affiliateId =
          order.affiliateLink?.affiliateId;

        // Revalida no pagamento: programa desligado/inativo ou
        // link desativado depois da criação não gera comissão.
        const program = affiliateId
          ? await tx.affiliateProgram.findUnique({
              where: { productId: order.productId },
            })
          : null;
        const linkStillValid =
          order.affiliateLink?.status === 'ACTIVE' &&
          order.affiliateLink?.productId === order.productId &&
          order.affiliateLink?.affiliate?.status === 'ACTIVE' &&
          order.affiliateLink?.affiliate?.userId !== order.product.producerId &&
          order.affiliateLink?.affiliate?.userId !== order.customer.userId;
        const commissionProgram =
          program?.enabled && program?.active && linkStillValid ? program : null;

        // Taxa da plataforma sobre o total pago; comissão do
        // afiliado sobre o líquido após a taxa (ver platform-fee.ts).
        const split = calculateSaleSplit(
          order.total,
          order.payment?.method ?? 'pix',
          commissionProgram?.commissionType,
          commissionProgram?.commissionValue,
        );

        const createdSale = await tx.sale.create({
          data: {
            orderId,
            productId: order.productId,
            producerId: order.product.producerId,
            affiliateId,
            affiliateLinkId: order.affiliateLinkId,
            amount: order.total,
            platformFee: split.platformFee,
            producerNet: split.producerNet,
            status: 'APPROVED',
          },
        });

        if (affiliateId && commissionProgram && split.commission > 0) {
          await tx.commission.create({
            data: {
              orderId: order.id,
              saleId: createdSale.id,
              affiliateId,
              amount: split.commission,
              status: 'PENDING',
              availableAt: commissionAvailableAt(),
            },
          });
        }

        // Lançamentos financeiros da venda: taxa da plataforma como
        // receita própria (FEE), para o extrato do admin fechar.
        if (split.platformFee > 0) {
          await tx.financialEntry.create({
            data: {
              paymentId: order.payment?.id,
              orderId: order.id,
              type: 'FEE',
              amount: split.platformFee,
              description: 'Taxa da plataforma TZ Store',
            },
          });
        }

        if (order.couponId) {
          await tx.coupon.update({
            where: { id: order.couponId },
            data: { usedCount: { increment: 1 } },
          });
        }

        await tx.order.update({
          where: { id: orderId },
          data: {
            status: OrderStatus.PAID,
          },
        });

        await this.notifications.notify(tx, {
          userId: order.product.producerId,
          type: 'sale.created',
          title: 'Nova venda',
          message: `Você vendeu "${order.product.name}" por ${brl(order.total)}.`,
          link: '/producer/orders',
          metadata: { saleId: createdSale.id, orderId, amount: order.total },
        });

        return { sale: createdSale, saleCreated: true };
      },
    );

    if (saleCreated) {
      // E-mail de venda nova ao produtor, fora da transação e só na
      // criação da venda (reconfirmar não duplica). SMTP ausente não
      // quebra o checkout: send() registra e devolve false.
      const producer = await this.prisma.user.findUnique({
        where: { id: order.product.producerId },
        select: { email: true, deletedAt: true, status: true },
      });
      if (producer && !producer.deletedAt && producer.status === 'ACTIVE') {
        await this.mail.sendNewSale(producer.email, order.product.name, brl(order.total), `new-sale:${orderId}`);
      }
    }

    const access = await this.delivery.grant(
      orderId,
    );

    return {
      paid,
      sale,
      accessId: access.access.id,
      // Token só é devolvido quando acabou de ser emitido; em
      // reconfirmação o comprador usa a biblioteca/link original.
      accessToken: access.accessToken,
      accessUrl: access.accessToken
        ? `/access?token=${encodeURIComponent(access.accessToken)}`
        : null,
    };
  }
}