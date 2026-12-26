import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { envFeatureFlags, validateEnv } from './config/env.validation';
import {
  JsonLogger,
  appVersion,
  captureError,
  logJson,
  resolveRequestId,
} from './config/observability';

async function bootstrap() {
  validateEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    // Logs do Nest em JSON estruturado (mesmo formato do request log).
    logger: new JsonLogger(),
  });
  app.setGlobalPrefix('api/v1');
  // Request-id antes de qualquer rota/guard: propaga x-request-id
  // válido do cliente ou gera um novo, devolve no header da resposta
  // e deixa em req.requestId para log/filtro de erro correlacionarem.
  // Sobrescreve o header para o interceptor de log reusar o mesmo id.
  app.use((req: any, res: any, next: () => void) => {
    const requestId = resolveRequestId(req.headers?.['x-request-id']);
    req.requestId = requestId;
    if (req.headers) req.headers['x-request-id'] = requestId;
    res.setHeader?.('x-request-id', requestId);
    next();
  });
  // Atrás de proxy reverso (Caddy/Nginx), TRUST_PROXY=1 faz req.ip
  // refletir o visitante real; sem isso o rate limit agruparia todos
  // no IP do proxy. Não ligar sem proxy: x-forwarded-for é falsificável.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) {
    const express = app.getHttpAdapter().getInstance();
    express.set('trust proxy', trustProxy === 'true' ? 1 : Number(trustProxy) || trustProxy);
    express.disable('x-powered-by');
  }
  app.useBodyParser('json', { limit: '1mb' });
  app.use(cookieParser());
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
  }));
  const origins = process.env.WEB_ORIGIN?.split(',').map((v) => v.trim()).filter(Boolean);
  app.enableCors({
    // Sem WEB_ORIGIN: em dev libera localhost; em produção validateEnv já barrou.
    origin: origins?.length ? origins : [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/],
    credentials: true,
  });
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    // Uma mensagem só, em pt-BR, para a tela mostrar direto.
    exceptionFactory: (errors) => {
      const first = errors.flatMap((error) => Object.values(error.constraints ?? {}))[0];
      return new BadRequestException(first || 'Dados inválidos. Confira os campos e tente novamente.');
    },
  }));
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  const port = Number(process.env.API_PORT ?? 3001);
  await app.listen(port);
  // Log de subida sem segredos: só ambiente, versão e flags booleanas.
  logJson('info', 'api_started', {
    service: 'tz-api',
    version: appVersion(),
    environment: process.env.NODE_ENV ?? 'development',
    port,
    features: envFeatureFlags(),
  });
}

// Erro fora de requisição: loga estruturado + hook opcional de error
// tracking (SENTRY_DSN; sem DSN é no-op). Não derruba o processo.
process.on('unhandledRejection', (reason) => {
  logJson('error', 'unhandled_rejection', { error: reason });
  captureError(reason, { event: 'unhandled_rejection' });
});

bootstrap().catch((error) => {
  logJson('error', 'api_boot_failed', { error });
  captureError(error, { event: 'api_boot_failed' });
  process.exitCode = 1;
});
