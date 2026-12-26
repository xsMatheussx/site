import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { admin2faRequired } from '../../config/env.validation';
import { ACCESS_COOKIE, CSRF_COOKIE, CSRF_HEADER, csrfTokensMatch } from '../session-cookies';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest();
    request.authViaCookie = false;

    const [type, bearerToken] = request.headers.authorization?.split(' ') ?? [];
    if (type === 'Bearer' && bearerToken) {
      // Bearer presente: só ele vale (sem fallback p/ cookie) e está
      // isento de CSRF — header customizado não é enviado por CSRF.
      const user = await this.authenticate(bearerToken, isPublic);
      if (!user) return true; // rota pública com token inválido: visitante
      request.user = user;
      return true;
    }

    if (request.user) {
      // Já autenticado por guard anterior (ex.: API key): isento de CSRF.
      return true;
    }

    const cookieToken = request.cookies?.[ACCESS_COOKIE];
    if (!cookieToken) {
      if (isPublic) return true;
      throw new UnauthorizedException();
    }

    const user = await this.authenticate(cookieToken, isPublic);
    if (!user) return true; // rota pública com cookie inválido/expirado: visitante
    request.user = user;
    request.authViaCookie = true;

    // Autenticação por cookie em mutação exige double-submit CSRF,
    // inclusive em rota pública (ex.: checkout logado). Webhooks não
    // têm cookie de sessão, então não são afetados.
    if (MUTATING_METHODS.has(String(request.method ?? '').toUpperCase())) {
      const header = request.headers[CSRF_HEADER];
      if (!csrfTokensMatch(Array.isArray(header) ? undefined : header, request.cookies?.[CSRF_COOKIE])) {
        throw new ForbiddenException('Token CSRF ausente ou inválido. Recarregue a página e tente novamente.');
      }
    }
    return true;
  }

  /**
   * Valida o JWT e o usuário. Retorna null só em rota pública com
   * credencial inválida (segue como visitante); em rota protegida,
   * lança 401 — mesmo comportamento de antes para Bearer.
   */
  private async authenticate(token: string, isPublic: boolean) {
    try {
      const payload = await this.jwt.verifyAsync(token);
      const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
      if (!user || user.status !== 'ACTIVE') throw new UnauthorizedException();
      if (admin2faRequired() && user.roles.includes(UserRole.ADMIN) && !user.totpEnabledAt) {
        // Token emitido antes da exigência não vale como sessão plena:
        // admin sem 2FA só entra pelo fluxo restrito de setup no login.
        throw new UnauthorizedException(
          'Contas administrativas exigem 2FA. Faça login e configure o aplicativo autenticador.',
        );
      }
      return { id: user.id, email: user.email, roles: user.roles };
    } catch {
      // Rota pública com token inválido/expirado segue como visitante;
      // com token válido, request.user fica populado (ex.: checkout
      // vincula o pedido ao comprador logado e alimenta a biblioteca).
      if (isPublic) return null;
      throw new UnauthorizedException();
    }
  }
}
