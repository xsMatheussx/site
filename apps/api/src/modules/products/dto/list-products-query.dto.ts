import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export const PRODUCT_SORTS = ['recent', 'price_asc', 'price_desc', 'name', 'rating_desc'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

/** Query pública do marketplace: busca, filtro por categoria, ordenação e paginação. */
export class ListProductsQueryDto {
  @IsOptional() @IsString() @Length(1, 120) q?: string;
  @IsOptional() @IsString() @Length(1, 80) category?: string;
  @IsOptional() @IsIn(PRODUCT_SORTS) sort: ProductSort = 'recent';
  /** Só favoritos do usuário logado (?favorites=1); exige login. */
  @IsOptional() @Transform(({ value }) => value === true || value === '1' || value === 'true') favorites = false;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(60) limit = 24;
}
