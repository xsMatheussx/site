import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { auditContextFromRequest } from '../../common/audit.service';
import { ListQueryDto } from '../../common/pagination';
import { ApiKeysService } from './api-keys.service';
import { WebhooksService } from './webhooks.service';
import {
  CreateApiKeyDto,
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
} from './dto/integrations.dto';

/**
 * Gestão das integrações dentro do tenant (sessão de usuário):
 * API keys só OWNER/ADMIN; webhooks OWNER/ADMIN escreve, MEMBER lê.
 * Não-membro recebe 404 (barreira em OrganizationsService).
 */
@Controller('organizations/:organizationId')
export class OrgIntegrationsController {
  constructor(
    private readonly apiKeys: ApiKeysService,
    private readonly webhooks: WebhooksService,
  ) {}

  // --------------------------------------------------------- api keys

  @Post('api-keys')
  createApiKey(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.apiKeys.create(req.user.id, organizationId, dto, auditContextFromRequest(req));
  }

  @Get('api-keys')
  listApiKeys(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Query() query: ListQueryDto,
  ) {
    return this.apiKeys.list(req.user.id, organizationId, query);
  }

  @HttpCode(HttpStatus.OK)
  @Post('api-keys/:apiKeyId/revoke')
  revokeApiKey(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('apiKeyId') apiKeyId: string,
  ) {
    return this.apiKeys.revoke(
      req.user.id,
      organizationId,
      apiKeyId,
      auditContextFromRequest(req),
    );
  }

  // --------------------------------------------------------- webhooks

  @Post('webhooks')
  createWebhook(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Body() dto: CreateWebhookEndpointDto,
  ) {
    return this.webhooks.create(req.user.id, organizationId, dto, auditContextFromRequest(req));
  }

  @Get('webhooks')
  listWebhooks(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Query() query: ListQueryDto,
  ) {
    return this.webhooks.list(req.user.id, organizationId, query);
  }

  // Antes de webhooks/:endpointId para não colidir com o id.
  @Get('webhooks/deliveries')
  listDeliveries(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Query() query: ListQueryDto,
  ) {
    return this.webhooks.listDeliveries(req.user.id, organizationId, query);
  }

  @HttpCode(HttpStatus.OK)
  @Post('webhooks/deliveries/process-due')
  processDueDeliveries(@Req() req: any, @Param('organizationId') organizationId: string) {
    return this.webhooks.processDueForOrganization(req.user.id, organizationId);
  }

  @Get('webhooks/:endpointId')
  getWebhook(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('endpointId') endpointId: string,
  ) {
    return this.webhooks.get(req.user.id, organizationId, endpointId);
  }

  @Patch('webhooks/:endpointId')
  updateWebhook(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('endpointId') endpointId: string,
    @Body() dto: UpdateWebhookEndpointDto,
  ) {
    return this.webhooks.update(
      req.user.id,
      organizationId,
      endpointId,
      dto,
      auditContextFromRequest(req),
    );
  }

  @Delete('webhooks/:endpointId')
  removeWebhook(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('endpointId') endpointId: string,
  ) {
    return this.webhooks.remove(
      req.user.id,
      organizationId,
      endpointId,
      auditContextFromRequest(req),
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('webhooks/:endpointId/test')
  testWebhook(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('endpointId') endpointId: string,
  ) {
    return this.webhooks.sendTestPing(
      req.user.id,
      organizationId,
      endpointId,
      auditContextFromRequest(req),
    );
  }

  @Get('webhooks/:endpointId/deliveries')
  listEndpointDeliveries(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('endpointId') endpointId: string,
    @Query() query: ListQueryDto,
  ) {
    return this.webhooks.listDeliveries(req.user.id, organizationId, query, endpointId);
  }
}
