import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsIn,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { BillingInterval } from '@prisma/client';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class CreatePlanDto {
  @IsString() @IsNotEmpty() @Length(2, 80) name!: string;
  @IsString() @Length(2, 80) @Matches(SLUG, { message: 'Slug inválido.' }) slug!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsInt() @Min(0) @Max(100_000_000) priceMonthlyCents!: number;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) priceYearlyCents?: number;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  // null/ausente = ilimitado (no update, null limpa o limite).
  @IsOptional() @IsInt() @Min(0) maxProducts?: number | null;
  @IsOptional() @IsInt() @Min(0) maxAffiliates?: number | null;
  @IsOptional() @IsInt() @Min(0) maxSalesPerMonth?: number | null;
  @IsOptional() @IsBoolean() reportsAccess?: boolean;
  @IsOptional() @IsBoolean() advancedReports?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(100) feePixPercent?: number | null;
  @IsOptional() @IsInt() @Min(0) feePixFixedCents?: number | null;
  @IsOptional() @IsNumber() @Min(0) @Max(100) feeCardPercent?: number | null;
  @IsOptional() @IsInt() @Min(0) feeCardFixedCents?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(90) trialDays?: number;
  @IsOptional() @IsBoolean() isFree?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() isPublic?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

export class UpdatePlanDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsString() @Length(2, 80) @Matches(SLUG, { message: 'Slug inválido.' }) slug?: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) priceMonthlyCents?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) priceYearlyCents?: number | null;
  @IsOptional() @IsString() @Length(3, 3) currency?: string;
  @IsOptional() @IsInt() @Min(0) maxProducts?: number | null;
  @IsOptional() @IsInt() @Min(0) maxAffiliates?: number | null;
  @IsOptional() @IsInt() @Min(0) maxSalesPerMonth?: number | null;
  @IsOptional() @IsBoolean() reportsAccess?: boolean;
  @IsOptional() @IsBoolean() advancedReports?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(100) feePixPercent?: number | null;
  @IsOptional() @IsInt() @Min(0) feePixFixedCents?: number | null;
  @IsOptional() @IsNumber() @Min(0) @Max(100) feeCardPercent?: number | null;
  @IsOptional() @IsInt() @Min(0) feeCardFixedCents?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(90) trialDays?: number;
  @IsOptional() @IsBoolean() isFree?: boolean;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsBoolean() isPublic?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

/**
 * Campos de pagamento do checkout de assinatura. Cartão só como
 * token gerado no gateway com a chave pública — número de cartão
 * nunca chega aqui (whitelist rejeita campo extra).
 */
export class SubscribeDto {
  @IsString() @IsNotEmpty() planId!: string;
  @IsOptional() @IsEnum(BillingInterval) billingInterval?: BillingInterval;
  @IsOptional() @IsIn(['credit_card', 'boleto', 'pix']) paymentMethod?: 'credit_card' | 'boleto' | 'pix';
  @IsOptional() @IsString() @Length(3, 500) cardToken?: string;
  @IsOptional() @IsString() @Length(2, 120) customerName?: string;
  @IsOptional() @IsString() @Length(3, 160) customerEmail?: string;
  @IsOptional() @IsString() @Length(11, 18) customerDocument?: string;
}

export class ChangePlanDto {
  @IsString() @IsNotEmpty() planId!: string;
  @IsOptional() @IsEnum(BillingInterval) billingInterval?: BillingInterval;
  @IsOptional() @IsIn(['credit_card', 'boleto', 'pix']) paymentMethod?: 'credit_card' | 'boleto' | 'pix';
  @IsOptional() @IsString() @Length(3, 500) cardToken?: string;
  @IsOptional() @IsString() @Length(2, 120) customerName?: string;
  @IsOptional() @IsString() @Length(3, 160) customerEmail?: string;
  @IsOptional() @IsString() @Length(11, 18) customerDocument?: string;
}
