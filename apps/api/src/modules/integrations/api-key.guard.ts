import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiKeysService } from './api-keys.service';
import { ApiKeyScope } from './integrations.constants';

export const API_KEY_SCOPES_KEY = 'apiKeyScopes';

/** Scopes exigidos da API key na rota (todos precisam estar presentes). */
export const RequireApiKeyScopes = (...scopes: ApiKeyScope[]) =>
  SetMetadata(API_KEY_SCOPES_KEY, scopes);

/**
 * Autenticação máquina-a-máquina das rotas /integrations/v1/*.
 * As rotas são @Public() para o JwtAuthGuard global (sessão de usuário
 * não vale aqui) e este guard exige o header X-Api-Key, valida
 * revogação/expiração e os scopes da rota, e prende a requisição ao
 * tenant da chave (req.apiKey.organizationId) — isolamento por
 * construção: o cliente nunca informa de qual organização quer ler.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly apiKeys: ApiKeysService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const header = request.headers?.['x-api-key'];
    const authenticated = await this.apiKeys.authenticate(
      Array.isArray(header) ? header[0] : header,
    );
    const required =
      this.reflector.getAllAndOverride<ApiKeyScope[]>(API_KEY_SCOPES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const missing = required.filter((scope) => !authenticated.scopes.includes(scope));
    if (missing.length) {
      throw new ForbiddenException(
        `API key sem o(s) scope(s) necessário(s): ${missing.join(', ')}.`,
      );
    }
    request.apiKey = authenticated;
    return true;
  }
}
