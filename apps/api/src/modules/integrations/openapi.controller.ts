import { Controller, ForbiddenException, Get, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Public } from '../../common/decorators/public.decorator';
import { OpenApiService } from './openapi.service';

/**
 * GET /api/v1/openapi.json — público por padrão (contrato da API);
 * com OPENAPI_PUBLIC=false passa a exigir sessão de ADMIN da
 * plataforma. A rota é @Public() para o guard global não barrar
 * visitante; com token válido o guard popula req.user, que é o que
 * a checagem abaixo usa no modo restrito.
 */
@Controller()
export class OpenApiController {
  constructor(private readonly openApi: OpenApiService) {}

  @Public()
  @Get('openapi.json')
  document(@Req() req: any) {
    if (process.env.OPENAPI_PUBLIC === 'false') {
      const roles: UserRole[] = req.user?.roles ?? [];
      if (!roles.includes(UserRole.ADMIN)) {
        throw new ForbiddenException('Documento OpenAPI restrito a administradores.');
      }
    }
    return this.openApi.document();
  }
}
