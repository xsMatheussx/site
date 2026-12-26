import { IsEnum, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { GamePlatform, ProductType, ProductStatus } from '@prisma/client';

export class UpdateProductDto {
  @IsOptional() @IsString() @Length(3, 120) name?: string;
  @IsOptional() @IsString() @Length(3, 160) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug?: string;
  @IsOptional() @IsString() @Length(10, 5000) description?: string;
  @IsOptional() @IsString() @Length(0, 1000) coverUrl?: string;
  @IsOptional() @IsString() @Length(2, 80) category?: string;
  @IsOptional() @IsEnum(ProductType) type?: ProductType;
  @IsOptional() @IsEnum(ProductStatus) status?: ProductStatus;
  // Só para GAME_KEY: plataforma de ativação (Steam principal;
  // Minecraft = MICROSOFT_PC, nunca rotulado Steam).
  @IsOptional() @IsEnum(GamePlatform) platform?: GamePlatform;
  @IsOptional() @IsInt() @Min(0) @Max(100000) lowStockThreshold?: number;
}
