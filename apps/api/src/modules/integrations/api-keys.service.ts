import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { OrganizationRole } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuditService, AuditContext } from '../../common/audit.service';
import { ListQueryDto, paginate } from '../../common/pagination';
import { OrganizationsService } from '../organizations/organizations.service';
import { API_KEY_SCOPES, ApiKeyScope } from './integrations.constants';
import { CreateApiKeyDto } from './dto/integrations.dto';

/**
 * API keys da organização (somente leitura, escopo por tenant).
 *
 * - Formato: tz_live_<43 chars base64url de 32 bytes aleatórios>.
 * - Em claro só na resposta da criação; no banco, hash SHA-256
 *   (entropia alta dispensa KDF e permite lookup indexado) + prefixo
 *   para exibição mascarada.
 * - Gestão (criar/listar/revogar) é OWNER/ADMIN do tenant; não-membro
 *   recebe 404, como no resto das organizações.
 * - Autenticação nas rotas /integrations/v1/* via header X-Api-Key
 *   (ver ApiKeyGuard), com scope por rota e lastUsedAt atualizado.
 */

export type ApiKeyRow = {
  id: string;
  organizationId: string;
  name: string;
  keyHash: string;
  prefix: string;
  scopes: string[];
  createdById: string | null;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type AuthenticatedApiKey = {
  id: string;
  organizationId: string;
  scopes: string[];
};

export function hashApiKey(plaintext: string): string {
  return createHash('sha256').update(plaintext).digest('hex');
}

export function generateApiKey(): { plaintext: string; prefix: string; keyHash: string } {
  const plaintext = `tz_live_${randomBytes(32).toString('base64url')}`;
  return { plaintext, prefix: plaintext.slice(0, 16), keyHash: hashApiKey(plaintext) };
}

@Injectable()
export class ApiKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizations: OrganizationsService,
    private readonly audit: AuditService,
  ) {}

  // Delegate tipado localmente: o modelo entra no client gerado no
  // próximo `prisma generate` (schema/migration já existem).
  private get apiKeys(): any {
    return (this.prisma as any).apiKey;
  }

  private present(row: ApiKeyRow) {
    const { keyHash: _keyHash, ...rest } = row;
    return { ...rest, maskedKey: `${row.prefix}••••••••` };
  }

  async create(
    actorId: string,
    organizationId: string,
    dto: CreateApiKeyDto,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const scopes = [...new Set(dto.scopes?.length ? dto.scopes : [...API_KEY_SCOPES])];
    const invalid = scopes.filter((scope) => !API_KEY_SCOPES.includes(scope as ApiKeyScope));
    if (invalid.length) {
      throw new BadRequestException(`Scope inválido: ${invalid.join(', ')}.`);
    }
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    if (expiresAt && (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date())) {
      throw new BadRequestException('expiresAt precisa ser uma data futura.');
    }
    const generated = generateApiKey();
    const row: ApiKeyRow = await this.apiKeys.create({
      data: {
        organizationId,
        name: dto.name.trim(),
        keyHash: generated.keyHash,
        prefix: generated.prefix,
        scopes,
        createdById: actorId,
        expiresAt,
      },
    });
    await this.audit.record({
      action: 'api_key.created',
      actorId,
      organizationId,
      targetType: 'ApiKey',
      targetId: row.id,
      metadata: { name: row.name, prefix: row.prefix, scopes },
      ...context,
    });
    // Única vez que o valor em claro sai da API.
    return { ...this.present(row), apiKey: generated.plaintext };
  }

  async list(actorId: string, organizationId: string, query: ListQueryDto) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const page = await paginate(
      this.apiKeys,
      {
        where: {
          organizationId,
          ...(query.q?.trim()
            ? { name: { contains: query.q.trim(), mode: 'insensitive' } }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
      },
      query,
    );
    return { data: (page.data as ApiKeyRow[]).map((row) => this.present(row)), meta: page.meta };
  }

  async revoke(
    actorId: string,
    organizationId: string,
    apiKeyId: string,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const row: ApiKeyRow | null = await this.apiKeys.findFirst({
      where: { id: apiKeyId, organizationId },
    });
    if (!row) throw new NotFoundException('API key não encontrada nesta organização.');
    if (row.revokedAt) throw new BadRequestException('Esta API key já está revogada.');
    const updated: ApiKeyRow = await this.apiKeys.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    });
    await this.audit.record({
      action: 'api_key.revoked',
      actorId,
      organizationId,
      targetType: 'ApiKey',
      targetId: row.id,
      metadata: { name: row.name, prefix: row.prefix },
      ...context,
    });
    return this.present(updated);
  }

  /**
   * Autentica o header X-Api-Key. Revogada/expirada/desconhecida é
   * 401 genérico (não confirma existência). Atualiza lastUsedAt sem
   * derrubar a requisição se a escrita falhar.
   */
  async authenticate(plaintext: string | undefined): Promise<AuthenticatedApiKey> {
    if (!plaintext || !plaintext.startsWith('tz_live_')) {
      throw new UnauthorizedException('API key inválida.');
    }
    const row: ApiKeyRow | null = await this.apiKeys.findUnique({
      where: { keyHash: hashApiKey(plaintext) },
    });
    if (!row || row.revokedAt || (row.expiresAt && row.expiresAt <= new Date())) {
      throw new UnauthorizedException('API key inválida.');
    }
    void this.apiKeys
      .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
      .catch(() => undefined);
    return { id: row.id, organizationId: row.organizationId, scopes: row.scopes };
  }
}
