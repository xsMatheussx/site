import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ProductStatus, ProductType, UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { EngagementService } from '../engagement/engagement.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { BillingService } from '../billing/billing.service';
import { KeysService } from '../keys/keys.service';
import { commissionGuaranteeDays } from '../../common/commission';

/** Teto de itens por seção da vitrine pública (GET /products/storefront). */
const STOREFRONT_SECTION_LIMIT = 12;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engagement: EngagementService,
    private readonly notifications: NotificationsService,
    private readonly mail: MailService,
    private readonly organizations: OrganizationsService,
    private readonly billing: BillingService,
    private readonly keys: KeysService,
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
    if (dto.type === ProductType.GAME_KEY && !dto.platform) {
      throw new BadRequestException('Produto de key de jogo precisa da plataforma de ativação (STEAM ou MICROSOFT_PC).');
    }

    const existing = await this.prisma.product.findUnique({
      where: { slug: dto.slug },
    });

    if (existing) {
      throw new ConflictException('Slug já está em uso.');
    }

    // Produto nasce no tenant: organização pessoal do produtor
    // (criada sob demanda para quem virou produtor depois do backfill).
    const organization = await this.organizations.ensurePersonalOrganization(userId);
    // Limite de produtos do plano vigente da organização (backend).
    await this.billing.assertCanCreateProduct(organization.id);
    return this.prisma.product.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        description: dto.description,
        category: dto.category,
        coverUrl: dto.coverUrl,
        type: dto.type,
        platform: dto.type === ProductType.GAME_KEY ? dto.platform : null,
        ...(dto.lowStockThreshold !== undefined ? { lowStockThreshold: dto.lowStockThreshold } : {}),
        producerId: userId,
        organizationId: organization.id,
      },
      include: { offers: true },
    });
  }

  async listMine(userId: string, roles: UserRole[], q?: string) {
    this.assertProducer(roles);

    const term = q?.trim();
    // Escopo do tenant: produtos próprios + produtos das organizações
    // das quais o usuário é membro. Nunca produtos de outro tenant.
    const organizationIds = await this.organizations.organizationIdsForUser(userId);
    const data = await this.prisma.product.findMany({
      where: {
        AND: [
          { OR: [{ producerId: userId }, { organizationId: { in: organizationIds } }] },
          ...(term
            ? [{
                OR: [
                  { name: { contains: term, mode: 'insensitive' as const } },
                  { slug: { contains: term, mode: 'insensitive' as const } },
                  { category: { contains: term, mode: 'insensitive' as const } },
                ],
              }]
            : []),
        ],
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

    await this.organizations.assertProductAccess(product, userId, roles, false);

    return product;
  }

  /** Como findMine, mas exige papel de escrita no tenant (ADMIN/OWNER). */
  async findMineWritable(id: string, userId: string, roles: UserRole[]) {
    const product = await this.findMine(id, userId, roles);
    await this.organizations.assertProductAccess(product, userId, roles, true);
    return product;
  }

  async update(
    id: string,
    userId: string,
    roles: UserRole[],
    dto: UpdateProductDto,
  ) {
    const product = await this.findMineWritable(id, userId, roles);

    if (dto.slug && dto.slug !== product.slug) {
      const existing = await this.prisma.product.findUnique({
        where: { slug: dto.slug },
      });

      if (existing) {
        throw new ConflictException('Slug já está em uso.');
      }
    }

    const data = { ...dto } as any;
    const nextType = dto.type ?? product.type;
    const nextPlatform = dto.platform ?? product.platform;
    if (nextType === ProductType.GAME_KEY && !nextPlatform) {
      throw new BadRequestException('Produto de key de jogo precisa da plataforma de ativação (STEAM ou MICROSOFT_PC).');
    }
    if (nextType !== ProductType.GAME_KEY) data.platform = null;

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
    await this.findMineWritable(productId, userId, roles);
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
    await this.findMineWritable(productId, userId, roles);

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

  private bumpView(bump: any) {
    if (!bump) return { orderBump: null };
    return {
      orderBump: {
        id: bump.id,
        productId: bump.productId,
        bumpProductId: bump.bumpProductId,
        bumpProduct: {
          id: bump.bumpProduct.id,
          name: bump.bumpProduct.name,
          slug: bump.bumpProduct.slug,
          status: bump.bumpProduct.status,
        },
        discountPercent: bump.discountPercent,
        active: bump.active,
      },
    };
  }

  async getOrderBump(id: string, userId: string, roles: UserRole[]) {
    await this.findMine(id, userId, roles);
    const bump = await this.prisma.orderBump.findUnique({
      where: { productId: id },
      include: { bumpProduct: { select: { id: true, name: true, slug: true, status: true } } },
    });
    return this.bumpView(bump);
  }

  /**
   * Configura o order bump do produto. Produto bump precisa ser do
   * mesmo produtor e organização (sem vitrine de terceiro), publicado
   * para ativar, desconto 0-90%. Auditoria em toda mudança.
   */
  async setOrderBump(
    id: string,
    userId: string,
    roles: UserRole[],
    body: { bumpProductId?: string; discountPercent?: number; active?: boolean },
  ) {
    const product = await this.findMineWritable(id, userId, roles);
    const discountPercent = Math.floor(Number(body?.discountPercent ?? 0));
    if (!body?.bumpProductId || typeof body.bumpProductId !== 'string') {
      throw new BadRequestException('Informe o produto do order bump.');
    }
    if (body.bumpProductId === id) {
      throw new BadRequestException('O order bump não pode ser o próprio produto.');
    }
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 90) {
      throw new BadRequestException('Desconto do order bump deve ficar entre 0% e 90%.');
    }
    const target = await this.prisma.product.findUnique({
      where: { id: body.bumpProductId },
      select: { id: true, producerId: true, organizationId: true, status: true },
    });
    if (
      !target ||
      target.producerId !== product.producerId ||
      target.organizationId !== product.organizationId
    ) {
      throw new BadRequestException(
        'O produto do order bump precisa ser seu, da mesma organização.',
      );
    }
    const active = body.active !== false;
    if (active && target.status !== ProductStatus.PUBLISHED) {
      throw new BadRequestException('Publique o produto do order bump antes de ativar a oferta.');
    }
    const bump = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.orderBump.upsert({
        where: { productId: id },
        create: { productId: id, bumpProductId: target.id, discountPercent, active },
        update: { bumpProductId: target.id, discountPercent, active },
        include: { bumpProduct: { select: { id: true, name: true, slug: true, status: true } } },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'products.order_bump_set',
          entity: 'OrderBump',
          entityId: saved.id,
          metadata: { productId: id, bumpProductId: target.id, discountPercent, active },
        },
      });
      return saved;
    });
    return this.bumpView(bump);
  }

  async removeOrderBump(id: string, userId: string, roles: UserRole[]) {
    await this.findMineWritable(id, userId, roles);
    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.orderBump.findUnique({ where: { productId: id } });
      if (existing) {
        await tx.orderBump.delete({ where: { id: existing.id } });
        await tx.auditLog.create({
          data: {
            userId,
            action: 'products.order_bump_removed',
            entity: 'OrderBump',
            entityId: existing.id,
            metadata: { productId: id, bumpProductId: existing.bumpProductId },
          },
        });
      }
    });
    return { ok: true };
  }

  async archive(
    id: string,
    userId: string,
    roles: UserRole[],
  ) {
    await this.findMineWritable(id, userId, roles);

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
      coverUrl: true, type: true, platform: true, publishedAt: true,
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
    data = await Promise.all(data.map(async (p: any) => ({
      ...p,
      rating: ratings.get(p.id) ?? { average: null, count: 0 },
      keyAvailability: await this.keys.publicAvailability(p),
    })));
    return {
      data,
      meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)), categories },
    };
  }

  /**
   * Resumo público de produto (vitrine e relacionados): só campos
   * públicos, menor oferta ativa, nunca producerId/organizationId
   * crus nem qualquer dado de key.
   */
  private readonly publicSummarySelect = {
    id: true, name: true, slug: true, description: true, category: true,
    coverUrl: true, type: true, platform: true, publishedAt: true,
    producer: { select: { id: true, name: true } },
    offers: {
      where: { status: 'ACTIVE' }, orderBy: { price: 'asc' as const }, take: 1,
      select: { id: true, name: true, price: true },
    },
  };

  /** Hidrata resumos com avaliação real e disponibilidade de key, sem repetir produto. */
  private async summarizePublic(rows: any[]): Promise<Map<string, any>> {
    const unique = [...new Map(rows.map((r: any) => [r.id, r])).values()];
    const ratings = await this.engagement.ratingSummaries(unique.map((r: any) => r.id));
    const map = new Map<string, any>();
    await Promise.all(unique.map(async (r: any) => {
      map.set(r.id, {
        ...r,
        rating: ratings.get(r.id) ?? { average: null, count: 0 },
        keyAvailability: await this.keys.publicAvailability(r),
      });
    }));
    return map;
  }

  private async publicSummariesByIds(ids: string[]): Promise<Map<string, any>> {
    if (!ids.length) return new Map();
    const rows = await this.prisma.product.findMany({
      where: { id: { in: ids }, status: ProductStatus.PUBLISHED },
      select: this.publicSummarySelect,
    });
    return this.summarizePublic(rows);
  }

  /**
   * Vitrine pública agregada (GET /products/storefront): todas as
   * seções saem de dados reais do catálogo publicado. Sem venda real
   * não há "mais vendidos", sem avaliação não há "recomendados" —
   * seção sem dado volta vazia, nunca preenchida com número inventado.
   */
  async storefront() {
    const limit = STOREFRONT_SECTION_LIMIT;
    const [ratedRows, salesRows, newRows, categoryRows, programRows, producerProductRows, producerSalesRows] =
      await Promise.all([
        // Avaliados: média real desc, desempate por nº de avaliações,
        // recência e nome. Só avaliações visíveis de produto publicado.
        this.prisma.$queryRaw<Array<{ productId: string }>>`
          SELECT r."productId" AS "productId"
          FROM "ProductReview" r
          JOIN "Product" p ON p.id = r."productId"
          WHERE r."hiddenAt" IS NULL AND p.status = 'PUBLISHED'
          GROUP BY r."productId", p."publishedAt", p.name
          ORDER BY AVG(r.rating) DESC, COUNT(*) DESC,
                   p."publishedAt" DESC NULLS LAST, p.name ASC
          LIMIT ${limit}`,
        // Mais vendidos: só venda APPROVED de pedido não reembolsado,
        // de produto publicado, contagem real desc.
        this.prisma.$queryRaw<Array<{ productId: string; salesCount: number }>>`
          SELECT s."productId" AS "productId", COUNT(*)::int AS "salesCount"
          FROM "Sale" s
          JOIN "Product" p ON p.id = s."productId"
          JOIN "Order" o ON o.id = s."orderId"
          WHERE s.status = 'APPROVED' AND o.status <> 'REFUNDED'
            AND p.status = 'PUBLISHED'
          GROUP BY s."productId", p."publishedAt", p.name
          ORDER BY "salesCount" DESC, p."publishedAt" DESC NULLS LAST, p.name ASC
          LIMIT ${limit}`,
        // Lançamentos: publicado recentemente (sem publishedAt não dá
        // para afirmar recência, fica fora desta seção).
        this.prisma.product.findMany({
          where: { status: ProductStatus.PUBLISHED, publishedAt: { not: null } },
          select: this.publicSummarySelect,
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          take: limit,
        }),
        this.prisma.product.groupBy({
          by: ['category'], where: { status: ProductStatus.PUBLISHED }, _count: { _all: true },
        }),
        // Oportunidades de afiliado: programa ligado (enabled+active)
        // em produto publicado, mais recentes primeiro.
        this.prisma.affiliateProgram.findMany({
          where: { enabled: true, active: true, product: { status: ProductStatus.PUBLISHED } },
          select: {
            id: true, commissionType: true, commissionValue: true, approvalMode: true,
            product: { select: this.publicSummarySelect },
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
        }),
        this.prisma.product.groupBy({
          by: ['producerId'], where: { status: ProductStatus.PUBLISHED }, _count: { _all: true },
        }),
        // Vendas reais por produtor (mesmo critério de bestSellers:
        // APPROVED, sem reembolso, produto publicado).
        this.prisma.sale.groupBy({
          by: ['producerId'],
          where: {
            status: 'APPROVED',
            order: { status: { not: 'REFUNDED' } },
            product: { status: ProductStatus.PUBLISHED },
          },
          _count: { _all: true },
        }),
      ]);

    const ratedIds = ratedRows.map((r) => r.productId);
    // Destaques: prefere avaliação real; faltando avaliado para fechar
    // a seção, completa com os publicados mais recentes (sem repetir).
    let featuredIds = [...ratedIds];
    if (featuredIds.length < limit) {
      const fill = await this.prisma.product.findMany({
        where: {
          status: ProductStatus.PUBLISHED,
          ...(ratedIds.length ? { id: { notIn: ratedIds } } : {}),
        },
        select: { id: true },
        orderBy: [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
        take: limit - featuredIds.length,
      });
      featuredIds = [...featuredIds, ...fill.map((p: any) => p.id)];
    }

    const summaries = await this.publicSummariesByIds([
      ...new Set([
        ...featuredIds,
        ...salesRows.map((r) => r.productId),
        ...newRows.map((r: any) => r.id),
        ...programRows.map((r: any) => r.product.id),
      ]),
    ]);
    const pick = (ids: string[]) => ids.map((id) => summaries.get(id)).filter(Boolean);

    // Produtores em destaque: só quem tem venda real ou produto
    // publicado, com contagens reais dos dois lados.
    const producerStats = new Map<string, { productsCount: number; salesCount: number }>();
    for (const row of producerProductRows as any[]) {
      producerStats.set(row.producerId, { productsCount: row._count._all, salesCount: 0 });
    }
    for (const row of producerSalesRows as any[]) {
      const stats = producerStats.get(row.producerId) ?? { productsCount: 0, salesCount: 0 };
      stats.salesCount = row._count._all;
      producerStats.set(row.producerId, stats);
    }
    const rankedProducerIds = [...producerStats.entries()]
      .filter(([, s]) => s.productsCount > 0 || s.salesCount > 0)
      .sort((a, b) => b[1].salesCount - a[1].salesCount || b[1].productsCount - a[1].productsCount)
      .slice(0, limit)
      .map(([id]) => id);
    const producerUsers = rankedProducerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: rankedProducerIds }, deletedAt: null, status: 'ACTIVE' },
          select: { id: true, name: true, profile: { select: { name: true } } },
        })
      : [];
    const producerById = new Map((producerUsers as any[]).map((u: any) => [u.id, u]));
    const featuredProducers = rankedProducerIds
      .filter((id) => producerById.has(id))
      .map((id) => {
        const user = producerById.get(id);
        const stats = producerStats.get(id)!;
        return {
          id,
          name: user.profile?.name?.trim() || user.name,
          productsCount: stats.productsCount,
          salesCount: stats.salesCount,
        };
      });

    return {
      featured: pick(featuredIds),
      bestSellers: salesRows
        .map((r) => {
          const summary = summaries.get(r.productId);
          return summary ? { ...summary, salesCount: r.salesCount } : null;
        })
        .filter(Boolean),
      newReleases: pick(newRows.map((r: any) => r.id)),
      // Recomendados: só produto com avaliação real (ratedRows já é isso).
      recommended: pick(ratedIds),
      categories: (categoryRows as any[])
        .map((r: any) => ({ name: r.category, count: r._count._all }))
        .sort((a: any, b: any) => b.count - a.count || a.name.localeCompare(b.name)),
      affiliateOpportunities: (programRows as any[])
        .map((program: any) => {
          const product = summaries.get(program.product.id);
          if (!product) return null;
          return {
            id: program.id,
            commissionType: program.commissionType,
            commissionValue: program.commissionValue,
            approvalMode: program.approvalMode,
            // Prazo para a comissão do afiliado ficar sacável
            // (janela de reembolso/chargeback) — não é garantia
            // de compra para o cliente.
            commissionGuaranteeDays: commissionGuaranteeDays(),
            product,
          };
        })
        .filter(Boolean),
      featuredProducers,
    };
  }

  /** Produto publicado por slug (página pública /product/[slug] e SEO). */
  async publicBySlug(slug: string) {
    const product = await this.prisma.product.findFirst({
      where: { slug, status: ProductStatus.PUBLISHED },
      select: {
        id: true, name: true, slug: true, description: true, category: true,
        coverUrl: true, type: true, platform: true, publishedAt: true, updatedAt: true,
        producer: { select: { id: true, name: true, profile: { select: { name: true } } } },
        offers: {
          where: { status: 'ACTIVE' }, orderBy: { price: 'asc' },
          select: { id: true, name: true, price: true },
        },
      },
    });
    if (!product) throw new NotFoundException('Produto não encontrado.');

    // Relacionados: mesma categoria primeiro (recentes), completa com
    // publicados recentes de outras categorias; nunca o próprio
    // produto, nunca rascunho/arquivado, no máximo 6.
    const sameCategory = await this.prisma.product.findMany({
      where: {
        status: ProductStatus.PUBLISHED,
        category: { equals: product.category, mode: 'insensitive' },
        id: { not: product.id },
      },
      select: this.publicSummarySelect,
      orderBy: [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: 6,
    });
    let relatedRows = sameCategory as any[];
    if (relatedRows.length < 6) {
      const fill = await this.prisma.product.findMany({
        where: {
          status: ProductStatus.PUBLISHED,
          id: { notIn: [product.id, ...relatedRows.map((r: any) => r.id)] },
        },
        select: this.publicSummarySelect,
        orderBy: [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
        take: 6 - relatedRows.length,
      });
      relatedRows = [...relatedRows, ...(fill as any[])];
    }
    const relatedSummaries = await this.summarizePublic(relatedRows);
    const related = relatedRows.map((r: any) => relatedSummaries.get(r.id)).filter(Boolean);

    // Programa de afiliado só aparece ligado (enabled+active).
    // commissionGuaranteeDays é o prazo da comissão do afiliado
    // (COMMISSION_GUARANTEE_DAYS), não garantia de compra: sem
    // programa, nenhum prazo é exposto para não inventar garantia.
    const program = await this.prisma.affiliateProgram.findFirst({
      where: { productId: product.id, enabled: true, active: true },
      select: {
        id: true, commissionType: true, commissionValue: true,
        approvalMode: true, rules: true,
      },
    });

    return {
      ...product,
      rating: await this.engagement.ratingSummary(product.id),
      keyAvailability: await this.keys.publicAvailability(product),
      related,
      affiliateProgram: program
        ? { ...program, commissionGuaranteeDays: commissionGuaranteeDays() }
        : null,
    };
  }
}
