import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';

/**
 * Global como Database/Settings/Organizations: qualquer serviço pode
 * injetar AuditService sem wiring repetido. O pai só precisa importar
 * AuditModule (ou IntegrationsModule, que já o importa) no AppModule.
 */
@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
