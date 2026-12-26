import { UserRole } from '@prisma/client';
import { CSV_PAGE_SIZE, ReportsService } from '../src/modules/reports/reports.service';

// Exportação CSV acima do antigo teto de 5.000 linhas: paginação por
// cursor + streaming, sem montar tudo na memória. Prisma falso em memória.
describe('TZ CSV streaming/paginação', () => {
  function fakeOrder(index: number) {
    return {
      id: `order-${String(index).padStart(6, '0')}`,
      createdAt: new Date(2026, 0, 1, 0, 0, index % 60),
      status: 'PAID',
      subtotal: 10000,
      discount: 0,
      couponCode: null,
      total: 10000,
      customer: { name: `Comprador ${index}`, email: `c${index}@tz.test` },
      product: { name: 'Produto CSV', slug: 'produto-csv', producer: { email: 'prod@tz.test' } },
      payment: { status: 'PAID', method: 'PIX', provider: 'mock' },
    };
  }

  it('exporta 6.500 pedidos em páginas por cursor, sem teto de 5.000', async () => {
    const total = 6500;
    const calls: any[] = [];
    const fakePrisma = {
      order: {
        findMany: async (args: any) => {
          calls.push(args);
          const start = args.cursor ? Number(args.cursor.id.split('-')[1]) + 1 : 0;
          const rows = [];
          for (let i = start; i < Math.min(start + args.take, total); i += 1) {
            rows.push(fakeOrder(i));
          }
          return rows;
        },
      },
    };
    const service = new ReportsService(fakePrisma as any, { assertReportsAccess: async () => undefined } as any);

    let csv = '';
    let chunks = 0;
    for await (const chunk of service.adminOrdersCsv([UserRole.ADMIN])) {
      csv += chunk;
      chunks += 1;
    }

    const lines = csv.trimEnd().split('\r\n');
    expect(lines).toHaveLength(total + 1); // cabeçalho + todas as linhas
    expect(lines[0]).toContain('pedido_id');
    expect(lines[total]).toContain(`order-${String(total - 1).padStart(6, '0')}`);
    // 6 páginas cheias de 1.000 + 1 de 500; cursor avança a cada página.
    expect(calls).toHaveLength(Math.ceil(total / CSV_PAGE_SIZE));
    expect(calls[0].cursor).toBeUndefined();
    expect(calls[1].cursor).toEqual({ id: `order-${String(CSV_PAGE_SIZE - 1).padStart(6, '0')}` });
    expect(calls[1].skip).toBe(1);
    expect(chunks).toBeGreaterThan(1); // streaming em pedaços, não string única
  });

  it('sem permissão, lança antes de gerar qualquer linha', () => {
    const service = new ReportsService({} as any, { assertReportsAccess: async () => undefined } as any);
    expect(() => service.adminOrdersCsv([UserRole.BUYER])).toThrow('Admin somente.');
    expect(() => service.producerSalesCsv('u1', [UserRole.BUYER])).toThrow('Apenas produtores.');
    expect(() => service.affiliateCommissionsCsv('u1', [UserRole.BUYER])).toThrow('Apenas afiliados.');
  });
});
