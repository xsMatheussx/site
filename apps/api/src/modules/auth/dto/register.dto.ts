import { Equals, IsBoolean, IsEmail, IsOptional, IsString, Length, MinLength } from 'class-validator';

export class RegisterDto {
  @IsEmail() email!: string;
  @IsString() @Length(2, 120) name!: string;
  @IsString() @MinLength(8) password!: string;
  // Aceite obrigatório dos Termos de Uso e da Política de Privacidade
  // vigentes; a versão aceita é registrada na tabela Consent (LGPD).
  @IsBoolean()
  @Equals(true, { message: 'É preciso aceitar os Termos de Uso e a Política de Privacidade para criar a conta.' })
  acceptedTerms!: boolean;
  // Consentimento opcional de marketing (pode ser revogado depois).
  @IsOptional() @IsBoolean() marketingConsent?: boolean;
}
