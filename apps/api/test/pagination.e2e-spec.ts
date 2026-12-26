import { UserRole } from '@prisma/client';
import { ListQueryDto, paginate } from '../src/common/pagination';
import { AdminService } from '../src/modules/admin/admin.service';
import { AffiliatesService } from '../src/modules/affiliates/affiliates.service';

// Paginação das listagens dos painéis, com Prisma falso em memória
// (sem poluir o banco de desenvolvimento com centenas de linhas).
function fakeDelegate(rows: Array<Record<string, unknown>>) {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    count: async () => rows.length,
    findMany: async (args: Record<string, unknown>) => {
      calls.push(args);
      const skip = Number(args.skip ?? 0);
      const take = Number(args.take ?? rows.length);
      return rows.slice(skip, skip + take);
    },
  };
}

function query(partial: Partial<ListQueryDto>): ListQueryDto {
  return Object.assign(new ListQueryDto(), partial);
}

describe('paginação das listagens (unitário)', () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: `r${i}` }));

  it('pagina no banco com skip/take e meta correta', async () => {
    const delegate = fakeDelegate(rows);
    const page2 = await paginate(delegate as never, { orderBy: { createdAt: 'desc' } }, query({ page: 2, limit: 20 }));
    expect(page2.data).toHaveLength(20);
    expect(page2.data[0]).toEqual({ id: 'r20' });
    expect(page2.meta).toEqual({ page: 2, limit: 20, total: 250, pages: 13 });
    expect(delegate.calls[0]).toMatchObject({ skip: 20, take: 20 });

    const last = await paginate(delegate as never, {}, query({ page: 13, limit: 20 }));
    expect(last.data).toHaveLength(10);
    expect(last.meta.pages).toBe(13);
  });

  it('página além do fim volta vazia, sem quebrar a meta', async () => {
    const delegate = fakeDelegate(rows);
    const beyond = await paginate(delegate as never, {}, query({ page: 99, limit: 20 }));
    expect(beyond.data).toHaveLength(0);
    expect(beyond.meta.total).toBe(250);
    expect(beyond.meta.pages).toBe(13);
  });

  it('admin/products usa o envelope e respeita page/limit', async () => {
    const product = fakeDelegate(rows);
    const service = new AdminService({ product } as never, {} as never, {} as never, {} as never, {} as never);
    const result = await service.products([UserRole.ADMIN], query({ page: 3, limit: 5 }));
    expect(result.data).toHaveLength(5);
    expect(result.meta).toMatchObject({ page: 3, limit: 5, total: 250, pages: 50 });
    expect(product.calls[0]).toMatchObject({ skip: 10, take: 5 });
  });

  it('admin sem papel ADMIN continua barrado', async () => {
    const service = new AdminService({ product: fakeDelegate(rows) } as never, {} as never, {} as never, {} as never, {} as never);
    await expect(service.products([UserRole.BUYER], query({}))).rejects.toThrow('Admin somente.');
  });

  it('afiliado sem cadastro recebe página vazia, não array solto', async () => {
    const prisma = {
      affiliate: { findUnique: async () => null },
      // Liberação de comissões vencidas: nenhuma devida neste cenário.
      commission: { findMany: async () => [] },
    };
    const service = new AffiliatesService(prisma as never, {} as never, {} as never, {} as never, { assertCanAddAffiliate: async () => undefined } as never);
    const result = await service.myCommissions('user-1', [UserRole.AFFILIATE], query({ page: 2, limit: 10 }));
    expect(result).toEqual({ data: [], meta: { page: 2, limit: 10, total: 0, pages: 1 } });
  });

  it('comissões do afiliado paginam mantendo o escopo do afiliado', async () => {
    const commission = fakeDelegate(rows);
    const prisma = {
      affiliate: { findUnique: async () => ({ id: 'aff-1' }) },
      commission: {
        ...commission,
        // A busca de comissões vencidas (com select de afiliado) não
        // encontra nada; a listagem paginada usa o delegate falso.
        findMany: async (args: Record<string, unknown>) =>
          (args.select as { affiliate?: unknown } | undefined)?.affiliate
            ? []
            : commission.findMany(args),
      },
    };
    const service = new AffiliatesService(prisma as never, {} as never, {} as never, {} as never, { assertCanAddAffiliate: async () => undefined } as never);
    const result = await service.myCommissions('user-1', [UserRole.AFFILIATE], query({ page: 1, limit: 100 }));
    expect(result.data).toHaveLength(100);
    expect(result.meta.total).toBe(250);
    expect((commission.calls[0].where as { affiliateId: string }).affiliateId).toBe('aff-1');
  });
});
