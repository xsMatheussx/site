import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RedisService } from '../../modules/redis/redis.service';

/**
 * Rate limit por IP+rota via Redis (janela de 60s).
 * Rotas de autenticação/recuperação têm limite bem mais baixo.
 * Sem Redis: em dev libera; em produção bloqueia (fail-closed).
 */
@Injectable()
export class DistributedRateLimitGuard implements CanActivate {
  constructor(private readonly redis: RedisService) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<any>();
    // req.ip já respeita TRUST_PROXY quando configurado; ler
    // x-forwarded-for direto permitiria falsificar o IP e furar o limite.
    const ip = String(req.ip || 'unknown').split(',')[0].trim();
    const route = String(req.route?.path || req.path || 'unknown');
    const sensitive = /\/(auth|account)\//.test(route) || /checkout\/orders|delivery\/access|checkout\/quote|analytics\/events/.test(route);
    const limit = sensitive ? 20 : 120;
    const key = `rl:${ip}:${route}`.replace(/[^a-zA-Z0-9:_-]/g, '_');
    try {
      const n = await this.redis.incr(key, 60);
      if (n > limit) {
        throw new HttpException('Muitas requisições. Tente novamente em instantes.', HttpStatus.TOO_MANY_REQUESTS);
      }
      return true;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      return process.env.NODE_ENV !== 'production';
    }
  }
}
