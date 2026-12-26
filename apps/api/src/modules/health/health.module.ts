import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

// PrismaService, RedisService, JobsService e MetricsService vêm dos
// módulos globais (Database/Redis/Jobs/ObservabilityCore) já
// importados no AppModule — sem wiring duplicado aqui.
@Module({ controllers: [HealthController], providers: [HealthService] })
export class HealthModule {}
