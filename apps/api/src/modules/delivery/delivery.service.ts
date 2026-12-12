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

  async grant(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        customer: true,
        product: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado.');
    }

    const token = this.generateToken();
    const accessTokenHash = this.hashToken(token);

    let access = await this.prisma.access.findUnique({
      where: { orderId },
    });

    if (!access) {
      access = await this.prisma.access.findUnique({
        where: {
          customerId_productId: {
            customerId: order.customerId,
            productId: order.productId,
          },
        },
      });
    }

    if (access) {
      // Idempotente e seguro: reconfirmar pedido pago NÃO rotaciona o
      // token do comprador nem reativa acesso revogado/expirado
      // (reembolso, chargeback, exclusão de conta). Só preenche o
      // hash quando o acesso foi criado sem token (ex.: webhook).
      if (!this.isUsable(access)) {
        return { access, accessToken: null as string | null };
      }
      if (access.accessTokenHash) {
        return { access, accessToken: null as string | null };
      }
      access = await this.prisma.access.update({
        where: { id: access.id },
        data: { orderId, accessTokenHash },
      });
    } else {
      access = await this.prisma.access.create({
        data: {
          orderId,
          customerId: order.customerId,
          productId: order.productId,
          accessTokenHash,
          status: 'ACTIVE',
        },
      });
    }

    return {
      access,
      accessToken: token,
    };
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