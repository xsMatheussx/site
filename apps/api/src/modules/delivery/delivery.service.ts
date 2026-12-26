import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../database/prisma.service';
import { StorageService } from '../storage/storage.service';

@Injectable()
export class DeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  // Acesso expirado (expiresAt no passado) é negado como revogado.
  // expiresAt null = vitalício (padrão das compras atuais).
  private isUsable(access: { status: string; expiresAt?: Date | null }) {
    return (
      access.status === 'ACTIVE' &&
      (!access.expiresAt || access.expiresAt.getTime() > Date.now())
    );
  }

  private generateToken() {
    return randomBytes(32).toString('hex');
  }

  /**
   * Concede acesso de UM item pago (produto digital/curso/comunidade).
   * Acesso é único por cliente+produto: quantidade > 1 não duplica.
   * Idempotente e seguro: reconfirmar não rotaciona token nem reativa
   * acesso revogado/expirado; só preenche hash se criado sem token.
   */
  async grantForItem(orderId: string, orderItemId: string, customerId: string, productId: string) {
    const token = this.generateToken();
    const accessTokenHash = this.hashToken(token);
    let access = await this.prisma.access.findUnique({ where: { orderItemId } });
    if (!access) {
      access = await this.prisma.access.findUnique({
        where: { customerId_productId: { customerId, productId } },
      });
    }
    if (access) {
      if (!this.isUsable(access)) return { access, accessToken: null as string | null };
      if (access.accessTokenHash) {
        if (!access.orderItemId) {
          access = await this.prisma.access.update({
            where: { id: access.id },
            data: { orderId, orderItemId },
          });
        }
        return { access, accessToken: null as string | null };
      }
      access = await this.prisma.access.update({
        where: { id: access.id },
        data: { orderId, orderItemId, accessTokenHash },
      });
    } else {
      access = await this.prisma.access.create({
        data: { orderId, orderItemId, customerId, productId, accessTokenHash, status: 'ACTIVE' },
      });
    }
    return { access, accessToken: token };
  }

  /** Legado: concede acesso de todos os itens do pedido, devolve o 1º. */
  async grant(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const items = order.items.length
      ? order.items
      : [{ id: null as string | null, productId: order.productId }];
    let first: { access: any; accessToken: string | null } | null = null;
    for (const item of items) {
      const granted = item.id
        ? await this.grantForItem(orderId, item.id, order.customerId, item.productId)
        : await this.grantForItem(orderId, orderId, order.customerId, item.productId).catch(async () => {
            // Pedido legado sem item: acesso direto cliente+produto.
            const existing = await this.prisma.access.findUnique({
              where: { customerId_productId: { customerId: order.customerId, productId: item.productId } },
            });
            if (existing) return { access: existing, accessToken: null as string | null };
            const token = this.generateToken();
            const access = await this.prisma.access.create({
              data: {
                orderId, customerId: order.customerId, productId: item.productId,
                accessTokenHash: this.hashToken(token), status: 'ACTIVE',
              },
            });
            return { access, accessToken: token as string | null };
          });
      if (!first) first = granted;
    }
    return first as { access: any; accessToken: string | null };
  }

  async mine(userId: string) {
    let customer = await this.prisma.customer.findFirst({
      where: { userId },
    });

    // Fallback: compra de convidado com o mesmo e-mail da conta ainda
    // não vinculada. Só com e-mail VERIFICADO: sem isso, cadastrar
    // conta com o e-mail de outra pessoa herdaria a biblioteca dela.
    if (!customer) {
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

    if (!customer) {
      return [];
    }

    return this.prisma.access.findMany({
      where: {
        customerId: customer.id,
        status: 'ACTIVE',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      // Nunca expor o hash do token de acesso na biblioteca.
      omit: { accessTokenHash: true },
      include: {
        product: {
          include: {
            files: { select: { id: true, fileName: true, mimeType: true, size: true } },
            course: {
              include: {
                modules: {
                  include: {
                    lessons: true,
                  },
                  orderBy: {
                    position: 'asc',
                  },
                },
              },
            },
          },
        },
      },
      orderBy: {
        grantedAt: 'desc',
      },
    });
  }

  async getByToken(token: string) {
    if (!token || token.length < 32) {
      throw new ForbiddenException('Token de acesso inválido.');
    }

    const accessTokenHash = this.hashToken(token);

    const access = await this.prisma.access.findUnique({
      where: { accessTokenHash },
      include: {
        customer: true,
        product: {
          include: {
            files: { select: { id: true, fileName: true, mimeType: true, size: true } },
            course: {
              include: {
                modules: {
                  include: {
                    lessons: true,
                  },
                  orderBy: {
                    position: 'asc',
                  },
                },
              },
            },
          },
        },
        order: true,
      },
    });

    if (!access || !this.isUsable(access)) {
      throw new ForbiddenException('Acesso negado.');
    }

    return {
      id: access.id,
      status: access.status,
      grantedAt: access.grantedAt,
      customer: {
        name: access.customer.name,
        email: access.customer.email,
      },
      product: access.product,
      orderId: access.orderId,
    };
  }

  async downloadByToken(
    token: string,
    fileId: string,
  ) {
    if (!token || token.length < 32) {
      throw new ForbiddenException('Token de acesso inválido.');
    }

    const accessTokenHash = this.hashToken(token);

    const access = await this.prisma.access.findUnique({
      where: { accessTokenHash },
    });

    if (!access || !this.isUsable(access)) {
      throw new ForbiddenException('Acesso negado.');
    }

    const file = await this.prisma.productFile.findUnique({
      where: { id: fileId },
    });

    if (!file || file.productId !== access.productId) {
      throw new NotFoundException('Arquivo não encontrado.');
    }

    const url = await this.storage.createDownloadUrl(
      file.storageKey,
      file.fileName,
    );

    if (url) {
      return {
        kind: 'redirect' as const,
        url,
      };
    }

    return {
      kind: 'buffer' as const,
      fileName: file.fileName,
      mimeType: file.mimeType ?? 'application/octet-stream',
      buffer: this.storage.readLocal(file.storageKey),
    };
  }

  async download(
    userId: string,
    accessId: string,
    fileId: string,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { userId },
    });

    const access = await this.prisma.access.findUnique({
      where: { id: accessId },
    });

    if (
      !customer ||
      !access ||
      access.customerId !== customer.id ||
      !this.isUsable(access)
    ) {
      throw new ForbiddenException('Acesso negado.');
    }

    const file = await this.prisma.productFile.findUnique({
      where: { id: fileId },
    });

    if (!file || file.productId !== access.productId) {
      throw new NotFoundException('Arquivo não encontrado.');
    }

    const url = await this.storage.createDownloadUrl(
      file.storageKey,
      file.fileName,
    );

    if (url) {
      return {
        kind: 'redirect' as const,
        url,
      };
    }

    return {
      kind: 'buffer' as const,
      fileName: file.fileName,
      mimeType: file.mimeType ?? 'application/octet-stream',
      buffer: this.storage.readLocal(file.storageKey),
    };
  }
}