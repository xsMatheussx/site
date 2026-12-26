import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { AuditModule } from '../../common/audit.module';
import { AdminAuditController } from './admin-audit.controller';
import { ApiKeyGuard } from './api-key.guard';
import { ApiKeysService } from './api-keys.service';
import { IntegrationsApiController } from './integrations-api.controller';
import { IntegrationsApiService } from './integrations-api.service';
import { OpenApiController } from './openapi.controller';
import { OpenApiService } from './openapi.service';
import { OrgIntegrationsController } from './org-integrations.controller';
import { WebhooksService } from './webhooks.service';

/**
 * Integrações da organização + auditoria do admin + OpenAPI.
 * Importar este módulo no AppModule liga tudo (AuditModule é global
 * e vem junto). WebhooksService é exportado para os serviços donos
 * chamarem emit() nos eventos (venda paga, assinatura, key entregue).
 */
@Global()
@Module({
  imports: [DiscoveryModule, AuditModule],
  controllers: [
    OrgIntegrationsController,
    IntegrationsApiController,
    AdminAuditController,
    OpenApiController,
  ],
  providers: [ApiKeysService, WebhooksService, IntegrationsApiService, ApiKeyGuard, OpenApiService],
  exports: [ApiKeysService, WebhooksService],
})
export class IntegrationsModule {}
