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
    // Suíte e2e roda dezenas de logins/minuto do mesmo IP contra o
    // Redis do CI: sem esta exceção, o limite de auth (20/min) derruba
    // a suíte inteira com 429 — era a causa do CI vermelho. O guard
    // em si continua testado isolado (rate-limit.e2e-spec força
    // NODE_ENV=development). Produção nunca é 'test'.
    if (process.env.NODE_ENV === 'test') return true;
    const req = context.switchToHttp().getRequest<any>();
    // req.ip já respeita TRUST_PROXY quando configurado; ler
    // x-forwarded-for direto permitiria falsificar o IP e furar o limite.
    const ip = String(req.ip || 'unknown').split(',')[0].trim();
    const route = String(req.route?.path || req.path || 'unknown');
    const sensitive = /\/(auth|account)\//.test(route) || /checkout\/orders|delivery\/access|checkout\/quote|analytics\/events|keys\/library\/.+\/reveal|api-keys|webhooks|integrations\/v1/.test(route);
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
