import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';

export type NotificationInput = {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  metadata?: Record<string, unknown>;
};

/** Alerta para a fila de trabalho dos admins (sem destinatário único). */
export type AdminNotificationInput = Omit<NotificationInput, 'userId'>;

/** Centavos -> "R$ 1.234,56" para o texto da notificação. */
export function brl(cents: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
}

/**
 * Notificações internas (sino do painel). Quem emite evento chama
 * `notify` com o client da própria transação quando houver, para a
 * notificação nascer (ou não) junto com o fato que a gerou.
 */
@Injectable()
export class NotificationsService {
  constructor(private prisma: PrismaService) {}

  async notify(client: Prisma.TransactionClient | PrismaService, input: NotificationInput) {
    return client.notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link ?? null,
        metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  /**
   * Notifica todos os admins ativos (role ADMIN, sem deletedAt — o
   * mesmo critério da denúncia de avaliação), uma notificação por
   * admin, usando o client recebido: com client transacional, os
   * alertas nascem (ou não) junto com o fato que os gerou. Quem
   * solicitou a ação também recebe se for admin: é fila de trabalho,
   * não confirmação pessoal, e nenhum outro alerta cobre o mesmo
   * evento, então não há duplicidade. Devolve quantos foram criados.
   */
  async notifyAdmins(
    client: Prisma.TransactionClient | PrismaService,
    input: AdminNotificationInput,
  ): Promise<number> {
    const admins = await client.user.findMany({
      where: { roles: { has: UserRole.ADMIN }, deletedAt: null },
      select: { id: true },
    });
    if (admins.length === 0) return 0;
    const created = await client.notification.createMany({
      data: admins.map((admin) => ({
        userId: admin.id,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link ?? null,
        metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      })),
    });
    return created.count;
  }

  /** Lista escopada ao próprio usuário, mais recentes primeiro. */
  async list(userId: string, query: ListQueryDto & { unread?: boolean }) {
    return paginate(this.prisma.notification as never, {
      where: { userId, ...(query.unread ? { readAt: null } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }, query);
  }

  async unreadCount(userId: string) {
    const count = await this.prisma.notification.count({ where: { userId, readAt: null } });
    return { count };
  }

  /** Marca uma como lida; id de outro usuário responde 404 (sem vazar existência). */
  async markRead(userId: string, id: string) {
    const result = await this.prisma.notification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 0) {
      const exists = await this.prisma.notification.findFirst({ where: { id, userId }, select: { id: true, readAt: true } });
      if (!exists) throw new NotFoundException('Notificação não encontrada.');
      return { id, readAt: exists.readAt };
    }
    const updated = await this.prisma.notification.findUnique({ where: { id }, select: { id: true, readAt: true } });
    return updated;
  }

  async markAllRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
}
