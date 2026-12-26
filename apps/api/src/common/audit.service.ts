import { Injectable, Logger } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaService } from '../database/prisma.service';
import { ListQueryDto, paginate } from './pagination';

/**
 * Trilha de auditoria central.
 *
 * Convenções (as mesmas dos writes que já existiam nos serviços):
 * - action: código estável pontuado (ex.: 'organization.invitation_created',
 *   'keys.imported', 'payout.approved').
 * - actorId: usuário que agiu; null = sistema/job/webhook.
 * - targetType/targetId: alvo da ação (gravados em entity/entityId,
 *   nomes históricos da tabela).
 * - organizationId: tenant da ação quando houver; null em ação de
 *   plataforma/conta. Linhas antigas de billing/organizações têm
 *   entity='Organization' e entityId=<org>: a consulta do admin
 *   reconhece esse formato como fallback do filtro por organização.
 * - metadata: ids e contagens apenas. Nunca segredo, token ou valor
 *   de key — record() ainda remove chaves com cara de segredo por
 *   defesa em profundidade.
 * - ip/userAgent: da requisição HTTP quando a ação passa por uma;
 *   via auditContextFromRequest(req) ou automaticamente quando o
 *   AuditContextInterceptor está registrado (AsyncLocalStorage).
 */

export type AuditContext = { ip?: string | null; userAgent?: string | null };

export type AuditRecordInput = {
  action: string;
  actorId?: string | null;
  organizationId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
  ip?: string | null;
  userAgent?: string | null;
};

export type AuditLogFilters = {
  action?: string;
  actorId?: string;
  organizationId?: string;
  targetType?: string;
  from?: string;
  to?: string;
};

const auditContextStorage = new AsyncLocalStorage<AuditContext>();

/** Roda fn com ip/userAgent disponíveis para record() sem passar req. */
export function runWithAuditContext<T>(context: AuditContext, fn: () => T): T {
  return auditContextStorage.run(context, fn);
}

export function currentAuditContext(): AuditContext {
  return auditContextStorage.getStore() ?? {};
}

/** Extrai ip/userAgent de uma requisição Express (req.ip respeita TRUST_PROXY). */
export function auditContextFromRequest(req: any): AuditContext {
  const ip = String(req?.ip || '').split(',')[0].trim() || null;
  const userAgent = String(req?.headers?.['user-agent'] || '').slice(0, 512) || null;
  return { ip, userAgent };
}

const SECRET_KEY_PATTERN = /(secret|token|password|passwd|authorization|api[-_]?key|key[-_]?value|private)/i;

/** Remove recursivamente chaves com cara de segredo do metadata. */
export function sanitizeAuditMetadata(
  value: Record<string, unknown> | null | undefined,
  depth = 0,
): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key)) continue;
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && !(entry instanceof Date)) {
      out[key] = depth < 3 ? sanitizeAuditMetadata(entry as Record<string, unknown>, depth + 1) : null;
    } else if (Array.isArray(entry)) {
      out[key] = entry.slice(0, 50).map((item) =>
        item && typeof item === 'object' && depth < 3
          ? sanitizeAuditMetadata(item as Record<string, unknown>, depth + 1)
          : item,
      );
    } else {
      out[key] = entry;
    }
  }
  return out;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  private data(input: AuditRecordInput) {
    const context = currentAuditContext();
    return {
      userId: input.actorId ?? null,
      organizationId: input.organizationId ?? null,
      action: input.action,
      entity: input.targetType ?? null,
      entityId: input.targetId ?? null,
      metadata: sanitizeAuditMetadata(input.metadata),
      ip: input.ip ?? context.ip ?? null,
      userAgent: input.userAgent ?? context.userAgent ?? null,
    };
  }

  /**
   * Registra fora de transação. Falha de auditoria não derruba a ação
   * já concluída (só loga): quem precisa de atomicidade usa
   * recordInTx dentro da própria transação.
   */
  async record(input: AuditRecordInput): Promise<void> {
    try {
      // Cast: organizationId/ip/userAgent entram no client gerado no
      // próximo `prisma generate` (schema já tem as colunas).
      await this.prisma.auditLog.create({ data: this.data(input) as any });
    } catch (error) {
      this.logger.error(
        `Falha ao gravar auditoria (${input.action}): ${(error as Error).message}`,
      );
    }
  }

  /** Registra dentro da transação do chamador: falha volta tudo atrás. */
  async recordInTx(tx: any, input: AuditRecordInput): Promise<void> {
    await tx.auditLog.create({ data: this.data(input) });
  }

  /**
   * Listagem do admin (GET /admin/audit-logs). Filtros: action exata,
   * actorId, organizationId (com fallback entity='Organization' para
   * linhas gravadas antes da coluna existir), targetType e janela
   * from/to (ISO). Busca livre q casa com a action.
   */
  async listAuditLogs(query: ListQueryDto, filters: AuditLogFilters) {
    const from = filters.from ? new Date(filters.from) : null;
    const to = filters.to ? new Date(filters.to) : null;
    const term = query.q?.trim();
    const where: Record<string, unknown> = {
      ...(term ? { action: { contains: term, mode: 'insensitive' } } : {}),
      ...(filters.action ? { action: filters.action } : {}),
      ...(filters.actorId ? { userId: filters.actorId } : {}),
      ...(filters.targetType ? { entity: filters.targetType } : {}),
      ...(filters.organizationId
        ? {
            OR: [
              { organizationId: filters.organizationId },
              { entity: 'Organization', entityId: filters.organizationId },
            ],
          }
        : {}),
      ...((from && !Number.isNaN(from.getTime())) || (to && !Number.isNaN(to.getTime()))
        ? {
            createdAt: {
              ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
              ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
            },
          }
        : {}),
    };
    const page = await paginate(
      this.prisma.auditLog as never,
      { where, orderBy: { createdAt: 'desc' } },
      query,
    );
    return {
      data: (page.data as any[]).map((row) => ({
        ...row,
        // Aliases com os nomes do contrato; entity/userId continuam
        // presentes para não quebrar quem já consome /admin/logs.
        actorId: row.userId ?? null,
        targetType: row.entity ?? null,
        targetId: row.entityId ?? null,
      })),
      meta: page.meta,
    };
  }
}
