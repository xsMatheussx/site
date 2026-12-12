import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

/** Query padrão das listagens dos painéis: busca opcional + paginação. */
export class ListQueryDto {
  @IsOptional() @IsString() @Length(1, 120) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}

export type PageMeta = { page: number; limit: number; total: number; pages: number };
export type Paged<T> = { data: T[]; meta: PageMeta };

export function emptyPage(query: ListQueryDto): Paged<never> {
  return { data: [], meta: { page: query.page, limit: query.limit, total: 0, pages: 1 } };
}

/**
 * Pagina no banco (count + skip/take) e devolve o mesmo envelope do
 * marketplace público: { data, meta: { page, limit, total, pages } }.
 */
export async function paginate<T>(
  delegate: {
    count: (args: { where?: unknown }) => Promise<number>;
    findMany: (args: Record<string, unknown>) => Promise<T[]>;
  },
  args: Record<string, unknown> & { where?: unknown },
  query: ListQueryDto,
): Promise<Paged<T>> {
  const [total, data] = await Promise.all([
    delegate.count({ where: args.where }),
    delegate.findMany({
      ...args,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);
  return {
    data,
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      pages: Math.max(1, Math.ceil(total / query.limit)),
    },
  };
}
