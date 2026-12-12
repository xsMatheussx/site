import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { validateEnv } from './config/env.validation';

async function bootstrap() {
  validateEnv();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.setGlobalPrefix('api/v1');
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
