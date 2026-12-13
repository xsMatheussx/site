import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { LEGAL_VERSIONS } from '../../common/legal';
import { toCsv } from '../../common/csv/csv';
import { INVALID_DOCUMENT_MESSAGE, maskDocument, parseDocument } from '../../common/document';
import { missingPayoutData } from '../../common/payout-data';
import {
  decryptSecret, encryptSecret, generateRecoveryCodes, generateTotpSecret,
  hashRecoveryCode, otpauthUrl, verifyTotp,
} from '../../common/totp';

@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  async createEmailVerification(userId: string) {
    const token = randomBytes(32).toString('base64url');
    await this.prisma.emailVerificationToken.create({
      data: { userId, tokenHash: this.hash(token), expiresAt: new Date(Date.now() + 24 * 3600 * 1000) },
    });
    return token;
  }

  async sendEmailVerification(userId: string, email: string) {
    const token = await this.createEmailVerification(userId);
    await this.mail.sendEmailVerification(email, token);
    return token;
  }

  async requestPasswordReset(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Resposta idêntica exista ou não a conta (anti-enumeração).
    if (!user) return { ok: true };
    const token = randomBytes(32).toString('base64url');
    await this.prisma.passwordResetToken.create({
      data: { userId: user.id, tokenHash: this.hash(token), expiresAt: new Date(Date.now() + 30 * 60 * 1000) },
    });
    await this.mail.sendPasswordReset(email, token);
    return { ok: true, devToken: process.env.EXPOSE_DEV_TOKENS === 'true' && process.env.NODE_ENV !== 'production' ? token : undefined };
  }

  async reset(token: string, passwordHash: string) {
    const record = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash: this.hash(token) } });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new UnauthorizedException('Token inválido ou expirado.');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
      this.prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      // Trocar a senha encerra as sessões existentes.
      this.prisma.refreshSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    return { ok: true };
  }

  /** Dados da conta para as telas de perfil/configurações (sem hash). */
  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, name: true, email: true, status: true, roles: true,
        emailVerifiedAt: true, pendingEmail: true, totpEnabledAt: true, createdAt: true,
        profile: {
          select: {
            name: true, bio: true, avatarUrl: true, phone: true,
            legalName: true, document: true, birthDate: true, zipCode: true,
            street: true, addressNumber: true, complement: true,
            neighborhood: true, city: true, state: true, pixKey: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');
    const { profile, ...rest } = user;
    return {
      ...rest,
      profile: profile
        ? { name: profile.name, bio: profile.bio, avatarUrl: profile.avatarUrl, phone: profile.phone }
        : null,
      payoutData: this.payoutDataView(profile),
    };
  }

  /** Dados de recebimento do próprio dono: documento mascarado. */
  private payoutDataView(profile: any) {
    const missing = missingPayoutData(profile);
    return {
      complete: missing.length === 0,
      missing,
      legalName: profile?.legalName ?? null,
      documentMasked: maskDocument(profile?.document),
      documentType: parseDocument(profile?.document)?.type ?? null,
      birthDate: profile?.birthDate ?? null,
      zipCode: profile?.zipCode ?? null,
      street: profile?.street ?? null,
      addressNumber: profile?.addressNumber ?? null,
      complement: profile?.complement ?? null,
      neighborhood: profile?.neighborhood ?? null,
      city: profile?.city ?? null,
      state: profile?.state ?? null,
      pixKey: profile?.pixKey ?? null,
    };
  }

  async payoutData(userId: string) {
    const profile = await this.prisma.profile.findUnique({ where: { userId } });
    return this.payoutDataView(profile);
  }

  /**
   * Salva os dados de recebimento (produtor/afiliado). Valida o
   * documento pelos dígitos verificadores e guarda só os dígitos.
   * Aceita preenchimento parcial; a resposta diz o que ainda falta
   * para poder sacar.
   */
  async updatePayoutData(userId: string, dto: Record<string, unknown>) {
    const text = (key: string, max: number) => {
      const value = dto[key];
      if (value === undefined) return undefined;
      const trimmed = String(value ?? '').trim().slice(0, max);
      return trimmed || null;
    };
    const data: Record<string, unknown> = {
      legalName: text('legalName', 160),
      zipCode: text('zipCode', 12)?.replace(/\D/g, '') || (dto.zipCode === undefined ? undefined : null),
      street: text('street', 200),
      addressNumber: text('addressNumber', 20),
      complement: text('complement', 120),
      neighborhood: text('neighborhood', 120),
      city: text('city', 120),
      state: text('state', 2)?.toUpperCase(),
      pixKey: text('pixKey', 200),
    };
    if (dto.document !== undefined) {
      const document = parseDocument(dto.document);
      if (!document) throw new BadRequestException(INVALID_DOCUMENT_MESSAGE);
      data.document = document.digits;
    }
    if (dto.birthDate !== undefined) {
      const birthDate = dto.birthDate ? new Date(String(dto.birthDate)) : null;
      if (birthDate && (Number.isNaN(birthDate.getTime()) || birthDate > new Date())) {
        throw new BadRequestException('Informe uma data de nascimento válida.');
      }
      data.birthDate = birthDate;
    }
    for (const key of Object.keys(data)) {
      if (data[key] === undefined) delete data[key];
    }
    const profile = await this.prisma.profile.upsert({
      where: { userId },
      update: data as any,
      create: { userId, ...(data as any) },
    });
    return this.payoutDataView(profile);
  }

  async updateProfile(userId: string, dto: { name?: string; bio?: string; phone?: string; avatarUrl?: string }) {
    const profileData = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.bio !== undefined ? { bio: dto.bio.trim() || null } : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone.trim() || null } : {}),
      ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl.trim() || null } : {}),
    };
    await this.prisma.$transaction([
      ...(dto.name !== undefined
        ? [this.prisma.user.update({ where: { id: userId }, data: { name: dto.name.trim() } })]
        : []),
      this.prisma.profile.upsert({
        where: { userId },
        update: profileData,
        create: { userId, ...profileData },
      }),
    ]);
    return this.me(userId);
  }

  /** Troca autenticada: exige a senha atual e encerra as sessões de refresh. */
  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await argon2.verify(user.passwordHash, currentPassword))) {
      throw new UnauthorizedException('Senha atual incorreta.');
    }
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      this.prisma.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    return { ok: true };
  }

  /** Sessões de refresh ativas (sem token/hash; sem IP/dispositivo no schema). */
  async sessions(userId: string) {
    return this.prisma.refreshSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, createdAt: true, expiresAt: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async revokeSession(userId: string, sessionId: string) {
    const result = await this.prisma.refreshSession.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new NotFoundException('Sessão não encontrada.');
    return { ok: true };
  }

  async revokeAllSessions(userId: string) {
    const result = await this.prisma.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { ok: true, revoked: result.count };
  }

  async resendEmailVerification(userId: string) {
    const user = await this.me(userId);
    if (user.emailVerifiedAt) return { ok: true, alreadyVerified: true };
    const token = await this.sendEmailVerification(userId, user.email);
    return { ok: true, devToken: process.env.EXPOSE_DEV_TOKENS === 'true' && process.env.NODE_ENV !== 'production' ? token : undefined };
  }

  async verifyEmail(token: string) {
    const record = await this.prisma.emailVerificationToken.findUnique({ where: { tokenHash: this.hash(token) } });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new UnauthorizedException('Token inválido ou expirado.');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: new Date() } }),
      this.prisma.emailVerificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    ]);
    return { ok: true };
  }

  /** Histórico de pagamentos do comprador (pedidos vinculados à conta). */
  async payments(userId: string, query: ListQueryDto) {
    const term = query.q?.trim();
    const page = await paginate(this.prisma.order as never, {
      where: {
        customer: { userId },
        ...(term
          ? {
              OR: [
                { product: { name: { contains: term, mode: 'insensitive' as const } } },
                { product: { slug: { contains: term, mode: 'insensitive' as const } } },
                { couponCode: { contains: term, mode: 'insensitive' as const } },
                { payment: { method: { contains: term, mode: 'insensitive' as const } } },
              ],
            }
          : {}),
      },
      select: {
        id: true, status: true, subtotal: true, discount: true, total: true,
        currency: true, couponCode: true, createdAt: true,
        product: { select: { id: true, name: true, slug: true, coverUrl: true } },
        // Nunca expor rawResponse do gateway.
        payment: { select: { id: true, status: true, method: true, provider: true, amount: true, paidAt: true, createdAt: true } },
      },
      orderBy: { createdAt: 'desc' },
    }, query);
    return {
      ...page,
      data: (page.data as any[]).map((order) => ({
        ...order,
        name: order.product?.name,
        method: order.payment?.method ?? null,
        paymentStatus: order.payment?.status ?? null,
        amount: order.payment?.amount ?? order.total,
        paidAt: order.payment?.paidAt ?? null,
      })),
    };
  }

  private async requirePassword(userId: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.status !== 'ACTIVE' || !(await argon2.verify(user.passwordHash, password ?? ''))) {
      throw new UnauthorizedException('Senha atual incorreta.');
    }
    return user;
  }

  /**
   * Troca de e-mail: exige senha atual, envia confirmação para o NOVO
   * endereço e só troca quando o link é confirmado. O e-mail atual
   * continua valendo até lá.
   */
  async requestEmailChange(userId: string, newEmailRaw: string, currentPassword: string) {
    const user = await this.requirePassword(userId, currentPassword);
    const newEmail = String(newEmailRaw ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      throw new BadRequestException('Informe um e-mail válido.');
    }
    if (newEmail === user.email) throw new BadRequestException('Este já é o e-mail da sua conta.');
    const taken = await this.prisma.user.findUnique({ where: { email: newEmail } });
    if (taken) throw new ConflictException('Este e-mail já está em uso.');
    const token = randomBytes(32).toString('base64url');
    await this.prisma.$transaction([
      this.prisma.emailChangeToken.updateMany({
        where: { userId, usedAt: null },
        data: { usedAt: new Date() },
      }),
      this.prisma.emailChangeToken.create({
        data: { userId, newEmail, tokenHash: this.hash(token), expiresAt: new Date(Date.now() + 24 * 3600 * 1000) },
      }),
      this.prisma.user.update({ where: { id: userId }, data: { pendingEmail: newEmail } }),
    ]);
    await this.mail.sendEmailChange(newEmail, token);
    return { ok: true, pendingEmail: newEmail, devToken: process.env.EXPOSE_DEV_TOKENS === 'true' && process.env.NODE_ENV !== 'production' ? token : undefined };
  }

  async confirmEmailChange(token: string) {
    const record = await this.prisma.emailChangeToken.findUnique({
      where: { tokenHash: this.hash(String(token ?? '')) },
      include: { user: true },
    });
    if (!record || record.usedAt || record.expiresAt < new Date() || record.user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Link inválido ou expirado.');
    }
    const taken = await this.prisma.user.findUnique({ where: { email: record.newEmail } });
    if (taken && taken.id !== record.userId) {
      throw new ConflictException('Este e-mail já está em uso.');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        data: { email: record.newEmail, pendingEmail: null, emailVerifiedAt: new Date() },
      }),
      this.prisma.emailChangeToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      // Compras vinculadas acompanham o novo e-mail (pedidos preservados).
      this.prisma.customer.updateMany({
        where: { userId: record.userId },
        data: { email: record.newEmail },
      }),
      // Trocar o e-mail encerra as sessões de renovação.
      this.prisma.refreshSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.auditLog.create({
        data: { userId: record.userId, action: 'account.email.changed', entity: 'User', entityId: record.userId },
      }),
    ]);
    return { ok: true, email: record.newEmail };
  }

  /**
   * Exclusão de conta: anonimização/soft-delete. Pedidos, vendas e
   * registros financeiros são preservados (obrigação fiscal/contábil),
   * mas sem dados pessoais. Acesso à biblioteca é revogado, produtos
   * publicados são arquivados e links de afiliado desativados.
   */
  async deleteAccount(userId: string, currentPassword: string) {
    const user = await this.requirePassword(userId, currentPassword);
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId } });
    if (affiliate) {
      const [openPayout, balance] = await Promise.all([
        this.prisma.payoutRequest.findFirst({
          where: { affiliateId: affiliate.id, status: { in: ['REQUESTED', 'APPROVED'] } },
        }),
        this.prisma.commission.aggregate({
          where: { affiliateId: affiliate.id, status: 'AVAILABLE' },
          _sum: { amount: true },
        }),
      ]);
      if (openPayout) {
        throw new ConflictException('Você tem um saque em andamento. Aguarde a conclusão antes de excluir a conta.');
      }
      if ((balance._sum.amount ?? 0) > 0) {
        throw new ConflictException('Você tem saldo de afiliado disponível. Solicite o saque antes de excluir a conta.');
      }
    }
    const anonymizedEmail = `deleted-${user.id}@deleted.tz.local`;
    const randomHash = await argon2.hash(randomBytes(32).toString('hex'), { type: argon2.argon2id });
    const customers = await this.prisma.customer.findMany({ where: { userId }, select: { id: true } });
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          email: anonymizedEmail,
          name: 'Conta excluída',
          passwordHash: randomHash,
          status: 'DELETED',
          deletedAt: new Date(),
          pendingEmail: null,
          emailVerifiedAt: null,
          totpSecret: null,
          totpEnabledAt: null,
        },
      }),
      this.prisma.profile.updateMany({
        where: { userId },
        data: {
          name: null, bio: null, phone: null, avatarUrl: null,
          legalName: null, document: null, birthDate: null, zipCode: null,
          street: null, addressNumber: null, complement: null,
          neighborhood: null, city: null, state: null, pixKey: null,
        },
      }),
      this.prisma.customer.updateMany({
        where: { userId },
        data: { name: 'Conta excluída', email: anonymizedEmail, document: null },
      }),
      this.prisma.access.updateMany({
        where: { customerId: { in: customers.map((c) => c.id) } },
        data: { status: 'REVOKED', revokedAt: new Date(), accessTokenHash: null },
      }),
      this.prisma.product.updateMany({
        where: { producerId: userId, status: 'PUBLISHED' },
        data: { status: 'ARCHIVED' },
      }),
      ...(affiliate
        ? [
            this.prisma.affiliateLink.updateMany({
              where: { affiliateId: affiliate.id },
              data: { status: 'INACTIVE' },
            }),
            this.prisma.affiliate.update({ where: { id: affiliate.id }, data: { status: 'INACTIVE' } }),
          ]
        : []),
      this.prisma.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.passwordResetToken.deleteMany({ where: { userId } }),
      this.prisma.emailVerificationToken.deleteMany({ where: { userId } }),
      this.prisma.emailChangeToken.deleteMany({ where: { userId } }),
      this.prisma.totpRecoveryCode.deleteMany({ where: { userId } }),
      this.prisma.totpChallenge.deleteMany({ where: { userId } }),
      this.prisma.auditLog.create({
        data: { userId, action: 'account.deleted', entity: 'User', entityId: userId },
      }),
    ]);
    return { ok: true };
  }

  // ---- LGPD: consentimentos e exportação dos próprios dados ----

  /** Consentimentos registrados do usuário (mais recentes primeiro). */
  async consents(userId: string) {
    return this.prisma.consent.findMany({
      where: { userId },
      select: { id: true, type: true, version: true, grantedAt: true, revokedAt: true },
      orderBy: { grantedAt: 'desc' },
    });
  }

  /** Liga/desliga o consentimento de marketing, com novo registro. */
  async setMarketingConsent(userId: string, granted: boolean) {
    const consent = await this.prisma.consent.create({
      data: {
        userId,
        type: 'MARKETING',
        version: LEGAL_VERSIONS.MARKETING,
        revokedAt: granted ? null : new Date(),
      },
      select: { id: true, type: true, version: true, grantedAt: true, revokedAt: true },
    });
    return { ok: true, marketingConsent: granted, consent };
  }

  /**
   * Exportação dos dados do próprio titular (LGPD, art. 18).
   * Escopo estrito: tudo filtrado pelo userId da sessão. Nunca inclui
   * segredos (hash de senha, TOTP, tokens, rawResponse do gateway,
   * storageKey de arquivos). Exige a senha atual por conter dados
   * pessoais e financeiros do próprio usuário (ex.: chave Pix).
   */
  async exportMyData(userId: string, currentPassword: string) {
    const user = await this.requirePassword(userId, currentPassword);
    const affiliate = await this.prisma.affiliate.findUnique({ where: { userId }, select: { id: true } });
    const [
      profile, paymentAccount, consents, customers, orders, accesses,
      products, sales, commissions, payouts, reviews, favorites,
      following, notifications, sessions, auditLogs,
    ] = await Promise.all([
      this.prisma.profile.findUnique({
        where: { userId },
        select: {
          name: true, bio: true, avatarUrl: true, phone: true, createdAt: true, updatedAt: true,
          legalName: true, document: true, birthDate: true, zipCode: true, street: true,
          addressNumber: true, complement: true, neighborhood: true, city: true, state: true, pixKey: true,
        },
      }),
      this.prisma.paymentAccount.findUnique({
        where: { userId },
        select: { provider: true, status: true, createdAt: true, updatedAt: true },
      }),
      this.consents(userId),
      this.prisma.customer.findMany({
        where: { userId },
        select: { id: true, name: true, email: true, document: true, createdAt: true },
      }),
      this.prisma.order.findMany({
        where: { customer: { userId } },
        select: {
          id: true, status: true, subtotal: true, discount: true, total: true,
          currency: true, couponCode: true, createdAt: true,
          product: { select: { id: true, name: true, slug: true } },
          payment: { select: { status: true, method: true, provider: true, amount: true, paidAt: true, createdAt: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.access.findMany({
        where: { customer: { userId } },
        select: {
          id: true, status: true, grantedAt: true, expiresAt: true, revokedAt: true,
          product: { select: { id: true, name: true, slug: true } },
        },
        orderBy: { grantedAt: 'desc' },
      }),
      this.prisma.product.findMany({
        where: { producerId: userId },
        select: {
          id: true, name: true, slug: true, description: true, category: true,
          type: true, status: true, publishedAt: true, createdAt: true, updatedAt: true,
          offers: { select: { id: true, name: true, price: true, active: true, startsAt: true, endsAt: true } },
          files: { select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.sale.findMany({
        where: { producerId: userId },
        select: { id: true, orderId: true, productId: true, amount: true, status: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      affiliate
        ? this.prisma.commission.findMany({
            where: { affiliateId: affiliate.id },
            select: { id: true, orderId: true, amount: true, status: true, availableAt: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
      this.prisma.payoutRequest.findMany({
        where: { OR: [{ producerId: userId }, ...(affiliate ? [{ affiliateId: affiliate.id }] : [])] },
        select: {
          id: true, kind: true, amount: true, currency: true, pixKey: true,
          status: true, rejectionReason: true, reviewedAt: true, paidAt: true, createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.productReview.findMany({
        where: { userId },
        select: { id: true, productId: true, rating: true, comment: true, createdAt: true, updatedAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.favorite.findMany({
        where: { userId },
        select: { id: true, createdAt: true, product: { select: { id: true, name: true, slug: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.producerFollow.findMany({
        where: { followerId: userId },
        select: { id: true, producerId: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.notification.findMany({
        where: { userId },
        select: { id: true, type: true, title: true, message: true, link: true, readAt: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.refreshSession.findMany({
        where: { userId },
        select: { id: true, createdAt: true, expiresAt: true, revokedAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.auditLog.findMany({
        where: { userId },
        select: { id: true, action: true, entity: true, entityId: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    await this.prisma.auditLog.create({
      data: { userId, action: 'account.data.exported', entity: 'User', entityId: userId },
    });
    return {
      exportedAt: new Date().toISOString(),
      account: {
        id: user.id, name: user.name, email: user.email, status: user.status,
        roles: user.roles, emailVerifiedAt: user.emailVerifiedAt,
        twoFactorEnabled: Boolean(user.totpEnabledAt),
        createdAt: user.createdAt, updatedAt: user.updatedAt,
      },
      profile, paymentAccount, consents, customers, orders, accesses,
      products, sales, commissions, payouts, reviews, favorites,
      followingProducers: following, notifications, sessions, auditLogs,
    };
  }

  /** Mesma exportação em CSV (uma linha por registro, com a seção). */
  async exportMyDataCsv(userId: string, currentPassword: string): Promise<string> {
    const data = await this.exportMyData(userId, currentPassword);
    const rows: unknown[][] = [];
    const push = (section: string, id: unknown, date: unknown, summary: unknown, amountCents?: unknown, status?: unknown) =>
      rows.push([section, id ?? '', date instanceof Date ? date.toISOString() : (date ?? ''), summary ?? '', amountCents ?? '', status ?? '']);
    push('conta', data.account.id, data.account.createdAt, `${data.account.name} <${data.account.email}>`, '', data.account.status);
    for (const c of data.consents) push('consentimento', c.id, c.grantedAt, `${c.type} versão ${c.version}`, '', c.revokedAt ? 'revogado' : 'vigente');
    for (const o of data.orders) push('pedido', o.id, o.createdAt, o.product?.name ?? '', o.total, o.status);
    for (const a of data.accesses) push('acesso', a.id, a.grantedAt, a.product?.name ?? '', '', a.status);
    for (const p of data.products) push('produto', p.id, p.createdAt, p.name, '', p.status);
    for (const s of data.sales) push('venda', s.id, s.createdAt, `produto ${s.productId}`, s.amount, s.status);
    for (const c of data.commissions) push('comissao', c.id, c.createdAt, `pedido ${c.orderId}`, c.amount, c.status);
    for (const p of data.payouts) push('saque', p.id, p.createdAt, p.kind, p.amount, p.status);
    for (const r of data.reviews) push('avaliacao', r.id, r.createdAt, `nota ${r.rating}: ${r.comment ?? ''}`, '', '');
    for (const f of data.favorites) push('favorito', f.id, f.createdAt, f.product?.name ?? '', '', '');
    for (const n of data.notifications) push('notificacao', n.id, n.createdAt, n.title, '', n.readAt ? 'lida' : 'não lida');
    return toCsv(['secao', 'id', 'data', 'resumo', 'valor_centavos', 'status'], rows);
  }

  // ---- 2FA (TOTP) ----

  async twoFactorStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { totpEnabledAt: true },
    });
    if (!user) throw new NotFoundException('Conta não encontrada.');
    const remaining = user.totpEnabledAt
      ? await this.prisma.totpRecoveryCode.count({ where: { userId, usedAt: null } })
      : 0;
    return { enabled: Boolean(user.totpEnabledAt), enabledAt: user.totpEnabledAt, recoveryCodesRemaining: remaining };
  }

  /** Gera segredo pendente; só ativa após confirmar um código válido. */
  async setupTwoFactor(userId: string, currentPassword: string) {
    const user = await this.requirePassword(userId, currentPassword);
    if (user.totpEnabledAt) throw new ConflictException('O 2FA já está ativo. Desative antes de reconfigurar.');
    const secret = generateTotpSecret();
    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: encryptSecret(secret), totpEnabledAt: null },
    });
    return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
  }

  async enableTwoFactor(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.totpSecret || user.totpEnabledAt) {
      throw new BadRequestException('Inicie a configuração do 2FA antes de ativar.');
    }
    const secret = decryptSecret(user.totpSecret);
    if (!secret || !verifyTotp(secret, code)) {
      throw new UnauthorizedException('Código inválido. Confira o aplicativo autenticador.');
    }
    const recoveryCodes = generateRecoveryCodes();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { totpEnabledAt: new Date() } }),
      this.prisma.totpRecoveryCode.deleteMany({ where: { userId } }),
      this.prisma.totpRecoveryCode.createMany({
        data: recoveryCodes.map((recovery) => ({ userId, codeHash: hashRecoveryCode(recovery) })),
      }),
      this.prisma.auditLog.create({
        data: { userId, action: 'account.2fa.enabled', entity: 'User', entityId: userId },
      }),
    ]);
    // Códigos de recuperação são exibidos uma única vez.
    return { ok: true, recoveryCodes };
  }

  async disableTwoFactor(userId: string, currentPassword: string, code: string) {
    const user = await this.requirePassword(userId, currentPassword);
    if (!user.totpEnabledAt || !user.totpSecret) {
      throw new BadRequestException('O 2FA não está ativo.');
    }
    if (!(await this.verifySecondFactor(userId, code))) {
      throw new UnauthorizedException('Código inválido.');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { totpSecret: null, totpEnabledAt: null } }),
      this.prisma.totpRecoveryCode.deleteMany({ where: { userId } }),
      this.prisma.auditLog.create({
        data: { userId, action: 'account.2fa.disabled', entity: 'User', entityId: userId },
      }),
    ]);
    return { ok: true };
  }

  /** Aceita código TOTP ou código de recuperação (consumido ao usar). */
  async verifySecondFactor(userId: string, code: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.totpSecret || !user.totpEnabledAt) return false;
    const secret = decryptSecret(user.totpSecret);
    if (secret && verifyTotp(secret, code)) return true;
    const recovery = await this.prisma.totpRecoveryCode.findUnique({
      where: { codeHash: hashRecoveryCode(String(code ?? '')) },
    });
    if (recovery && recovery.userId === userId && !recovery.usedAt) {
      await this.prisma.totpRecoveryCode.update({
        where: { id: recovery.id },
        data: { usedAt: new Date() },
      });
      return true;
    }
    return false;
  }
}
