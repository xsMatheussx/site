import { IsOptional, IsString, Length, MinLength } from 'class-validator';

export class UpdateProfileDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @Length(0, 500) bio?: string;
  @IsOptional() @IsString() @Length(0, 30) phone?: string;
  @IsOptional() @IsString() @Length(0, 500) avatarUrl?: string;
}

export class ChangePasswordDto {
  @IsString() @MinLength(1) currentPassword!: string;
  @IsString() @MinLength(8) newPassword!: string;
}

import { IsEmail } from 'class-validator';

export class RequestEmailChangeDto {
  @IsEmail() newEmail!: string;
  @IsString() @MinLength(1) currentPassword!: string;
}

export class ConfirmEmailChangeDto {
  @IsString() @MinLength(10) token!: string;
}

export class DeleteAccountDto {
  @IsString() @MinLength(1) currentPassword!: string;
  @IsString() confirm!: string;
}

export class TwoFactorSetupDto {
  @IsString() @MinLength(1) currentPassword!: string;
}

export class TwoFactorCodeDto {
  @IsString() @Length(6, 20) code!: string;
}

export class TwoFactorDisableDto {
  @IsString() @MinLength(1) currentPassword!: string;
  @IsString() @Length(6, 20) code!: string;
}

import { IsBoolean } from 'class-validator';

export class ExportDataDto {
  @IsString() @MinLength(1) currentPassword!: string;
}

export class MarketingConsentDto {
  @IsBoolean() granted!: boolean;
}
