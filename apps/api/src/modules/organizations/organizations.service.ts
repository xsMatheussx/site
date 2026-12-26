import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationRole, UserRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { MailService } from '../mail/mail.service';
import {
  CreateOrganizationDto,
  InviteMemberDto,
  UpdateOrganizationDto,
} from './dto/organization.dto';

const INVITATION_DAYS = 7;
const ROLE_RANK: Record<OrganizationRole, number> = {
  MEMBER: 1,
  ADMIN: 2,
  OWNER: 3,
};

type ProductTenantRef = { producerId: string; organizationId: string };

/**
 * Multi-tenant: a organização é o tenant. Todo acesso a dado de
 * produtor passa por membership aqui no backend — esconder no
 * frontend nunca é a barreira. Quem não é membro recebe 404 na
 * organização (não confirma existência para fora do tenant).
 */
@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  private hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  private slugify(name: string) {
    const base = name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return base.length >= 3 ? base : `org-${randomBytes(4).toString('hex')}`;
  }

  private async uniqueSlug(wanted: string) {
    let slug = wanted;
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await this.prisma.organization.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!existing) return slug;
      slug = `${wanted}-${randomBytes(3).toString('hex')}`;
    }
    throw new ConflictException('Não foi possível gerar um slug único.');
  }

  /** Membership do usuário na organização, ou null. */
  async membershipOf(userId: string, organizationId: string) {
    return this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
  }

  /** Ids das organizações das quais o usuário é membro (escopo de queries). */
  async organizationIdsForUser(userId: string): Promise<string[]> {
    const rows = await this.prisma.membership.findMany({
      where: { userId },
      select: { organizationId: true },
    });
    return rows.map((r) => r.organizationId);
  }

  private async requireMembership(
    userId: string,
    organizationId: string,
    minRole: OrganizationRole = OrganizationRole.MEMBER,
    platformRoles: UserRole[] = [],
  ) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
    });
    if (!organization) throw new NotFoundException('Organização não encontrada.');
    const membership = await this.membershipOf(userId, organizationId);
    if (!membership) {
      // Admin da plataforma enxerga para suporte/moderação, mas não
      // ganha papel dentro do tenant (escrita continua do tenant).
      if (platformRoles.includes(UserRole.ADMIN) && minRole === OrganizationRole.MEMBER) {
        return { organization, membership: null };
      }
      throw new NotFoundException('Organização não encontrada.');
    }
    if (ROLE_RANK[membership.role] < ROLE_RANK[minRole]) {
      throw new ForbiddenException('Permissão insuficiente nesta organização.');
    }
    return { organization, membership };
  }

  /**
   * Mesma barreira de tenant para módulos vizinhos (integrações):
   * não-membro recebe 404, papel insuficiente recebe 403.
   */
  async assertMembership(
    userId: string,
    organizationId: string,
    minRole: OrganizationRole = OrganizationRole.MEMBER,
  ) {
    return this.requireMembership(userId, organizationId, minRole);
  }

  /**
   * Acesso a produto do tenant: dono (producerId), membro da
   * organização (leitura para MEMBER, escrita para ADMIN/OWNER) ou
   * admin da plataforma. Fora disso, 403 — mesmo padrão dos serviços
   * de produto/oferta/cupom que já existiam.
   */
  async assertProductAccess(
    product: ProductTenantRef,
    userId: string,
    platformRoles: UserRole[],
    write: boolean,
  ) {
    if (product.producerId === userId || platformRoles.includes(UserRole.ADMIN)) return;
    const membership = await this.membershipOf(userId, product.organizationId);
    if (!membership) throw new ForbiddenException('Você não possui este produto.');
    if (write && ROLE_RANK[membership.role] < ROLE_RANK[OrganizationRole.ADMIN]) {
      throw new ForbiddenException('Apenas administradores da organização podem alterar produtos.');
    }
  }

  /**
   * Organização pessoal do produtor: criada no backfill para quem já
   * existia e sob demanda para quem vira produtor depois. Idempotente.
   */
  async ensurePersonalOrganization(userId: string) {
    const owned = await this.prisma.membership.findFirst({
      where: { userId, role: OrganizationRole.OWNER },
      orderBy: { createdAt: 'asc' },
      include: { organization: true },
    });
    if (owned) return owned.organization;

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    const slug = await this.uniqueSlug(`org-${userId}`);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.create({
          data: {
            name: user.name?.trim() || 'Minha organização',
            slug,
            createdById: userId,
          },
        });
        await tx.membership.create({
          data: { organizationId: organization.id, userId, role: OrganizationRole.OWNER },
        });
        await tx.auditLog.create({
          data: {
            userId,
            action: 'organization.created',
            entity: 'Organization',
            entityId: organization.id,
            organizationId: organization.id,
            metadata: { personal: true },
          } as any, // organizationId: entra no client no próximo prisma generate
        });
        return organization;
      });
    } catch (error: any) {
      // Corrida entre duas chamadas simultâneas: a outra venceu e a
      // organização pessoal já existe.
      if (error?.code === 'P2002') {
        const retry = await this.prisma.membership.findFirst({
          where: { userId, role: OrganizationRole.OWNER },
          include: { organization: true },
        });
        if (retry) return retry.organization;
      }
      throw error;
    }
  }

  async create(userId: string, dto: CreateOrganizationDto) {
    if (dto.slug) {
      const existing = await this.prisma.organization.findUnique({
        where: { slug: dto.slug },
        select: { id: true },
      });
      if (existing) throw new ConflictException('Slug já está em uso.');
    }
    const slug = dto.slug ?? (await this.uniqueSlug(this.slugify(dto.name)));
    const organization = await this.prisma.$transaction(async (tx) => {
      const created = await tx.organization.create({
        data: { name: dto.name.trim(), slug, createdById: userId },
      });
      await tx.membership.create({
        data: { organizationId: created.id, userId, role: OrganizationRole.OWNER },
      });
      // Membro de organização produtora precisa do papel PRODUCER para
      // usar as rotas de produto; o papel de plataforma não substitui
      // a membership, só libera a rota.
      const user = await tx.user.findUnique({ where: { id: userId }, select: { roles: true } });
      if (user && !user.roles.includes(UserRole.PRODUCER)) {
        await tx.user.update({
          where: { id: userId },
          data: { roles: { push: UserRole.PRODUCER } },
        });
      }
      await tx.auditLog.create({
        data: {
          userId,
          action: 'organization.created',
          entity: 'Organization',
          entityId: created.id,
          organizationId: created.id,
          metadata: { slug: created.slug },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
      return created;
    });
    return { ...organization, myRole: OrganizationRole.OWNER };
  }

  async listMine(userId: string, query: ListQueryDto) {
    const term = query.q?.trim();
    const page = await paginate(
      this.prisma.membership as any,
      {
        where: {
          userId,
          ...(term
            ? { organization: { name: { contains: term, mode: 'insensitive' } } }
            : {}),
        },
        include: {
          organization: {
            include: { _count: { select: { memberships: true, products: true } } },
          },
        },
        orderBy: { createdAt: 'asc' },
      },
      query,
    );
    return {
      data: page.data.map((m: any) => ({ ...m.organization, myRole: m.role })),
      meta: page.meta,
    };
  }

  async get(userId: string, organizationId: string, platformRoles: UserRole[]) {
    const { organization, membership } = await this.requireMembership(
      userId,
      organizationId,
      OrganizationRole.MEMBER,
      platformRoles,
    );
    const counts = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { _count: { select: { memberships: true, products: true, sales: true } } },
    });
    return { ...organization, myRole: membership?.role ?? null, counts: counts?._count };
  }

  async update(
    userId: string,
    organizationId: string,
    dto: UpdateOrganizationDto,
  ) {
    const { organization } = await this.requireMembership(
      userId,
      organizationId,
      OrganizationRole.ADMIN,
    );
    if (dto.slug && dto.slug !== organization.slug) {
      const existing = await this.prisma.organization.findUnique({
        where: { slug: dto.slug },
        select: { id: true },
      });
      if (existing) throw new ConflictException('Slug já está em uso.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.organization.update({
        where: { id: organizationId },
        data: {
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.slug ? { slug: dto.slug } : {}),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: 'organization.updated',
          entity: 'Organization',
          entityId: organizationId,
          organizationId: organizationId,
          metadata: { name: row.name, slug: row.slug },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
      return row;
    });
    return updated;
  }

  async listMembers(userId: string, organizationId: string, query: ListQueryDto) {
    await this.requireMembership(userId, organizationId);
    const term = query.q?.trim();
    const page = await paginate(
      this.prisma.membership as any,
      {
        where: {
          organizationId,
          ...(term
            ? {
                user: {
                  OR: [
                    { name: { contains: term, mode: 'insensitive' } },
                    { email: { contains: term, mode: 'insensitive' } },
                  ],
                },
              }
            : {}),
        },
        include: {
          user: { select: { id: true, name: true, email: true, status: true } },
        },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      },
      query,
    );
    return page;
  }

  private async ownerCount(organizationId: string) {
    return this.prisma.membership.count({
      where: { organizationId, role: OrganizationRole.OWNER },
    });
  }

  async updateMemberRole(
    actorId: string,
    organizationId: string,
    memberUserId: string,
    role: OrganizationRole,
  ) {
    await this.requireMembership(actorId, organizationId, OrganizationRole.OWNER);
    const target = await this.membershipOf(memberUserId, organizationId);
    if (!target) throw new NotFoundException('Membro não encontrado nesta organização.');
    if (
      target.role === OrganizationRole.OWNER &&
      role !== OrganizationRole.OWNER &&
      (await this.ownerCount(organizationId)) <= 1
    ) {
      throw new BadRequestException('A organização precisa de pelo menos um OWNER.');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.membership.update({
        where: { id: target.id },
        data: { role },
        include: { user: { select: { id: true, name: true, email: true } } },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'organization.member_role_changed',
          entity: 'Organization',
          entityId: organizationId,
          organizationId: organizationId,
          metadata: { memberUserId, from: target.role, to: role },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
      return row;
    });
    return updated;
  }

  async removeMember(actorId: string, organizationId: string, memberUserId: string) {
    const selfLeave = actorId === memberUserId;
    const { membership: actor } = await this.requireMembership(
      actorId,
      organizationId,
      selfLeave ? OrganizationRole.MEMBER : OrganizationRole.ADMIN,
    );
    const target = await this.membershipOf(memberUserId, organizationId);
    if (!target) throw new NotFoundException('Membro não encontrado nesta organização.');
    if (!selfLeave && actor?.role !== OrganizationRole.OWNER && target.role === OrganizationRole.OWNER) {
      throw new ForbiddenException('Apenas um OWNER pode remover outro OWNER.');
    }
    if (
      target.role === OrganizationRole.OWNER &&
      (await this.ownerCount(organizationId)) <= 1
    ) {
      throw new BadRequestException(
        'O único OWNER não pode sair nem ser removido. Promova outro membro antes.',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.membership.delete({ where: { id: target.id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: selfLeave ? 'organization.member_left' : 'organization.member_removed',
          entity: 'Organization',
          entityId: organizationId,
          organizationId: organizationId,
          metadata: { memberUserId, role: target.role },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
    });
    return { ok: true };
  }

  async invite(actorId: string, organizationId: string, dto: InviteMemberDto) {
    const { organization } = await this.requireMembership(
      actorId,
      organizationId,
      OrganizationRole.ADMIN,
    );
    const role = dto.role ?? OrganizationRole.MEMBER;
    if (role === OrganizationRole.OWNER) {
      throw new BadRequestException(
        'Convite não concede OWNER. Convide como ADMIN/MEMBER e promova depois.',
      );
    }
    const email = dto.email.trim().toLowerCase();
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingUser && (await this.membershipOf(existingUser.id, organizationId))) {
      throw new ConflictException('Este e-mail já é membro da organização.');
    }
    const token = randomBytes(32).toString('base64url');
    const invitation = await this.prisma.$transaction(async (tx) => {
      // Um convite pendente por e-mail/organização: o novo revoga o anterior.
      await tx.organizationInvitation.updateMany({
        where: { organizationId, email, status: 'PENDING' },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      const created = await tx.organizationInvitation.create({
        data: {
          organizationId,
          email,
          role,
          tokenHash: this.hashToken(token),
          invitedById: actorId,
          expiresAt: new Date(Date.now() + INVITATION_DAYS * 86400000),
        },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'organization.invitation_created',
          entity: 'Organization',
          entityId: organizationId,
          organizationId: organizationId,
          metadata: { invitationId: created.id, email, role },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
      return created;
    });
    const origin = (process.env.WEB_ORIGIN ?? '').split(',')[0]?.trim();
    const link = origin
      ? `${origin}/organizations/invitations/accept?token=${token}`
      : `token de convite: ${token}`;
    await this.mail.send(
      email,
      `Convite para a organização ${organization.name} na TZ Store`,
      `Você foi convidado(a) para entrar na organização "${organization.name}" na TZ Store como ${role}.\n\n` +
        `Entre com este e-mail e aceite o convite em até ${INVITATION_DAYS} dias:\n${link}\n\n` +
        'Se você não esperava este convite, ignore este e-mail.',
      { dedupeKey: `org-invitation:${invitation.id}` },
    );
    return {
      id: invitation.id,
      organizationId,
      email,
      role,
      status: invitation.status,
      expiresAt: invitation.expiresAt,
      // Mesmo padrão dos tokens de conta: só fora de produção e com opt-in.
      devToken:
        process.env.EXPOSE_DEV_TOKENS === 'true' && process.env.NODE_ENV !== 'production'
          ? token
          : undefined,
    };
  }

  async listInvitations(actorId: string, organizationId: string, query: ListQueryDto) {
    await this.requireMembership(actorId, organizationId, OrganizationRole.ADMIN);
    return paginate(
      this.prisma.organizationInvitation as any,
      {
        where: { organizationId },
        select: {
          id: true, email: true, role: true, status: true,
          expiresAt: true, acceptedAt: true, revokedAt: true, createdAt: true,
          invitedBy: { select: { id: true, name: true, email: true } },
        },
        orderBy: { createdAt: 'desc' },
      },
      query,
    );
  }

  async revokeInvitation(actorId: string, organizationId: string, invitationId: string) {
    await this.requireMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const invitation = await this.prisma.organizationInvitation.findFirst({
      where: { id: invitationId, organizationId },
    });
    if (!invitation) throw new NotFoundException('Convite não encontrado.');
    if (invitation.status !== 'PENDING') {
      throw new BadRequestException('Este convite não está mais pendente.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationInvitation.update({
        where: { id: invitationId },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          action: 'organization.invitation_revoked',
          entity: 'Organization',
          entityId: organizationId,
          organizationId: organizationId,
          metadata: { invitationId, email: invitation.email },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
    });
    return { ok: true };
  }

  async acceptInvitation(userId: string, token: string) {
    const invitation = await this.prisma.organizationInvitation.findUnique({
      where: { tokenHash: this.hashToken(token) },
      include: { organization: { select: { id: true, name: true, slug: true } } },
    });
    if (!invitation || invitation.status !== 'PENDING') {
      throw new NotFoundException('Convite inválido ou já utilizado.');
    }
    if (invitation.expiresAt <= new Date()) {
      throw new BadRequestException('Este convite expirou. Peça um novo convite.');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, roles: true, status: true },
    });
    if (!user || user.status !== 'ACTIVE') throw new ForbiddenException('Conta inativa.');
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) {
      throw new ForbiddenException('Este convite foi enviado para outro e-mail.');
    }
    if (await this.membershipOf(userId, invitation.organizationId)) {
      throw new ConflictException('Você já é membro desta organização.');
    }
    const membership = await this.prisma.$transaction(async (tx) => {
      const created = await tx.membership.create({
        data: {
          organizationId: invitation.organizationId,
          userId,
          role: invitation.role,
        },
      });
      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: { status: 'ACCEPTED', acceptedAt: new Date() },
      });
      if (!user.roles.includes(UserRole.PRODUCER)) {
        await tx.user.update({
          where: { id: userId },
          data: { roles: { push: UserRole.PRODUCER } },
        });
      }
      await tx.auditLog.create({
        data: {
          userId,
          action: 'organization.invitation_accepted',
          entity: 'Organization',
          entityId: invitation.organizationId,
          organizationId: invitation.organizationId,
          metadata: { invitationId: invitation.id, role: invitation.role },
        } as any, // organizationId: entra no client no próximo prisma generate
      });
      return created;
    });
    return {
      organization: invitation.organization,
      membership: { id: membership.id, role: membership.role },
    };
  }
}
