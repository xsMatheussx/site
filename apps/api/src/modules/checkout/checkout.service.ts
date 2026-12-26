import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, ProductType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { DeliveryService } from '../delivery/delivery.service';
import { CouponsService } from '../coupons/coupons.service';
import { SettingsService } from '../settings/settings.service';
import { brl } from '../notifications/notifications.service';
import { EngagementService } from '../engagement/engagement.service';
import { MailService } from '../mail/mail.service';
import { checkoutTokenFor, isValidCheckoutToken } from '../../common/checkout-token';
import { INVALID_DOCUMENT_MESSAGE, parseDocument } from '../../common/document';
import { platformFeeConfig } from '../../common/platform-fee';
import { BillingService } from '../billing/billing.service';
import { KeysService } from '../keys/keys.service';
import { maskGameKey, platformLabel } from '../../common/game-key-crypto';

type CartInput = {
  slug: string;
  quantity?: number;
  couponCode?: string;
  affiliateCode?: string;
};

type QuotedItem = {
  slug: string;
  product: any;
  offer: any;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  discount: number;
  total: number;
  coupon: { id: string; code: string; percentOff: number } | null;
  affiliateLinkId: string | null;
  isBump: boolean;
  bumpForSlug: string | null;
};

/**
 * Checkout multi-item + order bump.
 *
 * - Carrinho multi-produtor suportado: cada item carrega produtor,
 *   organização, afiliado e cupom próprios; Sale/Commission/split são
 *   por item (ver PaymentsService.finalizePaidOrderInTx).
 * - Quantidade: keys aceitam quantidade (uma unidade por quantidade,
 *   reserva atômica); produto de acesso (arquivo/curso/comunidade)
 *   quantidade é sempre 1 — acesso duplicado não faz sentido.
 * - Cupom é por item (cupom pertence ao produto). Combo: carrinho com
 *   todos os itens da mesma organização ganha desconto por volume
 *   (3+ itens 25%, 5+ 35%, 10+ 45%), alocado proporcionalmente.
 * - Order bump: oferta configurada pelo produtor no produto principal;
 *   aceitar adiciona o item bump com desconto, recusar não muda nada.
 * - Idempotência: idempotencyKey repetida devolve o pedido existente
 *   sem reservar keys nem cobrar de novo.
 */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentsService,
    private readonly delivery: DeliveryService,
    private readonly coupons: CouponsService,
    private readonly settings: SettingsService,
    private readonly engagement: EngagementService,
    private readonly mail: MailService,
    private readonly billing: BillingService,
    private readonly keys: KeysService,
  ) {}

  private activeOffer(product: any) {
    const now = new Date();
    return product.offers.find(
      (item: any) =>
        item.status === 'ACTIVE' &&
        (!item.startsAt || item.startsAt <= now) &&
        (!item.endsAt || item.endsAt >= now),
    );
  }

  private async loadProduct(slug: string) {
    const product = await this.prisma.product.findUnique({
      where: { slug },
      include: {
        offers: { where: { status: 'ACTIVE' }, orderBy: { price: 'asc' } },
        producer: {
          select: { id: true, name: true, profile: { select: { name: true } } },
        },
      },
    });
    if (!product || product.status !== 'PUBLISHED') {
      throw new NotFoundException('Produto não encontrado.');
    }
    const offer = this.activeOffer(product);
    if (!offer) throw new BadRequestException('Produto sem oferta ativa.');
    return { product, offer };
  }

  /** Oferta de bump ativa do produto, já com preço final calculado. */
  async orderBumpFor(productId: string, excludeSlugs: string[] = []) {
    const bump = await this.prisma.orderBump.findUnique({
      where: { productId },
      include: {
        bumpProduct: {
          include: {
            offers: { where: { status: 'ACTIVE' }, orderBy: { price: 'asc' } },
          },
        },
      },
    });
    if (!bump || !bump.active) return null;
    const target = bump.bumpProduct;
    if (target.status !== 'PUBLISHED' || excludeSlugs.includes(target.slug)) return null;
    const offer = this.activeOffer(target);
    if (!offer) return null;
    const bumpPrice = Math.max(
      1,
      offer.price - Math.floor((offer.price * bump.discountPercent) / 100),
    );
    return {
      id: bump.id,
      product: {
        id: target.id,
        name: target.name,
        slug: target.slug,
        coverUrl: target.coverUrl,
        type: target.type,
        platform: target.platform,
        keyAvailability: await this.keys.publicAvailability(target),
      },
      offerPrice: offer.price,
      discountPercent: bump.discountPercent,
      bumpPrice,
    };
  }

  async quote(slug: string, couponCode?: string) {
    const { product, offer } = await this.loadProduct(slug);
    let coupon: { code: string; percentOff: number } | null = null;
    let discount = 0;
    if (couponCode) {
      const validated = await this.coupons.validateForCheckout(product.id, couponCode, offer.price);
      coupon = { code: validated.coupon.code, percentOff: validated.coupon.percentOff };
      discount = validated.discount;
    }
    return {
      coupon,
      subtotal: offer.price,
      discount,
      total: offer.price - discount,
      minOrderTotal: platformFeeConfig().minOrderTotalCents,
      product: {
        id: product.id,
        name: product.name,
        slug: product.slug,
        description: product.description,
        coverUrl: product.coverUrl,
        type: product.type,
        platform: product.platform,
        keyAvailability: await this.keys.publicAvailability(product),
        rating: await this.engagement.ratingSummary(product.id),
        producer: {
          id: product.producer.id,
          name: product.producer.profile?.name?.trim() || product.producer.name,
        },
      },
      offer,
      orderBump: await this.orderBumpFor(product.id, [product.slug]),
    };
  }

  private normalizeCart(body: any): CartInput[] {
    const raw: CartInput[] = Array.isArray(body?.items)
      ? body.items
      : body?.slug
        ? [
            {
              slug: body.slug,
              quantity: body.quantity,
              couponCode: body.couponCode,
              affiliateCode: body.affiliateCode,
            },
          ]
        : [];
    if (raw.length === 0) throw new BadRequestException('Carrinho vazio.');
    if (raw.length > 20) throw new BadRequestException('Carrinho com itens demais.');
    const merged = new Map<string, CartInput>();
    for (const item of raw) {
      if (!item?.slug || typeof item.slug !== 'string') {
        throw new BadRequestException('Item do carrinho inválido.');
      }
      const quantity = Math.floor(Number(item.quantity ?? 1));
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 10) {
        throw new BadRequestException('Quantidade inválida (1 a 10 por item).');
      }
      const existing = merged.get(item.slug);
      if (existing) {
        existing.quantity = Math.min(10, (existing.quantity ?? 1) + quantity);
        existing.couponCode = existing.couponCode ?? item.couponCode;
        existing.affiliateCode = existing.affiliateCode ?? item.affiliateCode;
      } else {
        merged.set(item.slug, { ...item, quantity });
      }
    }
    return [...merged.values()];
  }

  private async quoteItem(
    input: CartInput,
    userId: string | undefined,
    bump?: { discountPercent: number; bumpForSlug: string },
  ): Promise<QuotedItem> {
    const { product, offer } = await this.loadProduct(input.slug);
    const quantity =
      product.type === ProductType.GAME_KEY ? Math.max(1, input.quantity ?? 1) : 1;
    const subtotal = offer.price * quantity;
    let discount = 0;
    let coupon: QuotedItem['coupon'] = null;
    if (bump) {
      discount = Math.floor((subtotal * bump.discountPercent) / 100);
    } else if (input.couponCode) {
      const validated = await this.coupons.validateForCheckout(product.id, input.couponCode, subtotal);
      coupon = {
        id: validated.coupon.id,
        code: validated.coupon.code,
        percentOff: validated.coupon.percentOff,
      };
      discount = validated.discount;
    }

    let affiliateLinkId: string | null = null;
    if (input.affiliateCode && !bump) {
      const link = await this.prisma.affiliateLink.findUnique({
        where: { code: input.affiliateCode },
        include: { affiliate: { select: { id: true, userId: true, status: true } } },
      });
      const program = link
        ? await this.prisma.affiliateProgram.findUnique({
            where: { productId: product.id },
            select: { enabled: true, active: true },
          })
        : null;
      const invalid =
        !link ||
        link.status !== 'ACTIVE' ||
        link.productId !== product.id ||
        link.affiliate.status !== 'ACTIVE' ||
        !program?.enabled ||
        !program?.active ||
        (userId && link.affiliate.userId === userId) ||
        link.affiliate.userId === product.producerId;
      if (invalid) throw new BadRequestException('Link de afiliado inválido.');
      affiliateLinkId = link.id;
    }

    return {
      slug: product.slug,
      product,
      offer,
      quantity,
      unitPrice: offer.price,
      subtotal,
      discount,
      total: subtotal - discount,
      coupon,
      affiliateLinkId,
      isBump: Boolean(bump),
      bumpForSlug: bump?.bumpForSlug ?? null,
    };
  }

  /** Combo por volume, só quando todos os itens são da mesma org. */
  private applyCombo(items: QuotedItem[]) {
    const regular = items.filter((item) => !item.isBump);
    const orgs = new Set(regular.map((item) => item.product.organizationId));
    const units = regular.reduce((sum, item) => sum + item.quantity, 0);
    const percent = units >= 10 ? 45 : units >= 5 ? 35 : units >= 3 ? 25 : 0;
    if (!percent || orgs.size !== 1 || regular.length < 2) return 0;
    const base = regular.reduce((sum, item) => sum + item.total, 0);
    const comboDiscount = Math.floor((base * percent) / 100);
    let allocated = 0;
    regular.forEach((item, index) => {
      const share =
        index === regular.length - 1
          ? comboDiscount - allocated
          : Math.floor((comboDiscount * item.total) / base);
      allocated += share;
      item.discount += share;
      item.total -= share;
    });
    return comboDiscount;
  }

  async quoteCart(body: any, userId?: string) {
    const { _quoted, ...publicQuote } = await this.buildCart(body, userId);
    void _quoted;
    return publicQuote;
  }

  private async buildCart(body: any, userId?: string) {
    const inputs = this.normalizeCart(body);
    const items: QuotedItem[] = [];
    for (const input of inputs) items.push(await this.quoteItem(input, userId));

    let orderBump: any = null;
    const slugs = items.map((item) => item.slug);
    for (const item of items) {
      const bump = await this.orderBumpFor(item.product.id, slugs);
      if (bump) {
        orderBump = { ...bump, forSlug: item.slug };
        break;
      }
    }

    if (body?.acceptBumpForSlug) {
      const source = items.find((item) => item.slug === body.acceptBumpForSlug);
      const bump = source
        ? await this.orderBumpFor(source.product.id, slugs)
        : null;
      if (!source || !bump) {
        throw new BadRequestException('Oferta adicional indisponível.');
      }
      items.push(
        await this.quoteItem(
          { slug: bump.product.slug, quantity: 1 },
          userId,
          { discountPercent: bump.discountPercent, bumpForSlug: source.slug },
        ),
      );
      orderBump = null;
    }

    const comboDiscount = this.applyCombo(items);
    const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
    const discount = items.reduce((sum, item) => sum + item.discount, 0);
    return {
      items: await Promise.all(
        items.map(async (item) => ({
          slug: item.slug,
          product: {
            id: item.product.id,
            name: item.product.name,
            slug: item.product.slug,
            coverUrl: item.product.coverUrl,
            type: item.product.type,
            platform: item.product.platform,
            keyAvailability: await this.keys.publicAvailability(item.product),
          },
          offer: item.offer,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          subtotal: item.subtotal,
          discount: item.discount,
          total: item.total,
          coupon: item.coupon
            ? { code: item.coupon.code, percentOff: item.coupon.percentOff }
            : null,
          isBump: item.isBump,
          bumpForSlug: item.bumpForSlug,
        })),
      ),
      subtotal,
      discount,
      comboDiscount,
      total: subtotal - discount,
      minOrderTotal: platformFeeConfig().minOrderTotalCents,
      orderBump,
      _quoted: items,
    };
  }

  private async resolveCustomer(userId: string | undefined, body: any) {
    const informedDocument = body.document ? parseDocument(body.document) : null;
    if (body.document && !informedDocument) {
      throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
    }
    let customer = userId
      ? await this.prisma.customer.findFirst({ where: { userId } })
      : null;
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
      if (!informedDocument) throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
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
    return customer;
  }

  async create(userId: string | undefined, body: any) {
    if (!(await this.settings.isEnabled('checkoutEnabled'))) {
      throw new ForbiddenException('O checkout está temporariamente fechado.');
    }

    const idempotencyKey =
      typeof body?.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim().slice(0, 128)
        : null;
    if (idempotencyKey) {
      const existing = await this.prisma.order.findUnique({
        where: { idempotencyKey },
        include: { items: { include: { product: { select: { name: true, slug: true } } } }, payment: true },
      });
      if (existing) return this.orderResponse(existing, existing.payment);
    }

    const quoted = await this.buildCart(body, userId);
    const items: QuotedItem[] = quoted._quoted;
    if (quoted.total < platformFeeConfig().minOrderTotalCents) {
      throw new BadRequestException(
        'O valor mínimo de compra é R$ 5,00. Ajuste o cupom ou escolha outra oferta.',
      );
    }
    const customer = await this.resolveCustomer(userId, body);

    // Limite de vendas/mês por organização, contando os itens dela.
    const perOrg = new Map<string, number>();
    for (const item of items) {
      perOrg.set(
        item.product.organizationId,
        (perOrg.get(item.product.organizationId) ?? 0) + 1,
      );
    }
    for (const [organizationId, count] of perOrg) {
      await this.billing.assertSalesLimit(organizationId, count);
    }

    const order = await this.prisma.$transaction(async (tx) => {
      // Cupons: lock + reserva temporária contra maxUses, por item.
      for (const item of items) {
        if (!item.coupon) continue;
        const rows = await tx.$queryRaw<
          Array<{ id: string; active: boolean; maxUses: number | null; usedCount: number }>
        >`
          SELECT id, active, "maxUses", "usedCount" FROM "Coupon"
          WHERE id = ${item.coupon.id}
          FOR UPDATE`;
        const coupon = rows[0];
        if (!coupon || !coupon.active) throw new BadRequestException('Cupom inválido.');
        if (coupon.maxUses !== null) {
          const reserved = await tx.orderItem.count({
            where: {
              couponId: coupon.id,
              status: 'PENDING',
              createdAt: { gt: new Date(Date.now() - 30 * 60 * 1000) },
            },
          });
          if (coupon.usedCount + reserved >= coupon.maxUses) {
            throw new BadRequestException('Cupom inválido.');
          }
        }
      }

      const first = items[0];
      const createdOrder = await tx.order.create({
        data: {
          customerId: customer.id,
          productId: first.product.id,
          offerId: first.offer.id,
          affiliateLinkId: first.affiliateLinkId,
          couponId: first.coupon?.id ?? null,
          couponCode: first.coupon?.code ?? null,
          amount: quoted.total,
          subtotal: quoted.subtotal,
          discount: quoted.discount,
          total: quoted.total,
          idempotencyKey,
          status: OrderStatus.AWAITING_PAYMENT,
        },
      });

      const createdItems: any[] = [];
      for (const item of items) {
        const bumpFor = item.bumpForSlug
          ? createdItems.find((created) => created.slug === item.bumpForSlug)
          : null;
        const created = await tx.orderItem.create({
          data: {
            orderId: createdOrder.id,
            productId: item.product.id,
            offerId: item.offer.id,
            producerId: item.product.producerId,
            organizationId: item.product.organizationId,
            affiliateLinkId: item.affiliateLinkId,
            couponId: item.coupon?.id ?? null,
            couponCode: item.coupon?.code ?? null,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            subtotal: item.subtotal,
            discount: item.discount,
            total: item.total,
            isBump: item.isBump,
            bumpForItemId: bumpFor?.id ?? null,
          },
        });
        createdItems.push({ ...created, slug: item.slug });
        // Reserva atômica de todas as keys do item; sem estoque para
        // qualquer item, o pedido inteiro volta atrás.
        await this.keys.reserveInTx(
          tx,
          {
            id: item.product.id,
            name: item.product.name,
            type: item.product.type,
            platform: item.product.platform,
            producerId: item.product.producerId,
            organizationId: item.product.organizationId,
            lowStockThreshold: item.product.lowStockThreshold,
          },
          createdOrder.id,
          created.id,
          item.quantity,
        );
      }
      return { ...createdOrder, items: createdItems };
    }, { timeout: 30000, maxWait: 10000 });

    const method =
      (body.method || 'pix').toString().toLowerCase() === 'credit_card'
        ? 'credit_card'
        : 'pix';
    let payment;
    try {
      payment = await this.payments.createForOrder(
        order.id,
        method,
        body.cardToken,
        body.billingAddress,
      );
    } catch (error) {
      await this.prisma
        .$transaction(async (tx) => {
          await this.keys.releaseForOrderInTx(tx, order.id);
          await tx.orderItem.updateMany({
            where: { orderId: order.id },
            data: { status: 'CANCELED' },
          });
          await tx.order.update({
            where: { id: order.id },
            data: { status: OrderStatus.CANCELED },
          });
        })
        .catch(() => undefined);
      throw error;
    }
    const full = await this.prisma.order.findUnique({
      where: { id: order.id },
      include: { items: { include: { product: { select: { name: true, slug: true } } } } },
    });
    return this.orderResponse(full, payment);
  }

  private orderResponse(order: any, payment: any) {
    return {
      orderId: order.id,
      checkoutToken: checkoutTokenFor(order.id),
      subtotal: order.subtotal,
      discount: order.discount,
      total: order.total,
      couponCode: order.couponCode,
      items: (order.items ?? []).map((item: any) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product?.name ?? null,
        slug: item.product?.slug ?? item.slug ?? null,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        subtotal: item.subtotal,
        discount: item.discount,
        total: item.total,
        isBump: item.isBump,
        status: item.status,
      })),
      payment,
    };
  }

  async confirm(orderId: string, proof: { userId?: string; checkoutToken?: string } = {}) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { payment: true, customer: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const ownsOrder = Boolean(proof.userId && order.customer.userId === proof.userId);
    if (!ownsOrder && !isValidCheckoutToken(orderId, proof.checkoutToken)) {
      throw new ForbiddenException('Não foi possível confirmar este pedido.');
    }
    if (!order.payment) throw new BadRequestException('Pagamento inexistente.');

    const paid = await this.payments.confirm(order.payment.id);
    const finalized = await this.prisma.$transaction(
      (tx) =>
        this.payments.finalizePaidOrderInTx(tx, orderId, order.payment?.method ?? 'pix'),
      { timeout: 30000, maxWait: 10000 },
    );

    for (const { sale, item } of finalized.newSales) {
      const producer = await this.prisma.user.findUnique({
        where: { id: item.producerId },
        select: { email: true, deletedAt: true, status: true },
      });
      if (producer && !producer.deletedAt && producer.status === 'ACTIVE') {
        await this.mail.sendNewSale(
          producer.email,
          item.product.name,
          brl(item.total),
          `new-sale:${orderId}:${item.id ?? 'legacy'}`,
        );
      }
      void sale;
    }
    if (finalized.keyDeliveries.some((d) => d.created)) {
      await this.keys.sendDeliveryEmail(orderId).catch(() => false);
    }

    // Acesso com token por item (biblioteca continua por produto).
    const accessByItem = new Map<string, { access: any; accessToken: string | null }>();
    for (const item of finalized.items) {
      if (!item.id) continue;
      accessByItem.set(
        item.id,
        await this.delivery.grantForItem(orderId, item.id, order.customerId, item.productId),
      );
    }
    const firstAccess = [...accessByItem.values()][0] ?? (await this.delivery.grant(orderId));

    const deliveries = await this.prisma.keyDelivery.findMany({
      where: { orderId },
      include: { keyUnit: { select: { keyLast4: true } } },
      orderBy: { createdAt: 'asc' },
    });

    const items = finalized.items.map((item: any) => ({
      id: item.id,
      productId: item.productId,
      productName: item.product.name,
      slug: item.product.slug,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      discount: item.discount,
      total: item.total,
      isBump: item.isBump,
      status: 'PAID',
      accessId: item.id ? (accessByItem.get(item.id)?.access.id ?? null) : null,
      keyDeliveries: deliveries
        .filter((delivery) => delivery.orderItemId === item.id)
        .map((delivery) => ({
          id: delivery.id,
          platform: delivery.platform,
          platformLabel: platformLabel(delivery.platform),
          maskedKey: maskGameKey(delivery.keyUnit.keyLast4),
          libraryUrl: '/account',
        })),
    }));

    return {
      paid,
      sale: finalized.sales[0] ?? null,
      sales: finalized.sales,
      items,
      accessId: firstAccess.access.id,
      accessToken: firstAccess.accessToken,
      accessUrl: firstAccess.accessToken
        ? `/access?token=${encodeURIComponent(firstAccess.accessToken)}`
        : null,
      keyDelivery: items.flatMap((item: any) => item.keyDeliveries)[0] ?? null,
    };
  }
}
