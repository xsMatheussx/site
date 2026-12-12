import { IsBoolean, IsDateString, IsInt, IsNotEmpty, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

export class CreateCouponDto {
  @IsString({ message: 'Informe o código do cupom.' })
  @IsNotEmpty({ message: 'Informe o código do cupom.' })
  @Length(3, 32, { message: 'O código do cupom deve ter entre 3 e 32 caracteres.' })
  @Matches(/^[A-Za-z0-9_-]+$/, { message: 'Código do cupom deve usar apenas letras, números, hífen e underline.' })
  code!: string;

  @IsInt({ message: 'O desconto deve ser um percentual inteiro.' })
  @Min(1, { message: 'O desconto deve ser de pelo menos 1%.' })
  @Max(90, { message: 'O desconto deve ser de no máximo 90%.' })
  percentOff!: number;

  @IsOptional() @IsInt({ message: 'O limite de usos deve ser um número inteiro.' })
  @Min(1, { message: 'O limite de usos deve ser de pelo menos 1.' })
  maxUses?: number;

  @IsOptional() @IsDateString({}, { message: 'Informe uma validade válida para o cupom.' }) expiresAt?: string;

  @IsOptional() @IsBoolean({ message: 'O campo ativo deve ser verdadeiro ou falso.' }) active?: boolean;
}
