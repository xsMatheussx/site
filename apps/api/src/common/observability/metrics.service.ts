import { Injectable } from '@nestjs/common';

/** Métricas básicas em memória (sem serviço pago). */
@Injectable()
export class MetricsService {
  private readonly startedAt = Date.now();
  private requests = 0;
  private errors = 0;
  private readonly byStatus = new Map<string, number>();
  private totalMs = 0;

  record(status: number, durationMs: number) {
    this.requests += 1;
    if (status >= 500) this.errors += 1;
    const bucket = `${Math.floor(status / 100)}xx`;
    this.byStatus.set(bucket, (this.byStatus.get(bucket) ?? 0) + 1);
    this.totalMs += durationMs;
  }

  snapshot() {
    return {
      service: 'tz-api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      requests: this.requests,
      errors: this.errors,
      byStatus: Object.fromEntries(this.byStatus),
      avgDurationMs: this.requests ? Math.round(this.totalMs / this.requests) : 0,
      memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    };
  }
}
