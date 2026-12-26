import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';

/**
 * Leitura máquina-a-máquina da organização dona da API key.
 * Toda query é presa ao organizationId da chave autenticada — o
 * cliente não informa tenant nenhum, então não há como ler outra
 * organização trocando parâmetro. Só dados do próprio tenant, sem
 * documento/e-mail de comprador e sem valor de key de jogo.
 */
@Injectable()
export class IntegrationsApiService {
  constructor(private readonly prisma: PrismaService) {}

  async organization(organizationId: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        slug: true,
        createdAt: true,
        _count: { select: { memberships: true, products: true, sales: true } },
        subscription: {
          select: {
            status: true,
            billingInterval: true,
            currentPeriodEnd: true,
            plan: { select: { slug: true, name: true } },
          },
        },
      },
    });
    if (!organization) throw new NotFoundException('Organização não encontrada.');
    const { _count, subscription, ...rest } = organization;
    return { ...rest, counts: _count, subscription };
  }

  async products(organizationId: string, query: ListQueryDto) {
    const term = query.q?.trim();
    const page = await paginate(
      this.prisma.product as never,
      {
        where: {
          organizationId,
          ...(term ? { name: { contains: term, mode: 'insensitive' } } : {}),
        },
        select: {
          id: true,
          name: true,
          slug: true,
          category: true,
          type: true,
          platform: true,
          status: true,
          coverUrl: true,
          publishedAt: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { sales: true, keyUnits: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
      query,
    );
    return {
      data: (page.data as any[]).map(({ _count, ...product }) => ({
        ...product,
        salesCount: _count.sales,
        keyUnitsCount: _count.keyUnits,
      })),
      meta: page.meta,
    };
  }

  /** Resumo de vendas aprovadas: total geral e últimos 30 dias. */
  async salesSummary(organizationId: string) {
    const since = new Date(Date.now() - 30 * 86400000);
    const aggregate = (where: Record<string, unknown>) =>
      this.prisma.sale.aggregate({
        where: { organizationId, status: 'APPROVED', ...where },
        _count: { _all: true },
        _sum: { amount: true, platformFee: true, producerNet: true },
      });
    const [allTime, last30Days] = await Promise.all([
      aggregate({}),
      aggregate({ createdAt: { gte: since } }),
    ]);
    const shape = (row: typeof allTime) => ({
      sales: row._count._all,
      grossCents: row._sum.amount ?? 0,
      platformFeeCents: row._sum.platformFee ?? 0,
      producerNetCents: row._sum.producerNet ?? 0,
      currency: 'BRL',
    });
    return { organizationId, allTime: shape(allTime), last30Days: shape(last30Days) };
  }
}
