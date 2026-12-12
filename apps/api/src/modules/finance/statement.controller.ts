import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IsOptional, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { ListQueryDto } from '../../common/pagination';
import { parseStatementPeriod, StatementService } from './statement.service';

export class StatementQueryDto extends ListQueryDto {
  /** Início do período (ISO). Padrão: 90 dias antes de `to`. */
  @IsOptional() @IsString() @Length(1, 40) from?: string;
  /** Fim do período (ISO, inclusivo). Padrão: agora. */
  @IsOptional() @IsString() @Length(1, 40) to?: string;
}

/** Mesmo padrão de streaming dos relatórios (reports.controller). */
async function streamCsv(res: Response, filename: string, chunks: AsyncGenerator<string>) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  try {
    for await (const chunk of chunks) {
      if (!res.write(chunk)) {
        await new Promise<void>((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ message: 'Não foi possível gerar a exportação. Tente novamente.' });
    } else {
      res.destroy();
    }
  }
}

/**
 * Extrato financeiro unificado, sempre escopado ao usuário logado
 * (admin vê só o próprio, como produtor/afiliado).
 * GET /finance/statement/producer?from=&to=&page=&limit=
 * GET /finance/statement/affiliate?from=&to=&page=&limit=
 * GET /finance/statement/producer.csv?from=&to=
 * GET /finance/statement/affiliate.csv?from=&to=
 * Sem from/to: últimos 90 dias.
 */
@Controller('finance/statement')
export class StatementController {
  constructor(private readonly statement: StatementService) {}

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('producer')
  producer(@Req() req: any, @Query() query: StatementQueryDto) {
    const period = parseStatementPeriod(query.from, query.to);
    return this.statement.producerStatement(req.user.id, req.user.roles, period, query);
  }

  @Roles(UserRole.AFFILIATE, UserRole.ADMIN)
  @Get('affiliate')
  affiliate(@Req() req: any, @Query() query: StatementQueryDto) {
    const period = parseStatementPeriod(query.from, query.to);
    return this.statement.affiliateStatement(req.user.id, req.user.roles, period, query);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('producer.csv')
  async producerCsv(@Req() req: any, @Query() query: StatementQueryDto, @Res() res: Response) {
    // Período/papel validados antes da primeira escrita do stream.
    const period = parseStatementPeriod(query.from, query.to);
    const lines = await this.statement.producerLines(req.user.id, req.user.roles, period);
    await streamCsv(res, 'tz-extrato-produtor.csv', this.statement.statementCsv(lines));
  }

  @Roles(UserRole.AFFILIATE, UserRole.ADMIN)
  @Get('affiliate.csv')
  async affiliateCsv(@Req() req: any, @Query() query: StatementQueryDto, @Res() res: Response) {
    const period = parseStatementPeriod(query.from, query.to);
    const lines = await this.statement.affiliateLines(req.user.id, req.user.roles, period);
    await streamCsv(res, 'tz-extrato-afiliado.csv', this.statement.statementCsv(lines));
  }
}
