import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrderStatus, Prisma, ProductStatus, ReviewReportReason, ReviewReportStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { NotificationsService } from '../notifications/notifications.service';

export type RatingSummary = { average: number | null; count: number };

@Injectable()
export class EngagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Média/contagem só de avaliações visíveis (não ocultadas). */
  async ratingSummaries(productIds: string[]): Promise<Map<string, RatingSummary>> {
    const map = new Map<string, RatingSummary>();
    if (!productIds.length) return map;
    const rows = await this.prisma.productReview.groupBy({
      by: ['productId'],
      where: { productId: { in: productIds }, hiddenAt: null },
      _avg: { rating: true },
      _count: { _all: true },
    });
    for (const row of rows) {
      map.set(row.productId, {
        average: row._avg.rating === null ? null : Math.round(row._avg.rating * 10) / 10,
        count: row._count._all,
      });
    }
    return map;
  }

  async ratingSummary(productId: string): Promise<RatingSummary> {
    return (await this.ratingSummaries([productId])).get(productId) ?? { average: null, count: 0 };
  }

  /**
   * Média/contagem por produtor em UMA consulta (join + group by).
   * Antes a busca de produtores fazia um aggregate por produtor
   * (N+1: até 24 consultas por página). Só avaliações visíveis de
   * produtos publicados, igual à vitrine.
   */
  async producerRatings(producerIds: string[]): Promise<Map<string, RatingSummary>> {
    const map = new Map<string, RatingSummary>();
    if (!producerIds.length) return map;
    const rows = await this.prisma.$queryRaw<Array<{ producerId: string; average: number | null; count: number }>>`
      SELECT p."producerId" AS "producerId",
             AVG(r.rating)::float AS average,
             COUNT(*)::int AS count
      FROM "ProductReview" r
      JOIN "Product" p ON p.id = r."productId"
      WHERE r."hiddenAt" IS NULL
        AND p.status = 'PUBLISHED'
        AND p."producerId" IN (${Prisma.join(producerIds)})
      GROUP BY p."producerId"`;
    for (const row of rows) {
      map.set(row.producerId, {
        average: row.average === null ? null : Math.round(row.average * 10) / 10,
        count: row.count,
      });
    }
    return map;
  }

  private async publishedProduct(productId: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product || product.status !== ProductStatus.PUBLISHED) {
      throw new NotFoundException('Produto não encontrado.');
    }
    return product;
  }

  /** Pedido pago do usuário para o produto, ainda sem avaliação. */
  private async reviewableOrder(userId: string, productId: string) {
    return this.prisma.order.findFirst({
      where: {
        productId,
        status: OrderStatus.PAID,
        customer: { userId },
        review: null,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listReviews(
    productId: string,
    query: ListQueryDto & { sort?: 'recent' | 'helpful' },
    viewerId?: string,
  ) {
    await this.publishedProduct(productId);
    const orderBy = query.sort === 'helpful'
      ? [{ helpfulVotes: { _count: 'desc' as const } }, { createdAt: 'desc' as const }, { id: 'desc' as const }]
      : [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const [summary, page] = await Promise.all([
      this.ratingSummary(productId),
      paginate(
        this.prisma.productReview as never,
        {
          where: { productId, hiddenAt: null },
          orderBy,
          select: {
            id: true, rating: true, comment: true, createdAt: true, updatedAt: true,
            producerReply: true, producerReplyAt: true,
            user: { select: { id: true, name: true } },
            _count: { select: { helpfulVotes: true } },
          },
        },
        query,
      ),
    ]);
    const rows = (page as any).data as any[];
    let voted = new Set<string>();
    if (viewerId && rows.length) {
      const votes = await this.prisma.reviewHelpfulVote.findMany({
        where: { userId: viewerId, reviewId: { in: rows.map((r) => r.id) } },
        select: { reviewId: true },
      });
      voted = new Set(votes.map((v) => v.reviewId));
    }
    return {
      ...page,
      data: rows.map((r) => ({
        ...r,
        helpfulCount: r._count?.helpfulVotes ?? 0,
        helpfulByMe: voted.has(r.id),
        isMine: viewerId ? r.user?.id === viewerId : false,
        _count: undefined,
        user: { name: r.user?.name },
      })),
      summary,
    };
  }

  // ---- Voto "útil" em avaliação ----

  private async votableReview(userId: string, reviewId: string) {
    const review = await this.prisma.productReview.findUnique({
      where: { id: reviewId },
      select: { id: true, userId: true, hiddenAt: true, productId: true },
    });
    if (!review || review.hiddenAt) throw new NotFoundException('Avaliação não encontrada.');
    if (review.userId === userId) {
      throw new ForbiddenException('Você não pode votar na sua própria avaliação.');
    }
    return review;
  }

  async addHelpfulVote(userId: string, reviewId: string) {
    await this.votableReview(userId, reviewId);
    // Upsert: votar duas vezes conta uma só (unique reviewId+userId).
    await this.prisma.reviewHelpfulVote.upsert({
      where: { reviewId_userId: { reviewId, userId } },
      create: { reviewId, userId },
      update: {},
    });
    const helpfulCount = await this.prisma.reviewHelpfulVote.count({ where: { reviewId } });
    return { reviewId, helpful: true, helpfulCount };
  }

  async removeHelpfulVote(userId: string, reviewId: string) {
    await this.votableReview(userId, reviewId);
    const { count } = await this.prisma.reviewHelpfulVote.deleteMany({ where: { reviewId, userId } });
    if (!count) throw new NotFoundException('Você ainda não votou nesta avaliação.');
    const helpfulCount = await this.prisma.reviewHelpfulVote.count({ where: { reviewId } });
    return { reviewId, helpful: false, helpfulCount };
  }

  /** Situação do usuário logado diante das avaliações do produto. */
  async myReviewStatus(userId: string, productId: string) {
    const product = await this.publishedProduct(productId);
    const [mine, order] = await Promise.all([
      this.prisma.productReview.findFirst({
        where: { userId, productId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, rating: true, comment: true, hiddenAt: true, createdAt: true, updatedAt: true, producerReply: true, producerReplyAt: true },
      }),
      this.reviewableOrder(userId, productId),
    ]);
    return {
      canReview: Boolean(order) && product.producerId !== userId,
      isProducer: product.producerId === userId,
      myReview: mine,
    };
  }

  async createReview(userId: string, productId: string, rating: number, comment?: string) {
    const product = await this.publishedProduct(productId);
    if (product.producerId === userId) {
      throw new ForbiddenException('Você não pode avaliar o seu próprio produto.');
    }
    const order = await this.reviewableOrder(userId, productId);
    if (!order) {
      const already = await this.prisma.productReview.findFirst({ where: { userId, productId } });
      if (already) throw new ConflictException('Você já avaliou este produto nesta compra.');
      throw new ForbiddenException('Só quem comprou este produto pode avaliá-lo.');
    }
    const cleanComment = comment?.trim() ? comment.trim().slice(0, 1000) : null;
    try {
      const review = await this.prisma.$transaction(async (tx) => {
        const created = await tx.productReview.create({
          data: { productId, userId, orderId: order.id, rating, comment: cleanComment },
          select: {
            id: true, rating: true, comment: true, createdAt: true, updatedAt: true,
            producerReply: true, producerReplyAt: true,
            user: { select: { name: true } },
          },
        });
        await this.notifications.notify(tx, {
          userId: product.producerId,
          type: 'review.created',
          title: 'Nova avaliação',
          message: `Seu produto "${product.name}" recebeu ${rating} de 5 estrelas.`,
          link: '/producer/products',
          metadata: { reviewId: created.id, productId, rating },
        });
        return created;
      });
      return { ...review, summary: await this.ratingSummary(productId) };
    } catch (error: any) {
      // Corrida: duas requisições para o mesmo pedido (orderId único).
      if (error?.code === 'P2002') {
        throw new ConflictException('Você já avaliou este produto nesta compra.');
      }
      throw error;
    }
  }


  // ---- Editar/excluir a própria avaliação ----

  private async myReview(userId: string, productId: string) {
    const review = await this.prisma.productReview.findFirst({
      where: { userId, productId },
      orderBy: { createdAt: 'desc' },
      include: { product: { select: { id: true, name: true, producerId: true } } },
    });
    if (!review) throw new NotFoundException('Você ainda não avaliou este produto.');
    return review;
  }

  async updateMyReview(userId: string, productId: string, rating: number, comment?: string) {
    const review = await this.myReview(userId, productId);
    const cleanComment = comment?.trim() ? comment.trim().slice(0, 1000) : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.productReview.update({
        where: { id: review.id },
        data: { rating, comment: cleanComment },
        select: {
          id: true, rating: true, comment: true, createdAt: true, updatedAt: true,
          producerReply: true, producerReplyAt: true,
          user: { select: { name: true } },
        },
      });
      await this.notifications.notify(tx, {
        userId: review.product.producerId,
        type: 'review.updated',
        title: 'Avaliação atualizada',
        message: `A avaliação do produto "${review.product.name}" foi atualizada para ${rating} de 5 estrelas.`,
        link: '/producer/products',
        metadata: { reviewId: review.id, productId, rating },
      });
      return row;
    });
    return { ...updated, summary: await this.ratingSummary(productId) };
  }

  async deleteMyReview(userId: string, productId: string) {
    const review = await this.myReview(userId, productId);
    // Denúncias caem em cascata; o pedido volta a poder ser avaliado.
    await this.prisma.productReview.delete({ where: { id: review.id } });
    return { deleted: true, summary: await this.ratingSummary(productId) };
  }

  // ---- Resposta do produtor ----

  async replyAsProducer(producerId: string, productId: string, reviewId: string, reply: string) {
    const product = await this.publishedProduct(productId);
    if (product.producerId !== producerId) {
      throw new ForbiddenException('Só o produtor do produto pode responder avaliações.');
    }
    const review = await this.prisma.productReview.findFirst({ where: { id: reviewId, productId } });
    if (!review) throw new NotFoundException('Avaliação não encontrada.');
    if (review.hiddenAt) throw new ForbiddenException('Avaliação oculta pela moderação não pode receber resposta.');
    const clean = reply.trim().slice(0, 1000);
    if (!clean) throw new ForbiddenException('Escreva uma resposta antes de publicar.');
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.productReview.update({
        where: { id: reviewId },
        data: { producerReply: clean, producerReplyAt: new Date() },
        select: { id: true, producerReply: true, producerReplyAt: true },
      });
      await this.notifications.notify(tx, {
        userId: review.userId,
        type: 'review.replied',
        title: 'O produtor respondeu sua avaliação',
        message: `Sua avaliação de "${product.name}" recebeu uma resposta do produtor.`,
        link: `/product/${product.slug}`,
        metadata: { reviewId, productId },
      });
      return row;
    });
    return updated;
  }

  async deleteProducerReply(producerId: string, productId: string, reviewId: string) {
    const product = await this.publishedProduct(productId);
    if (product.producerId !== producerId) {
      throw new ForbiddenException('Só o produtor do produto pode remover a resposta.');
    }
    const review = await this.prisma.productReview.findFirst({ where: { id: reviewId, productId } });
    if (!review) throw new NotFoundException('Avaliação não encontrada.');
    return this.prisma.productReview.update({
      where: { id: reviewId },
      data: { producerReply: null, producerReplyAt: null },
      select: { id: true, producerReply: true, producerReplyAt: true },
    });
  }

  // ---- Denúncia de avaliação abusiva ----

  async reportReview(reporterId: string, reviewId: string, reason: ReviewReportReason, details?: string) {
    const review = await this.prisma.productReview.findUnique({
      where: { id: reviewId },
      include: { product: { select: { id: true, name: true, slug: true } } },
    });
    if (!review || review.hiddenAt) throw new NotFoundException('Avaliação não encontrada.');
    if (review.userId === reporterId) {
      throw new ForbiddenException('Você não pode denunciar a sua própria avaliação.');
    }
    const cleanDetails = details?.trim() ? details.trim().slice(0, 500) : null;
    const existing = await this.prisma.reviewReport.findUnique({
      where: { reviewId_reporterId: { reviewId, reporterId } },
    });
    if (existing?.status === ReviewReportStatus.OPEN) {
      throw new ConflictException('Você já denunciou esta avaliação e ela está em análise.');
    }
    const report = await this.prisma.$transaction(async (tx) => {
      const row = existing
        ? await tx.reviewReport.update({
            where: { id: existing.id },
            data: { reason, details: cleanDetails, status: ReviewReportStatus.OPEN, resolvedAt: null, resolvedById: null },
            select: { id: true, reviewId: true, reason: true, status: true, createdAt: true },
          })
        : await tx.reviewReport.create({
            data: { reviewId, reporterId, reason, details: cleanDetails },
            select: { id: true, reviewId: true, reason: true, status: true, createdAt: true },
          });
      await this.notifications.notifyAdmins(tx, {
        type: 'review.reported',
        title: 'Avaliação denunciada',
        message: `Uma avaliação de "${review.product.name}" foi denunciada e aguarda moderação.`,
        link: '/admin/reviews',
        metadata: { reviewId, reportId: row.id, reason },
      });
      return row;
    });
    return report;
  }

  async adminListReports(query: ListQueryDto & { status?: ReviewReportStatus }) {
    return paginate(
      this.prisma.reviewReport as never,
      {
        where: { status: query.status ?? ReviewReportStatus.OPEN },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, reason: true, details: true, status: true, createdAt: true, resolvedAt: true,
          reporter: { select: { id: true, name: true, email: true } },
          review: {
            select: {
              id: true, rating: true, comment: true, hiddenAt: true, createdAt: true,
              product: { select: { id: true, name: true, slug: true } },
              user: { select: { id: true, name: true, email: true } },
            },
          },
        },
      },
      query,
    );
  }

  /** action=hide oculta a avaliação e resolve as denúncias dela; dismiss mantém e arquiva só esta. */
  async resolveReport(adminId: string, reportId: string, action: 'hide' | 'dismiss') {
    const report = await this.prisma.reviewReport.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException('Denúncia não encontrada.');
    if (report.status !== ReviewReportStatus.OPEN) {
      throw new ConflictException('Esta denúncia já foi analisada.');
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (action === 'hide') {
        await tx.productReview.update({
          where: { id: report.reviewId },
          data: { hiddenAt: now, hiddenById: adminId },
        });
        await tx.reviewReport.updateMany({
          where: { reviewId: report.reviewId, status: ReviewReportStatus.OPEN },
          data: { status: ReviewReportStatus.RESOLVED, resolvedAt: now, resolvedById: adminId },
        });
      } else {
        await tx.reviewReport.update({
          where: { id: reportId },
          data: { status: ReviewReportStatus.DISMISSED, resolvedAt: now, resolvedById: adminId },
        });
      }
    });
    const review = await this.prisma.productReview.findUnique({
      where: { id: report.reviewId },
      select: { id: true, productId: true, hiddenAt: true },
    });
    return {
      id: reportId,
      action,
      reviewHidden: Boolean(review?.hiddenAt),
      summary: review ? await this.ratingSummary(review.productId) : { average: null, count: 0 },
    };
  }

  // ---- Página pública do produtor (vitrine) ----

  async publicProducer(producerId: string, viewerId?: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: producerId, deletedAt: null, status: 'ACTIVE' },
      select: {
        id: true, name: true, roles: true, createdAt: true,
        profile: { select: { name: true, bio: true, avatarUrl: true } },
      },
    });
    if (!user) throw new NotFoundException('Produtor não encontrado.');
    const products = await this.prisma.product.findMany({
      where: { producerId, status: ProductStatus.PUBLISHED },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take: 60,
      select: {
        id: true, name: true, slug: true, description: true, category: true,
        coverUrl: true, type: true, publishedAt: true,
        offers: {
          where: { status: 'ACTIVE' }, orderBy: { price: 'asc' }, take: 1,
          select: { id: true, name: true, price: true },
        },
      },
    });
    if (!user.roles.includes(UserRole.PRODUCER) && products.length === 0) {
      throw new NotFoundException('Produtor não encontrado.');
    }
    const [summaries, aggregate, followersCount, viewerFollow] = await Promise.all([
      this.ratingSummaries(products.map((p) => p.id)),
      this.prisma.productReview.aggregate({
        where: { hiddenAt: null, product: { producerId, status: ProductStatus.PUBLISHED } },
        _avg: { rating: true },
        _count: { _all: true },
      }),
      this.prisma.producerFollow.count({ where: { producerId } }),
      viewerId
        ? this.prisma.producerFollow.findUnique({
            where: { followerId_producerId: { followerId: viewerId, producerId } },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);
    return {
      id: user.id,
      name: user.profile?.name?.trim() || user.name,
      bio: user.profile?.bio ?? null,
      avatarUrl: user.profile?.avatarUrl ?? null,
      memberSince: user.createdAt,
      rating: {
        average: aggregate._avg.rating === null ? null : Math.round(aggregate._avg.rating * 10) / 10,
        count: aggregate._count._all,
      },
      productsCount: products.length,
      followersCount,
      following: Boolean(viewerFollow),
      isSelf: viewerId === producerId,
      products: products.map((p) => ({
        ...p,
        rating: summaries.get(p.id) ?? { average: null, count: 0 },
      })),
    };
  }

  // ---- Seguir produtor ----

  private async followableProducer(producerId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: producerId, deletedAt: null },
      select: { id: true, roles: true, _count: { select: { products: { where: { status: ProductStatus.PUBLISHED } } } } },
    });
    if (!user || (!user.roles.includes(UserRole.PRODUCER) && user._count.products === 0)) {
      throw new NotFoundException('Produtor não encontrado.');
    }
    return user;
  }

  async followProducer(followerId: string, producerId: string) {
    if (followerId === producerId) {
      throw new ForbiddenException('Você não pode seguir a si mesmo.');
    }
    await this.followableProducer(producerId);
    // Upsert: seguir duas vezes conta uma só (unique followerId+producerId).
    await this.prisma.producerFollow.upsert({
      where: { followerId_producerId: { followerId, producerId } },
      create: { followerId, producerId },
      update: {},
    });
    const followersCount = await this.prisma.producerFollow.count({ where: { producerId } });
    return { producerId, following: true, followersCount };
  }

  async unfollowProducer(followerId: string, producerId: string) {
    const { count } = await this.prisma.producerFollow.deleteMany({ where: { followerId, producerId } });
    if (!count) throw new NotFoundException('Você não segue este produtor.');
    const followersCount = await this.prisma.producerFollow.count({ where: { producerId } });
    return { producerId, following: false, followersCount };
  }

  /**
   * Produtores que o usuário segue (página "Produtores que sigo"),
   * mais recentes primeiro, escopado ao próprio usuário. Produtor
   * com conta excluída some da lista. Avaliação via producerRatings
   * (uma consulta para todos).
   */
  async listFollowing(followerId: string, query: ListQueryDto = new ListQueryDto()) {
    const q = query.q?.trim();
    const page = await paginate(this.prisma.producerFollow as never, {
      where: {
        followerId,
        producer: {
          deletedAt: null,
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: 'insensitive' } },
                  { profile: { name: { contains: q, mode: 'insensitive' } } },
                ],
              }
            : {}),
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        createdAt: true,
        producer: {
          select: {
            id: true, name: true,
            profile: { select: { name: true, bio: true, avatarUrl: true } },
            _count: {
              select: {
                products: { where: { status: ProductStatus.PUBLISHED } },
                producerFollowers: true,
              },
            },
          },
        },
      },
    }, query);
    const follows = page.data as Array<{
      createdAt: Date;
      producer: {
        id: string;
        name: string;
        profile: { name: string | null; bio: string | null; avatarUrl: string | null } | null;
        _count: { products: number; producerFollowers: number };
      };
    }>;
    const ratings = await this.producerRatings(follows.map((f) => f.producer.id));
    return {
      data: follows.map((f) => ({
        id: f.producer.id,
        name: f.producer.profile?.name?.trim() || f.producer.name,
        bio: f.producer.profile?.bio ?? null,
        avatarUrl: f.producer.profile?.avatarUrl ?? null,
        productsCount: f.producer._count.products,
        followersCount: f.producer._count.producerFollowers,
        rating: ratings.get(f.producer.id) ?? { average: null, count: 0 },
        followedAt: f.createdAt,
      })),
      meta: page.meta,
    };
  }

  /** Busca de produtores por nome (vitrine pública), só quem vende de verdade. */
  async searchProducers(term?: string) {
    const q = term?.trim();
    const users = await this.prisma.user.findMany({
      where: {
        deletedAt: null,
        status: 'ACTIVE',
        AND: [
          { OR: [{ roles: { has: UserRole.PRODUCER } }, { products: { some: { status: ProductStatus.PUBLISHED } } }] },
          ...(q
            ? [{ OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { profile: { name: { contains: q, mode: 'insensitive' as const } } },
              ] }]
            : []),
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 24,
      select: {
        id: true, name: true,
        profile: { select: { name: true, bio: true, avatarUrl: true } },
        _count: {
          select: {
            products: { where: { status: ProductStatus.PUBLISHED } },
            producerFollowers: true,
          },
        },
      },
    });
    const ratings = await this.producerRatings(users.map((u) => u.id));
    return {
      data: users.map((u) => ({
        id: u.id,
        name: u.profile?.name?.trim() || u.name,
        bio: u.profile?.bio ?? null,
        avatarUrl: u.profile?.avatarUrl ?? null,
        productsCount: u._count.products,
        followersCount: u._count.producerFollowers,
        rating: ratings.get(u.id) ?? { average: null, count: 0 },
      })),
      meta: { total: users.length },
    };
  }

  // ---- Moderação (admin) ----

  async adminListReviews(query: ListQueryDto) {
    const term = query.q?.trim();
    return paginate(
      this.prisma.productReview as never,
      {
        where: term
          ? {
              OR: [
                { comment: { contains: term, mode: 'insensitive' } },
                { product: { name: { contains: term, mode: 'insensitive' } } },
                { user: { email: { contains: term, mode: 'insensitive' } } },
              ],
            }
          : undefined,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, rating: true, comment: true, hiddenAt: true, createdAt: true,
          producerReply: true, producerReplyAt: true,
          product: { select: { id: true, name: true, slug: true } },
          user: { select: { id: true, name: true, email: true } },
          _count: { select: { reports: { where: { status: ReviewReportStatus.OPEN } } } },
        },
      },
      query,
    );
  }

  async setReviewHidden(adminId: string, reviewId: string, hidden: boolean) {
    const review = await this.prisma.productReview.findUnique({ where: { id: reviewId } });
    if (!review) throw new NotFoundException('Avaliação não encontrada.');
    const updated = await this.prisma.productReview.update({
      where: { id: reviewId },
      data: hidden
        ? { hiddenAt: new Date(), hiddenById: adminId }
        : { hiddenAt: null, hiddenById: null },
      select: { id: true, rating: true, comment: true, hiddenAt: true, createdAt: true, updatedAt: true, producerReply: true, producerReplyAt: true },
    });
    return { ...updated, summary: await this.ratingSummary(review.productId) };
  }

  // ---- Favoritos ----

  async listFavorites(userId: string) {
    const favorites = await this.prisma.favorite.findMany({
      where: { userId, product: { status: ProductStatus.PUBLISHED } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true, createdAt: true,
        product: {
          select: {
            id: true, name: true, slug: true, description: true, category: true,
            coverUrl: true, type: true,
            offers: {
              where: { status: 'ACTIVE' }, orderBy: { price: 'asc' }, take: 1,
              select: { id: true, name: true, price: true },
            },
          },
        },
      },
    });
    const summaries = await this.ratingSummaries(favorites.map((f) => f.product.id));
    return {
      data: favorites.map((f) => ({
        ...f,
        product: { ...f.product, rating: summaries.get(f.product.id) ?? { average: null, count: 0 } },
      })),
      meta: { total: favorites.length },
    };
  }

  async favoriteIds(userId: string) {
    const rows = await this.prisma.favorite.findMany({
      where: { userId },
      select: { productId: true },
    });
    return { productIds: rows.map((r) => r.productId) };
  }

  async addFavorite(userId: string, productId: string) {
    await this.publishedProduct(productId);
    const favorite = await this.prisma.favorite.upsert({
      where: { userId_productId: { userId, productId } },
      create: { userId, productId },
      update: {},
      select: { id: true, productId: true, createdAt: true },
    });
    return { ...favorite, favorite: true };
  }

  async removeFavorite(userId: string, productId: string) {
    const { count } = await this.prisma.favorite.deleteMany({ where: { userId, productId } });
    if (!count) throw new NotFoundException('Este produto não está nos seus favoritos.');
    return { productId, favorite: false };
  }
}
