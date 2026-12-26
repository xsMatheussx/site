import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { ListQueryDto } from '../../common/pagination';
import { ApiKeyGuard, RequireApiKeyScopes } from './api-key.guard';
import { IntegrationsApiService } from './integrations-api.service';

/**
 * API pública de integração (header X-Api-Key, scopes por rota).
 * @Public() só desliga a sessão JWT global: quem autentica aqui é o
 * ApiKeyGuard, e o tenant vem da chave, nunca de parâmetro.
 * Rota final: /api/v1/integrations/v1/*.
 */
@Public()
@UseGuards(ApiKeyGuard)
@Controller('integrations/v1')
export class IntegrationsApiController {
  constructor(private readonly integrations: IntegrationsApiService) {}

  @RequireApiKeyScopes('read:organization')
  @Get('organization')
  organization(@Req() req: any) {
    return this.integrations.organization(req.apiKey.organizationId);
  }

  @RequireApiKeyScopes('read:products')
  @Get('products')
  products(@Req() req: any, @Query() query: ListQueryDto) {
    return this.integrations.products(req.apiKey.organizationId, query);
  }

  @RequireApiKeyScopes('read:sales')
  @Get('sales/summary')
  salesSummary(@Req() req: any) {
    return this.integrations.salesSummary(req.apiKey.organizationId);
  }
}
