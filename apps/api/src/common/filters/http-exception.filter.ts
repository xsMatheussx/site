import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string }>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    // Nunca logar/devolver token de acesso embutido na URL.
    const safePath = request.url.replace(/\/access\/[^/?]+/g, '/access/[token]').split('?')[0];
    // Log estruturado; stack só no servidor, nunca na resposta.
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      level: status >= 500 ? 'error' : 'warn',
      requestId: request.requestId,
      method: request.method,
      path: safePath,
      status,
      error: exception instanceof Error ? exception.message : String(exception),
      ...(status >= 500 && exception instanceof Error ? { stack: exception.stack } : {}),
    }));

    const body = exception instanceof HttpException ? exception.getResponse() : undefined;
    const message =
      status >= 500
        ? 'Erro interno do servidor.'
        : typeof body === 'string'
          ? body
          : (body as any)?.message ?? 'Erro na requisição.';

    response.status(status).json({
      statusCode: status,
      message,
      path: safePath,
      requestId: request.requestId,
      timestamp: new Date().toISOString(),
    });
  }
}
