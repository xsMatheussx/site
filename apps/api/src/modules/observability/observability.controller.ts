import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../redis/redis.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import { MetricsService } from '../../common/observability/metrics.service';

@Controller('observability')
export class ObservabilityController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly metrics: MetricsService,
  ) {}

  /** Liveness: processo de pé. */
  @Public()
  @Get('health')
  async health() {
    const checks = await this.checks();
    return { status: checks.db === 'ok' && checks.redis === 'ok' ? 'ok' : 'degraded', ...checks, timestamp: new Date().toISOString() };
  }

  /** Readiness: pronto para receber tráfego (banco acessível). 503 se não. */
  @Public()
  @Get('ready')
  async ready(@Res() res: Response) {
    const checks = await this.checks();
    const ok = checks.db === 'ok';
    return res.status(ok ? 200 : 503).json({ status: ok ? 'ready' : 'not-ready', ...checks, timestamp: new Date().toISOString() });
  }

  @Roles(UserRole.ADMIN)
  @Get('metrics')
  getMetrics() {
    return this.metrics.snapshot();
  }

  private async checks() {
    let db = 'ok';
    let redis = 'ok';
    try { await this.prisma.$queryRaw`SELECT 1`; } catch { db = 'down'; }
    try { await this.redis.ping(); } catch { redis = 'down'; }
    return { db, redis };
  }
}
