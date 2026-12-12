import { IsBoolean, IsDateString, IsInt, IsOptional, Max, Min } from 'class-validator';

export class UpdateCouponDto {
  @IsOptional() @IsInt({ message: 'O desconto deve ser um percentual inteiro.' })
  @Min(1, { message: 'O desconto deve ser de pelo menos 1%.' })
  @Max(90, { message: 'O desconto deve ser de no máximo 90%.' })
  percentOff?: number;

  @IsOptional() @IsInt({ message: 'O limite de usos deve ser um número inteiro.' })
  @Min(1, { message: 'O limite de usos deve ser de pelo menos 1.' })
  maxUses?: number;

  /** null remove a validade (cupom sem prazo). */
  @IsOptional() @IsDateString({}, { message: 'Informe uma validade válida para o cupom.' }) expiresAt?: string | null;

  @IsOptional() @IsBoolean({ message: 'O campo ativo deve ser verdadeiro ou falso.' }) active?: boolean;
}
