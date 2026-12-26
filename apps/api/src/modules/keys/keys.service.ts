import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  GamePlatform,
  KeyReservationStatus,
  KeyUnitStatus,
  OrganizationRole,
  ProductType,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { paginate } from '../../common/pagination';
import {
  activationInstructions,
  decryptGameKey,
  encryptGameKey,
  hashGameKey,
  isPlausibleGameKey,
  maskGameKey,
  normalizeGameKey,
  platformLabel,
} from '../../common/game-key-crypto';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { JobsService } from '../jobs/jobs.service';
import { WebhooksService } from '../integrations/webhooks.service';

export const KEY_RESERVATION_EXPIRY_JOB = 'keys.release-expired-reservations';
import { ImportKeysDto, ListKeysQueryDto } from './dto/keys.dto';

const ROLE_RANK: Record<OrganizationRole, number> = {
  MEMBER: 1,
  ADMIN: 2,
  OWNER: 3,
};

type ProductRef = {
  id: string;
  name: string;
  type: ProductType;
  platform: GamePlatform | null;
  producerId: string;
  organizationId: string;
  lowStockThreshold: number;
};

function reservationMinutes(): number {
  const value = Number(process.env.KEY_RESERVATION_MINUTES ?? 30);
  return Number.isFinite(value) && value > 0 ? value : 30;
}

/**
 * Inventário e entrega de keys de jogos.
 *
 * Regras que não podem quebrar:
 * - key em claro nunca é gravada, logada ou devolvida em listagem;
 *   só o reveal do comprador dono decifra, com auditoria.
 * - compra de GAME_KEY sem estoque é bloqueada e a reserva usa
 *   SELECT ... FOR UPDATE SKIP LOCKED: concorrência não vende a
 *   mesma key duas vezes nem vende além do estoque.
 * - entrega só na confirmação de pagamento no backend (checkout
 *   confirm ou webhook), exatamente uma key por pedido, idempotente.
 * - key entregue nunca volta ao estoque: reembolso/chargeback marca
 *   REVOKED/CHARGEBACK. Reserva não entregue é liberada.
 */
@Injectable()
export class KeysService implements OnModuleInit {
  private readonly logger = new Logger(KeysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly jobs?: JobsService,
    @Optional() private readonly outgoingWebhooks?: WebhooksService,
  ) {}

  onModuleInit() {
    if (!this.jobs) {
      this.logger.error(
        'JobsService indisponível (JobsModule fora do AppModule?); liberação periódica de reservas de keys desligada.',
      );
      return;
    }
    this.jobs.registerHandler(KEY_RESERVATION_EXPIRY_JOB, async () => {
      await this.releaseExpiredReservations();
    });
    const interval = Number(process.env.KEY_JOB_INTERVAL_MS ?? 60000);
    if (!Number.isFinite(interval) || interval <= 0) return;
    this.jobs.scheduleRepeatable(KEY_RESERVATION_EXPIRY_JOB, interval);
  }

  // ------------------------------------------------------------------
  // Tenant / acesso ao produto
  // ------------------------------------------------------------------

