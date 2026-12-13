import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../../database/prisma.service';
import { AccountService } from '../account/account.service';
import { SettingsService } from '../settings/settings.service';
import { admin2faRequired } from '../../config/env.validation';
import { LEGAL_VERSIONS } from '../../common/legal';

const REFRESH_DAYS = 30;

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService, private readonly users: UsersService, private readonly jwt: JwtService, private readonly account: AccountService, private readonly settings: SettingsService) {}

  private sanitize(user: any) {
    // Nunca devolver dados de recebimento (CPF/CNPJ, endereço, chave
    // Pix) nas respostas de sessão; eles vivem em /account/payout-data.
    const profile = user.profile
      ? { name: user.profile.name, avatarUrl: user.profile.avatarUrl, bio: user.profile.bio }
      : user.profile;
    return { id: user.id, email: user.email, status: user.status, roles: user.roles, profile };
  }
  private hashRefresh(token: string) { return createHash('sha256').update(token).digest('hex'); }

  async register(
    email: string,
    password: string,
    name: string,
    consent: { marketingConsent?: boolean; ip?: string; userAgent?: string } = {},
  ) {
    if (!(await this.settings.isEnabled('registrationsOpen'))) {
      throw new ForbiddenException('Os cadastros estão fechados no momento.');
    }
    const user = await this.users.create(email, password, name, [UserRole.BUYER]);
    // Registro de consentimento (LGPD): termos + privacidade aceitos no
    // cadastro, com a versão vigente; marketing guarda a escolha feita
    // (revokedAt preenchido = não autorizou). IP só como hash.
    const ipHash = consent.ip ? createHash('sha256').update(consent.ip).digest('hex') : null;
    const userAgent = consent.userAgent ? consent.userAgent.slice(0, 300) : null;
    await this.prisma.consent.createMany({
      data: [
        { userId: user.id, type: 'TERMS', version: LEGAL_VERSIONS.TERMS, ipHash, userAgent },
        { userId: user.id, type: 'PRIVACY', version: LEGAL_VERSIONS.PRIVACY, ipHash, userAgent },
        {
          userId: user.id,
          type: 'MARKETING',
          version: LEGAL_VERSIONS.MARKETING,
          ipHash,
          userAgent,
          revokedAt: consent.marketingConsent ? null : new Date(),
        },
      ],
    });
    const verificationToken = await this.account.sendEmailVerification(user.id, user.email);
    return { ...(await this.issueTokens(user)), verificationToken: process.env.EXPOSE_DEV_TOKENS === 'true' && process.env.NODE_ENV !== 'production' ? verificationToken : undefined };
  }

  async login(email: string, password: string) {
    const user = await this.users.findByEmail(email);
    if (!user || !(await this.users.verifyPassword(user.passwordHash, password)) || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }
    if (user.totpEnabledAt) {
      // Senha ok, mas falta o segundo fator: emite desafio de uso único
      // (5 minutos, máximo de 5 tentativas) em vez dos tokens.
      const challengeToken = randomBytes(32).toString('base64url');
      await this.prisma.totpChallenge.create({
        data: {
          userId: user.id,
          tokenHash: this.hashRefresh(challengeToken),
          expiresAt: new Date(Date.now() + 5 * 60 * 1000),
        },
      });
      return { requires2fa: true, challengeToken };
    }
    if (admin2faRequired() && user.roles.includes(UserRole.ADMIN)) {
      // ADMIN_2FA_REQUIRED: admin sem TOTP ativo não recebe sessão
      // plena (sem access/refresh). Recebe um token restrito de setup
      // (desafio com hash, 15 minutos, máximo de 5 tentativas) que só
      // serve para configurar e ativar o 2FA em /auth/2fa-setup/*.
      const setupToken = randomBytes(32).toString('base64url');
      await this.prisma.totpChallenge.create({
        data: {
          userId: user.id,
          tokenHash: this.hashRefresh(setupToken),
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        },
      });
      return {
        requires2faSetup: true,
        setupToken,
        message:
          'Contas administrativas exigem 2FA. Configure o aplicativo autenticador para concluir o login.',
      };
    }
    return this.issueTokens(user);
  }

  /** Valida o token restrito de setup de 2FA do admin (sem sessão). */
  private async requireSetupChallenge(setupToken: string) {
    const challenge = await this.prisma.totpChallenge.findUnique({
      where: { tokenHash: this.hashRefresh(String(setupToken ?? '')) },
      include: { user: { include: { profile: true } } },
    });
    if (
      !challenge ||
      challenge.usedAt ||
      challenge.expiresAt <= new Date() ||
      challenge.user.status !== 'ACTIVE' ||
      !admin2faRequired() ||
      !challenge.user.roles.includes(UserRole.ADMIN) ||
      challenge.user.totpEnabledAt
    ) {
      throw new UnauthorizedException('Sessão de configuração expirada. Faça login novamente.');
    }
    if (challenge.attempts >= 5) {
      await this.prisma.totpChallenge.update({ where: { id: challenge.id }, data: { usedAt: new Date() } });
      throw new UnauthorizedException('Muitas tentativas. Faça login novamente.');
    }
    return challenge;
  }

  private async registerSetupFailure(challengeId: string) {
    await this.prisma.totpChallenge.update({
      where: { id: challengeId },
      data: { attempts: { increment: 1 } },
    });
  }

  /** Passo 1 do setup restrito: gera o segredo TOTP (exige a senha). */
  async setupTwoFactorForAdmin(setupToken: string, password: string) {
    const challenge = await this.requireSetupChallenge(setupToken);
    try {
      return await this.account.setupTwoFactor(challenge.userId, password);
    } catch (error) {
      await this.registerSetupFailure(challenge.id);
      throw error;
    }
  }

  /**
   * Passo 2: confirma o código, ativa o 2FA, consome o token restrito
   * e só então emite a sessão plena (o admin acabou de provar o 2FA).
   */
  async enableTwoFactorForAdmin(setupToken: string, code: string) {
    const challenge = await this.requireSetupChallenge(setupToken);
    let result: { ok: boolean; recoveryCodes: string[] };
    try {
      result = await this.account.enableTwoFactor(challenge.userId, code);
    } catch (error) {
      await this.registerSetupFailure(challenge.id);
      throw error;
    }
    await this.prisma.totpChallenge.update({ where: { id: challenge.id }, data: { usedAt: new Date() } });
    const tokens = await this.issueTokens(challenge.user);
    return { ...tokens, recoveryCodes: result.recoveryCodes };
  }

  async loginTwoFactor(challengeToken: string, code: string) {
    const challenge = await this.prisma.totpChallenge.findUnique({
      where: { tokenHash: this.hashRefresh(String(challengeToken ?? '')) },
      include: { user: { include: { profile: true } } },
    });
    if (!challenge || challenge.usedAt || challenge.expiresAt <= new Date() || challenge.user.status !== 'ACTIVE' || !challenge.user.totpEnabledAt) {
      throw new UnauthorizedException('Desafio expirado. Faça login novamente.');
    }
    if (challenge.attempts >= 5) {
      await this.prisma.totpChallenge.update({ where: { id: challenge.id }, data: { usedAt: new Date() } });
      throw new UnauthorizedException('Muitas tentativas. Faça login novamente.');
    }
    const ok = await this.account.verifySecondFactor(challenge.userId, code);
    if (!ok) {
      await this.prisma.totpChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      throw new UnauthorizedException('Código inválido.');
    }
    await this.prisma.totpChallenge.update({ where: { id: challenge.id }, data: { usedAt: new Date() } });
    return this.issueTokens(challenge.user);
  }

  async issueTokens(user: any) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, email: user.email, roles: user.roles });
    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = new Date(Date.now() + REFRESH_DAYS * 86400000);
    await this.prisma.refreshSession.create({ data: { userId: user.id, tokenHash: this.hashRefresh(refreshToken), expiresAt } });
    return { accessToken, refreshToken, user: this.sanitize(user) };
  }

  async refresh(refreshToken: string) {
    const session = await this.prisma.refreshSession.findUnique({ where: { tokenHash: this.hashRefresh(refreshToken) }, include: { user: { include: { profile: true } } } });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.status !== 'ACTIVE') throw new UnauthorizedException('Refresh token inválido.');
    if (admin2faRequired() && session.user.roles.includes(UserRole.ADMIN) && !session.user.totpEnabledAt) {
      // Sessão antiga não vira atalho: admin sem 2FA precisa passar
      // pelo login e configurar o TOTP.
      await this.prisma.refreshSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException('Contas administrativas exigem 2FA. Faça login e configure o aplicativo autenticador.');
    }
    await this.prisma.refreshSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(session.user);
  }

  async revoke(refreshToken: string) {
    await this.prisma.refreshSession.updateMany({ where: { tokenHash: this.hashRefresh(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
    return { success: true };
  }

  async me(userId: string) { return this.sanitize(await this.users.findById(userId)); }
}
