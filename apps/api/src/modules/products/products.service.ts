import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ProductStatus, UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { EngagementService } from '../engagement/engagement.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engagement: EngagementService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
  ) {}

  // Facetas de categoria do marketplace: mudam pouco, cache curto em
  // memória evita um groupBy a cada listagem pública.
  private facetCache: { at: number; categories: { name: string; total: number }[] } | null = null;

  private async categoryFacets() {
    const now = Date.now();
    if (this.facetCache && now - this.facetCache.at < 30000) return this.facetCache.categories;
    const rows = await this.prisma.product.groupBy({
      by: ['category'], where: { status: ProductStatus.PUBLISHED }, _count: { _all: true },
    });
    const categories = rows
      .map((r: any) => ({ name: r.category, total: r._count._all }))
      .sort((a: any, b: any) => b.total - a.total || a.name.localeCompare(b.name));
    this.facetCache = { at: now, categories };
    return categories;
  }

  private assertProducer(roles: UserRole[]) {
    if (!roles.includes(UserRole.PRODUCER) && !roles.includes(UserRole.ADMIN)) {
      throw new ForbiddenException('Apenas produtores podem gerenciar produtos.');
    }
  }

  async create(userId: string, roles: UserRole[], dto: CreateProductDto) {
    this.assertProducer(roles);

    const existing = await this.prisma.product.findUnique({
      where: { slug: dto.slug },
    });

    if (existing) {
      throw new ConflictException('Slug já está em uso.');
    }

    return this.prisma.product.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        description: dto.description,
        category: dto.category,
        coverUrl: dto.coverUrl,
        type: dto.type,
        producerId: userId,
      },
      include: { offers: true },
    });
  }

  async listMine(userId: string, roles: UserRole[], q?: string) {
    this.assertProducer(roles);

    const term = q?.trim();
    const data = await this.prisma.product.findMany({
      where: {
        producerId: userId,
        ...(term
          ? {
              OR: [
                { name: { contains: term, mode: 'insensitive' as const } },
                { slug: { contains: term, mode: 'insensitive' as const } },
                { category: { contains: term, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      include: {
        offers: true,
        _count: { select: { orders: true, files: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      data,
      meta: { total: data.length },
    };
  }

  async findMine(id: string, userId: string, roles: UserRole[]) {
    this.assertProducer(roles);

    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        offers: true,
        files: true,
        affiliatePrograms: true,
      },
    });

    if (!product) {
      throw new NotFoundException('Produto não encontrado.');
    }

    if (
      product.producerId !== userId &&
      !roles.includes(UserRole.ADMIN)
    ) {
      throw new ForbiddenException('Você não possui este produto.');
    }

    return product;
  }

  async update(
    id: string,
    userId: string,
    roles: UserRole[],
    dto: UpdateProductDto,
  ) {
    const product = await this.findMine(id, userId, roles);

    if (dto.slug && dto.slug !== product.slug) {
      const existing = await this.prisma.product.findUnique({
        where: { slug: dto.slug },
      });

      if (existing) {
        throw new ConflictException('Slug já está em uso.');
      }
    }

    const data = { ...dto } as any;

    if (
      dto.status === ProductStatus.PUBLISHED &&
      product.status !== ProductStatus.PUBLISHED
    ) {
      data.publishedAt = new Date();
    }

    if (dto.status === ProductStatus.DRAFT) {
      data.publishedAt = null;
    }

    const publishing =
      dto.status === ProductStatus.PUBLISHED &&
      product.status !== ProductStatus.PUBLISHED;
    if (!publishing) {
      return this.prisma.product.update({
        where: { id },
        data,
        include: { offers: true },
      });
    }
    // Publicação: avisa os seguidores do produtor na mesma transação
    // (notificação interna) e por e-mail logo depois do commit.
    // Republicar (despublicar e publicar de novo) não avisa outra vez:
    // se já existe notificação deste produto, pula.
    const { updated, followerRecipients, producerName } = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({
        where: { id },
        data,
        include: { offers: true },
      });
      const alreadyNotified = await tx.notification.findFirst({
        where: {
          type: 'product.published',
          metadata: { path: ['productId'], equals: id },
        },
        select: { id: true },
      });
      let followerRecipients: Array<{ id: string; email: string }> = [];
      let producerName = 'Um produtor que você segue';
      if (!alreadyNotified) {
        const followers = await tx.producerFollow.findMany({
          where: { producerId: product.producerId, follower: { deletedAt: null, status: 'ACTIVE' } },
          select: { followerId: true, follower: { select: { email: true } } },
        });
        const producer = await tx.user.findUnique({
          where: { id: product.producerId },
          select: { name: true, profile: { select: { name: true } } },
        });
        producerName = producer?.profile?.name?.trim() || producer?.name || producerName;
        followerRecipients = followers.map((f) => ({ id: f.followerId, email: f.follower.email }));
        for (const follower of followers) {
          await this.notifications.notify(tx, {
            userId: follower.followerId,
            type: 'product.published',
            title: 'Produto novo de quem você segue',
            message: `${producerName} publicou "${updated.name}".`,
            link: `/product/${updated.slug}`,
            metadata: { productId: id, producerId: product.producerId },
          });
        }
      }
      return { updated, followerRecipients, producerName };
    });
    // E-mail fora da transação: SMTP lento/ausente não trava a
    // publicação nem desfaz o aviso interno (send nunca lança).
    if (followerRecipients.length) {
      await Promise.allSettled(
        followerRecipients.map((recipient) =>
          this.mail.sendNewProductToFollower(
            recipient.email, producerName, updated.name, updated.slug,
            `product-published:${updated.id}:${recipient.id}`,
          ),
        ),
      );
    }
    return updated;
  }

  /**
   * Registra arquivo vindo do upload próprio (StorageService.save).
   * Não existe caminho público que aceite storageKey do cliente: a chave
   * precisa ter o formato gerado pelo servidor (uuid-hash-nome), o que
   * impede apontar o produto para arquivo alheio ou caminho arbitrário.
   */
  async addUploadedFile(
    productId: string,
    userId: string,
    roles: UserRole[],
    saved: { storageKey: string; fileName: string; mimeType?: string; size?: number },
  ) {
    await this.findMine(productId, userId, roles);
    const keyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{16}-[a-zA-Z0-9._-]+$/;
    if (!keyPattern.test(saved.storageKey) || !saved.fileName?.trim()) {
      throw new BadRequestException('Arquivo inválido.');
    }

    return this.prisma.productFile.create({
      data: {
        productId,
        storageKey: saved.storageKey,
        fileName: saved.fileName,
        mimeType: saved.mimeType,
        size: saved.size,
      },
    });
  }

  async removeFile(
    productId: string,
    fileId: string,
    userId: string,
    roles: UserRole[],
  ) {
    await this.findMine(productId, userId, roles);

    const file = await this.prisma.productFile.findUnique({
      where: { id: fileId },
    });

    if (!file || file.productId !== productId) {
      throw new NotFoundException('Arquivo não encontrado.');
    }

    return this.prisma.productFile.delete({
      where: { id: fileId },
    });
  }

  async archive(
    id: string,
    userId: string,
    roles: UserRole[],
  ) {
    await this.findMine(id, userId, roles);

    return this.prisma.product.update({
      where: { id },
      data: { status: ProductStatus.ARCHIVED },
    });
  }

  async publicList(query: ListProductsQueryDto = new ListProductsQueryDto(), userId?: string) {
    const q = query.q?.trim();
    const category = query.category?.trim();
    const where: any = { status: ProductStatus.PUBLISHED };
    if (query.favorites) {
      if (!userId) throw new UnauthorizedException('Entre na sua conta para ver só os seus favoritos.');
      where.favorites = { some: { userId } };
    }
    if (category) where.category = { equals: category, mode: 'insensitive' };
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { category: { contains: q, mode: 'insensitive' } },
      ];
    }
    const select = {
      id: true, name: true, slug: true, description: true, category: true,
      coverUrl: true, type: true, publishedAt: true,
      producer: { select: { id: true, name: true } },
      offers: {
        where: { status: 'ACTIVE' }, orderBy: { price: 'asc' as const }, take: 1,
        select: { id: true, name: true, price: true },
      },
    };
    const page = query.page ?? 1;
    const limit = query.limit ?? 24;
    let data: any[];
    let total: number;
    if (query.sort === 'price_asc' || query.sort === 'price_desc' || query.sort === 'rating_desc') {
      // Ordenação por preço depende da menor oferta ativa (relação):
      // busca só id/nome/preço mínimo, ordena leve e hidrata a página.
      const light = await this.prisma.product.findMany({
        where,
        select: {
          id: true, name: true,
          offers: {
            where: { status: 'ACTIVE' }, orderBy: { price: 'asc' as const }, take: 1,
            select: { price: true },
          },
        },
      });
      if (query.sort === 'rating_desc') {
        // Melhor avaliação: média desc, desempate por nº de avaliações e nome.
        // Sem avaliação vai para o fim.
        const summaries = await this.engagement.ratingSummaries(light.map((p: any) => p.id));
        const avg = (p: any) => summaries.get(p.id)?.average ?? -1;
        const count = (p: any) => summaries.get(p.id)?.count ?? 0;
        light.sort((a: any, b: any) => avg(b) - avg(a) || count(b) - count(a) || a.name.localeCompare(b.name));
      } else {
        const dir = query.sort === 'price_asc' ? 1 : -1;
        const price = (p: any) => p.offers?.[0]?.price ?? Number.POSITIVE_INFINITY;
        light.sort((a: any, b: any) => dir * (price(a) - price(b)) || a.name.localeCompare(b.name));
      }
      total = light.length;
      const pageIds = light.slice((page - 1) * limit, page * limit).map((p: any) => p.id);
      const rows = await this.prisma.product.findMany({ where: { id: { in: pageIds } }, select });
      const byId = new Map(rows.map((r: any) => [r.id, r]));
      data = pageIds.map((id) => byId.get(id)).filter(Boolean);
    } else {
      // recent/name paginam direto no banco (count + skip/take).
      [total, data] = await Promise.all([
        this.prisma.product.count({ where }),
        this.prisma.product.findMany({
          where, select,
          orderBy: query.sort === 'name' ? { name: 'asc' } : [{ publishedAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
      ]);
    }
    // Facetas: categorias existentes no catálogo publicado (sem o filtro atual),
    // para a web montar o seletor sem uma segunda chamada.
    const categories = await this.categoryFacets();
    const ratings = await this.engagement.ratingSummaries(data.map((p: any) => p.id));
    data = data.map((p: any) => ({ ...p, rating: ratings.get(p.id) ?? { average: null, count: 0 } }));
    return {
      data,
      meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)), categories },
    };
  }

  /** Produto publicado por slug (página pública /product/[slug] e SEO). */
  async publicBySlug(slug: string) {
    const product = await this.prisma.product.findFirst({
      where: { slug, status: ProductStatus.PUBLISHED },
      select: {
        id: true, name: true, slug: true, description: true, category: true,
        coverUrl: true, type: true, publishedAt: true, updatedAt: true,
        producer: { select: { id: true, name: true, profile: { select: { name: true } } } },
        offers: {
          where: { status: 'ACTIVE' }, orderBy: { price: 'asc' },
          select: { id: true, name: true, price: true },
        },
      },
    });
    if (!product) throw new NotFoundException('Produto não encontrado.');
    return { ...product, rating: await this.engagement.ratingSummary(product.id) };
  }
}
