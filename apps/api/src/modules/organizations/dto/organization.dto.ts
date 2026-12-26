import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString, Length, Matches } from 'class-validator';
import { OrganizationRole } from '@prisma/client';

export class CreateOrganizationDto {
  @IsString() @IsNotEmpty() @Length(2, 120) name!: string;
  @IsOptional() @IsString() @Length(3, 80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: 'Slug inválido.' })
  slug?: string;
}

export class UpdateOrganizationDto {
  @IsOptional() @IsString() @Length(2, 120) name?: string;
  @IsOptional() @IsString() @Length(3, 80)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: 'Slug inválido.' })
  slug?: string;
}

export class InviteMemberDto {
  @IsEmail() email!: string;
  // OWNER nunca entra por convite: dono só por promoção feita pelo OWNER atual.
  @IsOptional() @IsEnum(OrganizationRole) role?: OrganizationRole;
}

export class UpdateMemberRoleDto {
  @IsEnum(OrganizationRole) role!: OrganizationRole;
}

export class AcceptInvitationDto {
  @IsString() @IsNotEmpty() @Length(10, 200) token!: string;
}
