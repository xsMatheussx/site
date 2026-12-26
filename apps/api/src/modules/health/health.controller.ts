import { Controller, Get, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { HealthService } from './health.service';

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Liveness (compatível com o GET /health original). */
  @Public()
  @Get()
  check() {
    return this.health.liveness();
  }

  @Public()
  @Get('live')
  live() {
    return this.health.liveness();
  }

  /**
   * Readiness: DB/Redis/fila com timeout + métricas básicas.
   * 503 somente sem banco; Redis/fila fora responde 200 "degraded".
   */
  @Public()
  @Get('ready')
  async ready(@Res() res: Response) {
    const readiness = await this.health.readiness();
    return res.status(readiness.ready ? 200 : 503).json(readiness);
  }

  /** Status do sistema (somente ADMIN): flags booleanas, sem segredos. */
  @Roles(UserRole.ADMIN)
  @Get('system-status')
  systemStatus() {
    return this.health.systemStatus();
  }
}
