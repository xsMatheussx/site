import { Controller, Get, Req, Res } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { ReportsService } from './reports.service';

/** Envia o CSV em streaming (página a página), sem montar o arquivo
 *  inteiro na memória. A permissão é validada no service antes da
 *  primeira escrita, então erro de acesso vira resposta HTTP normal. */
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

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('producer/sales.csv')
  async producerSales(@Req() req: any, @Res() res: Response) {
    await streamCsv(res, 'tz-vendas-produtor.csv', this.reports.producerSalesCsv(req.user.id, req.user.roles));
  }

  @Roles(UserRole.AFFILIATE, UserRole.ADMIN)
  @Get('affiliate/commissions.csv')
  async affiliateCommissions(@Req() req: any, @Res() res: Response) {
    await streamCsv(res, 'tz-comissoes-afiliado.csv', this.reports.affiliateCommissionsCsv(req.user.id, req.user.roles));
  }

  @Roles(UserRole.ADMIN)
  @Get('admin/orders.csv')
  async adminOrders(@Req() req: any, @Res() res: Response) {
    await streamCsv(res, 'tz-pedidos-admin.csv', this.reports.adminOrdersCsv(req.user.roles));
  }
}
