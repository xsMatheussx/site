import {
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
} from 'class-validator';
import { ListQueryDto } from '../../../common/pagination';
import { API_KEY_SCOPES, WEBHOOK_EVENTS, WEBHOOK_EVENT_WILDCARD } from '../integrations.constants';

export class CreateApiKeyDto {
  @IsString() @Length(2, 80) name!: string;
  // Omitido = todos os scopes de leitura atuais.
  @IsOptional() @IsArray() @IsIn(API_KEY_SCOPES as unknown as string[], { each: true })
  scopes?: string[];
  @IsOptional() @IsISO8601() expiresAt?: string;
}

export class CreateWebhookEndpointDto {
  @IsString() @Length(8, 2048) url!: string;
  @IsOptional() @IsString() @Length(1, 200) description?: string;
  @IsArray()
  @IsIn([...WEBHOOK_EVENTS, WEBHOOK_EVENT_WILDCARD] as unknown as string[], { each: true })
  events!: string[];
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateWebhookEndpointDto {
  @IsOptional() @IsString() @Length(8, 2048) url?: string;
  @IsOptional() @IsString() @Length(1, 200) description?: string;
  @IsOptional() @IsArray()
  @IsIn([...WEBHOOK_EVENTS, WEBHOOK_EVENT_WILDCARD] as unknown as string[], { each: true })
  events?: string[];
  @IsOptional() @IsBoolean() active?: boolean;
  // true gera um segredo novo e devolve em claro uma única vez.
  @IsOptional() @IsBoolean() rotateSecret?: boolean;
}

export class AuditLogsQueryDto extends ListQueryDto {
  @IsOptional() @IsString() @Length(1, 120) action?: string;
  @IsOptional() @IsString() @Length(1, 80) actorId?: string;
  @IsOptional() @IsString() @Length(1, 80) organizationId?: string;
  @IsOptional() @IsString() @Length(1, 80) targetType?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
}