  /**
   * Acesso ao estoque do produto: dono, admin da plataforma ou membro
   * do tenant (MEMBER lê, ADMIN/OWNER escreve). Fora do tenant é 404,
   * para não confirmar a existência do produto/estoque.
   */
  private async requireProduct(
    userId: string,
    roles: UserRole[],
    productId: string,
    write: boolean,
  ): Promise<ProductRef> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true, name: true, type: true, platform: true,
        producerId: true, organizationId: true, lowStockThreshold: true,
      },
    });
    if (!product) throw new NotFoundException('Produto não encontrado.');
    if (product.producerId === userId || roles.includes(UserRole.ADMIN)) return product;
    const membership = await this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId: product.organizationId, userId } },
    });
    if (!membership) throw new NotFoundException('Produto não encontrado.');
    if (write && ROLE_RANK[membership.role] < ROLE_RANK[OrganizationRole.ADMIN]) {
      throw new ForbiddenException('Apenas administradores da organização podem alterar o estoque de keys.');
    }
    return product;
  }

  private assertKeyProduct(product: ProductRef) {
    if (product.type !== ProductType.GAME_KEY || !product.platform) {
      throw new BadRequestException(
        'Este produto não é uma key de jogo. Defina o tipo GAME_KEY e a plataforma (Steam ou Microsoft PC) antes de importar keys.',
      );
    }
  }

  // ------------------------------------------------------------------
  // Estoque (produtor/admin)
  // ------------------------------------------------------------------

  async stockSummary(productId: string) {
    const rows = await this.prisma.keyUnit.groupBy({
      by: ['status'],
      where: { productId },
      _count: { _all: true },
    });
    const counts: Record<KeyUnitStatus, number> = {
      AVAILABLE: 0, RESERVED: 0, DELIVERED: 0, REVOKED: 0, CHARGEBACK: 0,
    };
    for (const row of rows) counts[row.status] = row._count._all;
    return counts;
  }

  async stock(userId: string, roles: UserRole[], productId: string) {
    const product = await this.requireProduct(userId, roles, productId, false);
    await this.releaseExpiredReservations();
    const counts = await this.stockSummary(productId);
    return {
      productId,
      type: product.type,
      platform: product.platform,
      platformLabel: product.platform ? platformLabel(product.platform) : null,
      counts,
      available: counts.AVAILABLE,
      lowStockThreshold: product.lowStockThreshold,
      lowStock:
        product.type === ProductType.GAME_KEY &&
        counts.AVAILABLE <= product.lowStockThreshold,
      outOfStock: product.type === ProductType.GAME_KEY && counts.AVAILABLE === 0,
    };
  }

  /** Disponibilidade pública honesta: em estoque/fora, sem contagem. */
  async publicAvailability(product: { id: string; type: ProductType; platform: GamePlatform | null }) {
    if (product.type !== ProductType.GAME_KEY) return null;
    const available = await this.prisma.keyUnit.count({
      where: { productId: product.id, status: KeyUnitStatus.AVAILABLE },
    });
    return {
      platform: product.platform,
      platformLabel: product.platform ? platformLabel(product.platform) : null,
      inStock: available > 0,
    };
  }

  async listUnits(
    userId: string,
    roles: UserRole[],
    productId: string,
    query: ListKeysQueryDto,
  ) {
    await this.requireProduct(userId, roles, productId, false);
    const page = await paginate(
      this.prisma.keyUnit as any,
      {
        where: { productId, ...(query.status ? { status: query.status } : {}) },
        // Nunca ciphertext/hash na listagem: só o rabo mascarado.
        select: {
          id: true, status: true, keyLast4: true, platform: true,
          batchRef: true, supplierRef: true,
          reservedUntil: true, deliveredAt: true, revokedAt: true, createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      },
      query as any,
    );
    return {
      data: page.data.map((unit: any) => ({
        ...unit,
        maskedKey: maskGameKey(unit.keyLast4),
      })),
      meta: page.meta,
    };
  }

  async importKeys(
    userId: string,
    roles: UserRole[],
    productId: string,
    dto: ImportKeysDto,
  ) {
    const product = await this.requireProduct(userId, roles, productId, true);
    this.assertKeyProduct(product);
    const platform = product.platform as GamePlatform;

    const rawItems = dto.keys
      .split(/[\n\r,;]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (rawItems.length === 0) {
      throw new BadRequestException('Nenhuma key informada.');
    }
    if (rawItems.length > 5000) {
      throw new BadRequestException('Importe no máximo 5000 keys por vez.');
    }

    let invalid = 0;
    let duplicatesInBatch = 0;
    const seen = new Set<string>();
    const candidates: { normalized: string; hash: string }[] = [];
    for (const raw of rawItems) {
      const normalized = normalizeGameKey(raw);
      if (!isPlausibleGameKey(platform, normalized)) {
        invalid += 1;
        continue;
      }
      const hash = hashGameKey(normalized);
      if (seen.has(hash)) {
        duplicatesInBatch += 1;
        continue;
      }
      seen.add(hash);
      candidates.push({ normalized, hash });
    }

    const existing = candidates.length
      ? await this.prisma.keyUnit.findMany({
          where: { keyHash: { in: candidates.map((c) => c.hash) } },
          select: { keyHash: true },
        })
      : [];
    const existingHashes = new Set(existing.map((row) => row.keyHash));
    const fresh = candidates.filter((c) => !existingHashes.has(c.hash));
    const duplicatesExisting = candidates.length - fresh.length;

    let imported = 0;
    if (fresh.length) {
      const result = await this.prisma.$transaction(async (tx) => {
        const created = await tx.keyUnit.createMany({
          data: fresh.map((c) => ({
            productId,
            organizationId: product.organizationId,
            platform,
            keyHash: c.hash,
            keyCiphertext: encryptGameKey(c.normalized),
            keyLast4: c.normalized.slice(-4),
            batchRef: dto.batchRef?.trim() || null,
            supplierRef: dto.supplierRef?.trim() || null,
          })),
          skipDuplicates: true,
        });
        await tx.auditLog.create({
          data: {
            userId,
            action: 'keys.imported',
            entity: 'Product',
            entityId: productId,
            // Contagens e referências apenas — nunca valor de key.
            metadata: {
              imported: created.count,
              duplicates: duplicatesInBatch + duplicatesExisting,
              invalid,
              batchRef: dto.batchRef?.trim() || null,
              supplierRef: dto.supplierRef?.trim() || null,
            },
          },
        });
        return created;
      });
      imported = result.count;
    }

    const stock = await this.stock(userId, roles, productId);
    return {
      imported,
      duplicates: duplicatesInBatch + duplicatesExisting,
      duplicatesInBatch,
      duplicatesExisting,
      invalid,
      total: rawItems.length,
      stock,
    };
  }

  async revokeUnit(
    userId: string,
    roles: UserRole[],
    productId: string,
    keyUnitId: string,
  ) {
    await this.requireProduct(userId, roles, productId, true);
    const unit = await this.prisma.keyUnit.findFirst({
      where: { id: keyUnitId, productId },
      select: { id: true, status: true, keyLast4: true },
    });
    if (!unit) throw new NotFoundException('Key não encontrada neste produto.');
    if (unit.status !== KeyUnitStatus.AVAILABLE) {
      throw new BadRequestException(
        'Só é possível revogar key ainda não utilizada (disponível). Key reservada ou entregue não volta ao estoque.',
      );
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.keyUnit.update({
        where: { id: keyUnitId },
        data: { status: KeyUnitStatus.REVOKED, revokedAt: new Date() },
        select: { id: true, status: true, keyLast4: true, revokedAt: true },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'keys.revoked',
          entity: 'KeyUnit',
          entityId: keyUnitId,
          metadata: { productId, keyLast4: unit.keyLast4 },
        },
      });
      return row;
    });
    return { ...updated, maskedKey: maskGameKey(updated.keyLast4) };
  }

  // ------------------------------------------------------------------
  // Reserva / entrega / reembolso (chamados dentro das transações
  // de checkout e pagamentos)
  // ------------------------------------------------------------------

  /**
   * Reserva `quantity` keys para um item do pedido recém-criado, na
   * mesma transação. Sem estoque para todas, lança e o pedido inteiro
   * volta atrás (reserva atômica, sem oversell). Ordena por createdAt
   * com SKIP LOCKED: carrinhos concorrentes não travam um no outro.
   */
  async reserveInTx(
    tx: any,
    product: ProductRef,
    orderId: string,
    orderItemId?: string,
    quantity = 1,
  ) {
    if (product.type !== ProductType.GAME_KEY) return [];
    this.assertKeyProduct(product);
    await this.releaseExpiredReservations(tx);
    const qty = Math.max(1, Math.floor(quantity) || 1);
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "KeyUnit"
      WHERE "productId" = ${product.id} AND status = 'AVAILABLE'
      ORDER BY "createdAt" ASC
      FOR UPDATE SKIP LOCKED
      LIMIT ${qty}`;
    if (rows.length < qty) {
      throw new BadRequestException(
        'Este jogo está sem keys em estoque suficientes no momento. Reduza a quantidade ou tente novamente mais tarde.',
      );
    }
    const expiresAt = new Date(Date.now() + reservationMinutes() * 60000);
    const reservations = [];
    for (const row of rows) {
      await tx.keyUnit.update({
        where: { id: row.id },
        data: {
          status: KeyUnitStatus.RESERVED,
          reservedOrderId: orderId,
          reservedUntil: expiresAt,
        },
      });
      reservations.push(
        await tx.keyReservation.create({
          data: {
            keyUnitId: row.id,
            orderId,
            orderItemId: orderItemId ?? null,
            status: KeyReservationStatus.ACTIVE,
            expiresAt,
          },
        }),
      );
    }
    return reservations;
  }

  /** Libera reservas não entregues de um item (ou do pedido todo). */
  async releaseForOrderInTx(
    tx: any,
    orderId: string,
    expired = false,
    orderItemId?: string,
  ) {
    const reservations = await tx.keyReservation.findMany({
      where: {
        orderId,
        status: KeyReservationStatus.ACTIVE,
        ...(orderItemId ? { orderItemId } : {}),
      },
    });
    let released = 0;
    for (const reservation of reservations) {
      await tx.keyReservation.update({
        where: { id: reservation.id },
        data: {
          status: expired ? KeyReservationStatus.EXPIRED : KeyReservationStatus.RELEASED,
          releasedAt: new Date(),
        },
      });
      const updated = await tx.keyUnit.updateMany({
        where: {
          id: reservation.keyUnitId,
          status: KeyUnitStatus.RESERVED,
          reservedOrderId: orderId,
        },
        data: { status: KeyUnitStatus.AVAILABLE, reservedOrderId: null, reservedUntil: null },
      });
      released += updated.count;
    }
    return released;
  }

  async releaseExpiredReservations(client: any = this.prisma) {
    const expired = await client.keyReservation.findMany({
      where: { status: KeyReservationStatus.ACTIVE, expiresAt: { lt: new Date() } },
      select: { id: true, keyUnitId: true, orderId: true, orderItemId: true },
      take: 500,
    });
    let released = 0;
    const orderIds = [...new Set<string>(expired.map((r: any) => r.orderId as string))];
    for (const orderId of orderIds) {
      const run = async (tx: any) => {
        released += await this.releaseForOrderInTx(tx, orderId, true);
      };
      if (client === this.prisma) await this.prisma.$transaction(run);
      else await run(client);
    }
    return released;
  }

  /**
   * Entrega as keys de um item pago (quantity unidades). Idempotente:
   * reconfirmar/webhook repetido devolve as entregas existentes e só
   * completa o que faltar. Se reservas expiraram e foram revendidas,
   * aloca outras disponíveis; sem estoque, lança para a transação
   * voltar atrás e poder ser tentada de novo após reposição.
   */
  async deliverInTx(
    tx: any,
    order: {
      id: string;
      customerId: string;
      product: ProductRef;
      orderItemId?: string;
      quantity?: number;
    },
    saleId?: string,
  ): Promise<Array<{ delivery: any; created: boolean }>> {
    if (order.product.type !== ProductType.GAME_KEY) return [];
    this.assertKeyProduct(order.product);
    const qty = Math.max(1, Math.floor(order.quantity ?? 1) || 1);

    const existing = await tx.keyDelivery.findMany({
      where: order.orderItemId
        ? { orderItemId: order.orderItemId }
        : { orderId: order.id, productId: order.product.id },
      orderBy: { createdAt: 'asc' },
    });
    const results: Array<{ delivery: any; created: boolean }> = [];
    for (const delivery of existing.slice(0, qty)) {
      if (saleId && !delivery.saleId) {
        const linked = await tx.keyDelivery.update({
          where: { id: delivery.id },
          data: { saleId },
        });
        results.push({ delivery: linked, created: false });
      } else {
        results.push({ delivery, created: false });
      }
    }
    const missing = qty - results.length;
    if (missing <= 0) return results;

    // Unidades reservadas para este item/pedido primeiro.
    const reservations = await tx.keyReservation.findMany({
      where: {
        orderId: order.id,
        status: KeyReservationStatus.ACTIVE,
        ...(order.orderItemId ? { orderItemId: order.orderItemId } : {}),
      },
      orderBy: { createdAt: 'asc' },
    });
    const unitIds: string[] = [];
    for (const reservation of reservations) {
      if (unitIds.length >= missing) break;
      const unit = await tx.keyUnit.findUnique({
        where: { id: reservation.keyUnitId },
        select: { id: true, status: true, reservedOrderId: true, productId: true },
      });
      if (
        unit &&
        unit.productId === order.product.id &&
        unit.status === KeyUnitStatus.RESERVED &&
        unit.reservedOrderId === order.id
      ) {
        unitIds.push(unit.id);
      }
    }
    if (unitIds.length < missing) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "KeyUnit"
        WHERE "productId" = ${order.product.id} AND status = 'AVAILABLE'
        ORDER BY "createdAt" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${missing - unitIds.length}`;
      unitIds.push(...rows.map((r: any) => r.id));
    }
    if (unitIds.length < missing) {
      throw new BadRequestException(
        'Pagamento confirmado, mas não há keys em estoque para entregar agora. Reponha o estoque e reconfirme o pedido.',
      );
    }

    const now = new Date();
    for (const unitId of unitIds.slice(0, missing)) {
      await tx.keyUnit.update({
        where: { id: unitId },
        data: {
          status: KeyUnitStatus.DELIVERED,
          deliveredOrderId: order.id,
          deliveredAt: now,
          reservedOrderId: null,
          reservedUntil: null,
        },
      });
      const reservation = reservations.find((r: any) => r.keyUnitId === unitId);
      if (reservation) {
        await tx.keyReservation.update({
          where: { id: reservation.id },
          data: { status: KeyReservationStatus.DELIVERED },
        });
      } else {
        await tx.keyReservation.create({
          data: {
            keyUnitId: unitId,
            orderId: order.id,
            orderItemId: order.orderItemId ?? null,
            status: KeyReservationStatus.DELIVERED,
            expiresAt: now,
          },
        });
      }
      const delivery = await tx.keyDelivery.create({
        data: {
          orderId: order.id,
          orderItemId: order.orderItemId ?? null,
          saleId: saleId ?? null,
          keyUnitId: unitId,
          productId: order.product.id,
          customerId: order.customerId,
          platform: order.product.platform as GamePlatform,
          deliveredAt: now,
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'keys.delivered',
          entity: 'KeyDelivery',
          entityId: delivery.id,
          metadata: { orderId: order.id, orderItemId: order.orderItemId ?? null, productId: order.product.id },
        },
      });
      results.push({ delivery, created: true });
    }

    const available = await tx.keyUnit.count({
      where: { productId: order.product.id, status: KeyUnitStatus.AVAILABLE },
    });
    if (available === order.product.lowStockThreshold) {
      await this.notifications.notify(tx, {
        userId: order.product.producerId,
        type: 'keys.low_stock',
        title: 'Estoque de keys baixo',
        message: `"${order.product.name}" está com ${available} key(s) disponível(is).`,
        link: '/producer/keys',
        metadata: { productId: order.product.id, available },
      });
    }
    return results;
  }

  /**
   * Reembolso/chargeback (pedido todo ou um item): key entregue sai de
   * circulação para sempre (nunca volta ao estoque); reserva não
   * entregue é liberada.
   */
  async handleRefundInTx(
    tx: any,
    orderId: string,
    kind: 'REFUND' | 'CHARGEBACK',
    orderItemId?: string,
  ) {
    const deliveries = await tx.keyDelivery.findMany({
      where: { orderId, ...(orderItemId ? { orderItemId } : {}) },
    });
    for (const delivery of deliveries) {
      await tx.keyUnit.updateMany({
        where: { id: delivery.keyUnitId, status: KeyUnitStatus.DELIVERED },
        data: {
          status: kind === 'CHARGEBACK' ? KeyUnitStatus.CHARGEBACK : KeyUnitStatus.REVOKED,
          revokedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          action: kind === 'CHARGEBACK' ? 'keys.chargeback' : 'keys.refunded',
          entity: 'KeyDelivery',
          entityId: delivery.id,
          metadata: { orderId, orderItemId: orderItemId ?? null },
        },
      });
    }
    await this.releaseForOrderInTx(tx, orderId, false, orderItemId);
  }

  /**
   * E-mail de entrega SEM as keys: só aviso + biblioteca autenticada
   * (e-mail vaza/encaminha; biblioteca exige login). Um e-mail por
   * pedido, listando os jogos de key entregues.
   */
  async sendDeliveryEmail(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: true,
        items: { include: { product: true } },
        keyDeliveries: { select: { id: true } },
      },
    });
    if (!order || order.keyDeliveries.length === 0) return false;
    const keyItems = order.items.filter(
      (item: any) => item.product.type === ProductType.GAME_KEY,
    );
    if (keyItems.length === 0) return false;
    const origin = (process.env.WEB_ORIGIN ?? '').split(',')[0]?.trim();
    const link = origin ? `${origin}/account` : 'sua biblioteca na TZ Store (/account)';
    const lines = keyItems.map(
      (item: any) =>
        `- ${item.product.name} (${platformLabel(item.product.platform as GamePlatform)}) x${item.quantity}`,
    );
    const platforms = [...new Set(keyItems.map((i: any) => i.product.platform))];
    const instructions = platforms
      .map((platform: any) => activationInstructions(platform as GamePlatform))
      .join('\n');
    const sent = await this.mail.send(
      order.customer.email,
      'Suas keys estão na sua biblioteca TZ Store',
      `Pagamento confirmado! Suas keys já estão disponíveis na sua biblioteca:\n\n${lines.join('\n')}\n\n${link}\n\n` +
        'Por segurança, as keys não vão neste e-mail: entre na sua conta e revele cada key na biblioteca.\n\n' +
        `${instructions}`,
      { dedupeKey: `key-delivery:${orderId}` },
    );
    if (sent && this.outgoingWebhooks) {
      for (const item of keyItems) {
        await this.outgoingWebhooks.emit(item.product.organizationId, 'key.delivered', {
          orderId,
          orderItemId: item.id,
          productId: item.productId,
          productName: item.product.name,
          platform: item.product.platform,
          quantity: item.quantity,
        });
      }
    }
    return sent;
  }

  // ------------------------------------------------------------------
  // Biblioteca do comprador
  // ------------------------------------------------------------------

  private async customerForUser(userId: string) {
    let customer = await this.prisma.customer.findFirst({ where: { userId } });
    if (!customer) {
      // Mesmo critério da biblioteca de arquivos: só vincula compra de
      // convidado com e-mail verificado igual ao da conta.
      const user = await this.prisma.user.findUnique({ where: { id: userId } });
      if (user?.emailVerifiedAt) {
        const guest = await this.prisma.customer.findFirst({
          where: { email: user.email, userId: null },
        });
        if (guest) {
          customer = await this.prisma.customer.update({
            where: { id: guest.id },
            data: { userId },
          });
        }
      }
    }
    return customer;
  }

  async library(userId: string) {
    const customer = await this.customerForUser(userId);
    if (!customer) return { data: [] };
    const deliveries = await this.prisma.keyDelivery.findMany({
      where: { customerId: customer.id },
      include: {
        product: { select: { id: true, name: true, slug: true, coverUrl: true } },
        keyUnit: { select: { keyLast4: true, status: true } },
        order: { select: { id: true, status: true, createdAt: true } },
      },
      orderBy: { deliveredAt: 'desc' },
    });
    return {
      data: deliveries.map((delivery) => ({
        id: delivery.id,
        orderId: delivery.orderId,
        orderItemId: delivery.orderItemId,
        product: delivery.product,
        platform: delivery.platform,
        platformLabel: platformLabel(delivery.platform),
        activationInstructions: activationInstructions(delivery.platform),
        maskedKey: maskGameKey(delivery.keyUnit.keyLast4),
        keyStatus: delivery.keyUnit.status,
        orderStatus: delivery.order.status,
        deliveredAt: delivery.deliveredAt,
        revealedAt: delivery.revealedAt,
      })),
    };
  }

  /** Reveal: só o comprador dono, autenticado, com auditoria. */
  async reveal(userId: string, deliveryId: string) {
    const customer = await this.customerForUser(userId);
    const delivery = customer
      ? await this.prisma.keyDelivery.findFirst({
          where: { id: deliveryId, customerId: customer.id },
          include: {
            keyUnit: { select: { keyCiphertext: true, keyLast4: true, status: true } },
            product: { select: { name: true } },
          },
        })
      : null;
    if (!delivery) throw new NotFoundException('Key não encontrada na sua biblioteca.');
    if (delivery.keyUnit.status !== KeyUnitStatus.DELIVERED) {
      throw new ForbiddenException(
        'Esta key não está mais ativa (pedido reembolsado ou contestado). Fale com o suporte se isso estiver errado.',
      );
    }
    const key = decryptGameKey(delivery.keyUnit.keyCiphertext);
    if (!key) {
      throw new BadRequestException(
        'Não foi possível revelar a key agora. Fale com o suporte da TZ Store.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.keyDelivery.update({
        where: { id: delivery.id },
        data: { revealedAt: new Date(), revealCount: { increment: 1 } },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'keys.revealed',
          entity: 'KeyDelivery',
          entityId: delivery.id,
          metadata: { orderId: delivery.orderId, productId: delivery.productId },
        },
      });
    });
    return {
      id: delivery.id,
      productName: delivery.product.name,
      platform: delivery.platform,
      platformLabel: platformLabel(delivery.platform),
      activationInstructions: activationInstructions(delivery.platform),
      key,
    };
  }
}
