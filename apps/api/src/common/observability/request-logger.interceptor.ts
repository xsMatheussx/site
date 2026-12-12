import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Observable, tap } from 'rxjs';
import { MetricsService } from './metrics.service';

/** Log estruturado JSON por requisição + alimentação das métricas. */
@Injectable()
export class RequestLoggerInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<any>();
    const res = http.getResponse<any>();
    const requestId = req.headers['x-request-id'] || randomUUID();
    req.requestId = requestId;
    res.setHeader?.('x-request-id', requestId);
    const started = Date.now();

    const log = (status: number) => {
      const durationMs = Date.now() - started;
      this.metrics.record(status, durationMs);
      console.log(JSON.stringify({
        ts: new Date().toISOString(),
        level: status >= 500 ? 'error' : 'info',
        requestId,
        method: req.method,
        path: String(req.originalUrl ?? req.url).replace(/\/access\/[^/?]+/g, '/access/[token]').split('?')[0],
        status,
        durationMs,
      }));
    };

    return next.handle().pipe(
      tap({
        next: () => log(res.statusCode ?? 200),
        error: (err) => log(err?.status ?? err?.getStatus?.() ?? 500),
      }),
    );
  }
}
