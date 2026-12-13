import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { validateEnv } from './config/env.validation';

async function bootstrap() {
  validateEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  app.setGlobalPrefix('api/v1');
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
  await app.listen(Number(process.env.API_PORT ?? 3001));
}
bootstrap();
