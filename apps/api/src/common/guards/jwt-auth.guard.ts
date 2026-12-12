import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { admin2faRequired } from '../../config/env.validation';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly reflector: Reflector) {}
  async canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [context.getHandler(), context.getClass()]);
    const request = context.switchToHttp().getRequest();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) {
      if (isPublic) return true;
      throw new UnauthorizedException();
    }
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
      request.user = { id: user.id, email: user.email, roles: user.roles };
      return true;
    } catch {
      // Rota pública com token inválido/expirado segue como visitante;
      // com token válido, request.user fica populado (ex.: checkout
      // vincula o pedido ao comprador logado e alimenta a biblioteca).
      if (isPublic) return true;
      throw new UnauthorizedException();
    }
  }
}
