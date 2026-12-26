import { Injectable, Logger, RequestMethod } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { CURATED_OPERATIONS, OPENAPI_SCHEMAS } from './openapi.registry';

/**
 * Gera o OpenAPI 3.0 sem @nestjs/swagger (não instalado e sem
 * dependência nova): enumera os controllers registrados via
 * DiscoveryService lendo a metadata que os decorators do Nest já
 * gravam ('path'/'method'/'isPublic'/'roles') e mistura com o
 * registry curado (openapi.registry.ts), que detalha os recursos
 * principais. Se a descoberta falhar, devolve só o curado.
 */

type DiscoveredRoute = {
  method: string;
  path: string;
  handlerName: string;
  controllerName: string;
  isPublic: boolean;
  roles: string[];
};

function normalizePath(raw: string): string {
  const cleaned = `/${raw}`.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return cleaned === '' ? '/' : cleaned;
}

function toOpenApiPath(expressPath: string): string {
  return expressPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function pathParameters(openApiPath: string) {
  return [...openApiPath.matchAll(/\{([^}]+)\}/g)].map((match) => ({
    name: match[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));
}

@Injectable()
export class OpenApiService {
  private readonly logger = new Logger(OpenApiService.name);
  private cache: Record<string, unknown> | null = null;

  constructor(private readonly discovery: DiscoveryService) {}

  private discoverRoutes(): DiscoveredRoute[] {
    const routes: DiscoveredRoute[] = [];
    for (const wrapper of this.discovery.getControllers()) {
      const metatype = wrapper.metatype as (new (...args: any[]) => object) | undefined;
      if (!metatype?.prototype) continue;
      const controllerPaths = Reflect.getMetadata('path', metatype) as
        | string
        | string[]
        | undefined;
      const bases = (Array.isArray(controllerPaths) ? controllerPaths : [controllerPaths ?? ''])
        .map((base) => normalizePath(String(base)));
      const classPublic = Boolean(Reflect.getMetadata('isPublic', metatype));
      const classRoles = (Reflect.getMetadata('roles', metatype) as string[] | undefined) ?? [];
      for (const handlerName of Object.getOwnPropertyNames(metatype.prototype)) {
        if (handlerName === 'constructor') continue;
        const handler = (metatype.prototype as Record<string, unknown>)[handlerName];
        if (typeof handler !== 'function') continue;
        const methodCode = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
        if (methodCode === undefined) continue;
        const method = RequestMethod[methodCode]?.toLowerCase();
        if (!method || method === 'all') continue;
        const handlerPaths = Reflect.getMetadata('path', handler) as string | string[] | undefined;
        const suffixes = (Array.isArray(handlerPaths) ? handlerPaths : [handlerPaths ?? ''])
          .map((suffix) => normalizePath(String(suffix)));
        for (const base of bases) {
          for (const suffix of suffixes) {
            routes.push({
              method,
              path: toOpenApiPath(normalizePath(`${base}${suffix === '/' ? '' : suffix}`)),
              handlerName,
              controllerName: metatype.name,
              isPublic:
                classPublic || Boolean(Reflect.getMetadata('isPublic', handler)),
              roles:
                (Reflect.getMetadata('roles', handler) as string[] | undefined) ?? classRoles,
            });
          }
        }
      }
    }
    return routes;
  }

  private errorResponses() {
    const error = {
      description: 'Erro no formato único da API',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    };
    return { '400': error, '401': error, '403': error, '404': error, '500': error };
  }

  document(): Record<string, unknown> {
    if (this.cache) return this.cache;

    const paths: Record<string, Record<string, unknown>> = {};
    const addOperation = (method: string, path: string, operation: Record<string, unknown>) => {
      paths[path] = paths[path] ?? {};
      paths[path][method] = operation;
    };

    let discovered: DiscoveredRoute[] = [];
    try {
      discovered = this.discoverRoutes();
    } catch (error) {
      this.logger.warn(
        `Descoberta de rotas do OpenAPI falhou, servindo só o registry curado: ${(error as Error).message}`,
      );
    }

    for (const route of discovered) {
      const key = `${route.method.toUpperCase()} ${route.path}`;
      const curated = CURATED_OPERATIONS[key];
      const parameters = [
        ...pathParameters(route.path),
        ...((curated?.parameters ?? []) as Array<Record<string, unknown>>),
      ];
      addOperation(route.method, route.path, {
        operationId: `${route.controllerName}_${route.handlerName}`,
        summary:
          curated?.summary ??
          `${route.handlerName} (${route.controllerName.replace(/Controller$/, '')})`,
        tags: curated?.tags ?? [route.path.split('/').filter(Boolean)[0] ?? 'api'],
        ...(route.roles.length
          ? { description: `Papéis de plataforma exigidos: ${route.roles.join(', ')}.` }
          : {}),
        security: curated?.security ?? (route.isPublic ? [] : [{ bearerAuth: [] }]),
        ...(parameters.length ? { parameters } : {}),
        ...(curated?.requestBody ? { requestBody: curated.requestBody } : {}),
        responses: {
          ...(curated?.responses ?? {
            '200': { description: 'OK' },
          }),
          ...this.errorResponses(),
        },
      });
    }

    // Curado que a descoberta não viu (ex.: módulo ainda não ligado):
    // entra mesmo assim para o contrato principal não sumir do doc.
    for (const [key, curated] of Object.entries(CURATED_OPERATIONS)) {
      const [method, path] = key.split(' ');
      if (paths[path]?.[method.toLowerCase()]) continue;
      const parameters = [...pathParameters(path), ...(curated.parameters ?? [])];
      addOperation(method.toLowerCase(), path, {
        summary: curated.summary,
        tags: curated.tags,
        security: curated.security ?? [{ bearerAuth: [] }],
        ...(parameters.length ? { parameters } : {}),
        ...(curated.requestBody ? { requestBody: curated.requestBody } : {}),
        responses: {
          ...(curated.responses ?? { '200': { description: 'OK' } }),
          ...this.errorResponses(),
        },
      });
    }

    this.cache = {
      openapi: '3.0.3',
      info: {
        title: 'TZ Store API',
        version: '1.0.0',
        description:
          'Marketplace SaaS multi-tenant (organização = tenant). ' +
          'Erros seguem o formato único { statusCode, message, path, requestId, timestamp }. ' +
          'Webhooks de saída são assinados com HMAC-SHA256 no header x-tz-signature ' +
          '(sha256=<hmac(segredo, "<x-tz-timestamp>.<corpo>")>).',
      },
      servers: [{ url: '/api/v1', description: 'Prefixo global da API' }],
      paths,
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description: 'Access token da sessão do usuário.',
          },
          refreshCookie: {
            type: 'apiKey',
            in: 'cookie',
            name: 'tz_refresh',
            description: 'Refresh token httpOnly (só nas rotas de sessão).',
          },
          apiKeyAuth: {
            type: 'apiKey',
            in: 'header',
            name: 'X-Api-Key',
            description:
              'API key da organização (tz_live_...), com scopes read:organization/read:products/read:sales.',
          },
        },
        schemas: OPENAPI_SCHEMAS,
      },
    };
    return this.cache;
  }
}
