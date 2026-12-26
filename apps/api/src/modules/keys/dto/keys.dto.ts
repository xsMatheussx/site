import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { KeyUnitStatus } from '@prisma/client';

/** Importação em lote: uma key por linha (aceita vírgula/ponto-e-vírgula). */
export class ImportKeysDto {
  @IsString() @Length(1, 500_000) keys!: string;
  @IsOptional() @IsString() @Length(0, 120) batchRef?: string;
  @IsOptional() @IsString() @Length(0, 120) supplierRef?: string;
}

export class ListKeysQueryDto {
  @IsOptional() @IsEnum(KeyUnitStatus) status?: KeyUnitStatus;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}
