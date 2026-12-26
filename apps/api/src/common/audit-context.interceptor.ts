import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { auditContextFromRequest, runWithAuditContext } from './audit.service';

/**
 * Opcional: registrado como APP_INTERCEPTOR no AppModule, faz
 * AuditService.record() capturar ip/userAgent da requisição sem o
 * chamador precisar passar req. Sem ele, record() aceita ip/userAgent
 * explícitos (auditContextFromRequest) e o resto segue igual.
 */
@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    return runWithAuditContext(auditContextFromRequest(request), () => next.handle());
  }
}
