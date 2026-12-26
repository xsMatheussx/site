import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { OrganizationRole } from '@prisma/client';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuditService, AuditContext } from '../../common/audit.service';
import { decryptGameKey, encryptGameKey } from '../../common/game-key-crypto';
import { ListQueryDto, paginate } from '../../common/pagination';
import { OrganizationsService } from '../organizations/organizations.service';
import {
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_WILDCARD,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_TIMEOUT_MS,
  WebhookEventName,
} from './integrations.constants';
import { CreateWebhookEndpointDto, UpdateWebhookEndpointDto } from './dto/integrations.dto';
import { assertWebhookUrlAllowed } from './webhook-url';
import { JobsService } from '../jobs/jobs.service';

/**
 * Webhooks de saída da organização.
 *
 * Entrega: POST JSON { id, event, createdAt, organizationId, data }
 * com headers x-tz-event, x-tz-delivery-id, x-tz-timestamp e
 * x-tz-signature: sha256=<HMAC-SHA256(segredo, "<timestamp>.<corpo>")>.
 * Quem recebe confere a assinatura com o segredo mostrado na criação
 * (e rejeita timestamp velho para barrar replay).
 *
 * Segredo: gerado no servidor (whsec_...), mostrado em claro uma
 * única vez, guardado cifrado AES-256-GCM com KEY_ENCRYPTION_KEY
 * (mesma derivação das keys de jogos — encryptGameKey/decryptGameKey
 * são genéricos apesar do nome) + hash/prefixo para exibição.
 *
 * Retry: emit() cria a entrega e tenta na hora; falha agenda
 * nextAttemptAt com backoff até WEBHOOK_MAX_ATTEMPTS. Não há job
 * próprio aqui: processDueDeliveries() é o ponto que um job do pai
 * (ou o endpoint manual process-due) chama para drenar os retries.
 */

export type WebhookEndpointRow = {
  id: string;
  organizationId: string;
  url: string;
  description: string | null;
  secretCiphertext: string;
  secretHash: string;
  secretPrefix: string;
  events: string[];
  active: boolean;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type WebhookDeliveryRow = {
  id: string;
  endpointId: string;
  organizationId: string;
  event: string;
  payload: unknown;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  attempts: number;
  responseStatus: number | null;
  responseBody: string | null;
  lastError: string | null;
  nextAttemptAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export function generateWebhookSecret(): {
  plaintext: string;
  prefix: string;
  secretHash: string;
  secretCiphertext: string;
} {
  const plaintext = `whsec_${randomBytes(32).toString('base64url')}`;
  return {
    plaintext,
    prefix: plaintext.slice(0, 14),
    secretHash: createHash('sha256').update(plaintext).digest('hex'),
    secretCiphertext: encryptGameKey(plaintext),
  };
}

export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly organizations: OrganizationsService,
    private readonly audit: AuditService,
    @Optional() private readonly jobs?: JobsService,
  ) {}

  onModuleInit() {
    if (!this.jobs) return;
    this.jobs.registerHandler('webhooks.process-due-deliveries', async () => {
      await this.processDueDeliveries(50);
    });
    const interval = Number(process.env.WEBHOOK_RETRY_INTERVAL_MS ?? 60000);
    if (interval > 0) this.jobs.scheduleRepeatable('webhooks.process-due-deliveries', interval);
  }

  // Delegates tipados localmente até o próximo `prisma generate`.
  private get endpoints(): any {
    return (this.prisma as any).webhookEndpoint;
  }

  private get deliveries(): any {
    return (this.prisma as any).webhookDelivery;
  }

  private present(row: WebhookEndpointRow) {
    const { secretCiphertext: _ciphertext, secretHash: _hash, ...rest } = row;
    return { ...rest, maskedSecret: `${row.secretPrefix}••••••••` };
  }

  private assertEvents(events: string[]) {
    const allowed: string[] = [...WEBHOOK_EVENTS, WEBHOOK_EVENT_WILDCARD];
    const invalid = events.filter((event) => !allowed.includes(event));
    if (!events.length || invalid.length) {
      throw new BadRequestException(
        `Evento inválido: ${invalid.join(', ') || '(nenhum)'}. Válidos: ${allowed.join(', ')}.`,
      );
    }
    return [...new Set(events)];
  }

  private async endpointInOrg(organizationId: string, endpointId: string) {
    const row: WebhookEndpointRow | null = await this.endpoints.findFirst({
      where: { id: endpointId, organizationId },
    });
    if (!row) throw new NotFoundException('Webhook não encontrado nesta organização.');
    return row;
  }

  // ------------------------------------------------------------ CRUD

  async create(
    actorId: string,
    organizationId: string,
    dto: CreateWebhookEndpointDto,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const url = await assertWebhookUrlAllowed(dto.url);
    const events = this.assertEvents(dto.events);
    const secret = generateWebhookSecret();
    const row: WebhookEndpointRow = await this.endpoints.create({
      data: {
        organizationId,
        url,
        description: dto.description?.trim() || null,
        secretCiphertext: secret.secretCiphertext,
        secretHash: secret.secretHash,
        secretPrefix: secret.prefix,
        events,
        active: dto.active ?? true,
        createdById: actorId,
      },
    });
    await this.audit.record({
      action: 'webhook_endpoint.created',
      actorId,
      organizationId,
      targetType: 'WebhookEndpoint',
      targetId: row.id,
      metadata: { url: row.url, events },
      ...context,
    });
    // Única vez que o segredo em claro sai da API.
    return { ...this.present(row), secret: secret.plaintext };
  }

  async list(actorId: string, organizationId: string, query: ListQueryDto) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.MEMBER);
    const page = await paginate(
      this.endpoints,
      { where: { organizationId }, orderBy: { createdAt: 'desc' } },
      query,
    );
    return {
      data: (page.data as WebhookEndpointRow[]).map((row) => this.present(row)),
      meta: page.meta,
    };
  }

  async get(actorId: string, organizationId: string, endpointId: string) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.MEMBER);
    return this.present(await this.endpointInOrg(organizationId, endpointId));
  }

  async update(
    actorId: string,
    organizationId: string,
    endpointId: string,
    dto: UpdateWebhookEndpointDto,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const current = await this.endpointInOrg(organizationId, endpointId);
    const rotated = dto.rotateSecret ? generateWebhookSecret() : null;
    const row: WebhookEndpointRow = await this.endpoints.update({
      where: { id: current.id },
      data: {
        ...(dto.url ? { url: await assertWebhookUrlAllowed(dto.url) } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() || null }
          : {}),
        ...(dto.events ? { events: this.assertEvents(dto.events) } : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
        ...(rotated
          ? {
              secretCiphertext: rotated.secretCiphertext,
              secretHash: rotated.secretHash,
              secretPrefix: rotated.prefix,
            }
          : {}),
      },
    });
    await this.audit.record({
      action: rotated ? 'webhook_endpoint.secret_rotated' : 'webhook_endpoint.updated',
      actorId,
      organizationId,
      targetType: 'WebhookEndpoint',
      targetId: row.id,
      metadata: { url: row.url, events: row.events, active: row.active },
      ...context,
    });
    return {
      ...this.present(row),
      ...(rotated ? { secret: rotated.plaintext } : {}),
    };
  }

  async remove(
    actorId: string,
    organizationId: string,
    endpointId: string,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const current = await this.endpointInOrg(organizationId, endpointId);
    await this.endpoints.delete({ where: { id: current.id } });
    await this.audit.record({
      action: 'webhook_endpoint.deleted',
      actorId,
      organizationId,
      targetType: 'WebhookEndpoint',
      targetId: current.id,
      metadata: { url: current.url, events: current.events },
      ...context,
    });
    return { ok: true };
  }

  async listDeliveries(
    actorId: string,
    organizationId: string,
    query: ListQueryDto,
    endpointId?: string,
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.MEMBER);
    if (endpointId) await this.endpointInOrg(organizationId, endpointId);
    return paginate(
      this.deliveries,
      {
        where: {
          organizationId,
          ...(endpointId ? { endpointId } : {}),
          ...(query.q?.trim() ? { event: { contains: query.q.trim(), mode: 'insensitive' } } : {}),
        },
        orderBy: { createdAt: 'desc' },
      },
      query,
    );
  }

  // ---------------------------------------------------------- entrega

  /**
   * Emite um evento para todos os endpoints ativos da organização
   * assinantes dele (ou '*'), cria o log de entrega e tenta entregar
   * já. Nunca lança para o chamador: webhook quebrado não pode
   * derrubar venda/assinatura — a falha fica no log com retry.
   *
   * Pontos de chamada previstos (fiação pendente nos serviços donos):
   * sale.paid na confirmação de pagamento, subscription.changed nas
   * transições de billing, key.delivered na entrega da key.
   */
  async emit(
    organizationId: string,
    event: WebhookEventName,
    data: Record<string, unknown>,
  ): Promise<{ deliveries: number; succeeded: number }> {
    try {
      const rows: WebhookEndpointRow[] = await this.endpoints.findMany({
        where: { organizationId, active: true },
      });
      const targets = rows.filter(
        (row) => row.events.includes(event) || row.events.includes(WEBHOOK_EVENT_WILDCARD),
      );
      const results = await Promise.all(
        targets.map(async (endpoint) => {
          const delivery = await this.createDelivery(endpoint, event, data);
          return this.attemptDelivery(delivery.id);
        }),
      );
      return {
        deliveries: results.length,
        succeeded: results.filter((row) => row?.status === 'SUCCEEDED').length,
      };
    } catch (error) {
      this.logger.error(
        `emit(${event}) da organização ${organizationId} falhou: ${(error as Error).message}`,
      );
      return { deliveries: 0, succeeded: 0 };
    }
  }

  /** Ping de teste de um endpoint (mesmo inativo, para validar antes de ligar). */
  async sendTestPing(
    actorId: string,
    organizationId: string,
    endpointId: string,
    context: AuditContext = {},
  ) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    const endpoint = await this.endpointInOrg(organizationId, endpointId);
    const delivery = await this.createDelivery(endpoint, 'ping', {
      message: 'Ping de teste da TZ Store.',
      sentBy: actorId,
    });
    const attempted = await this.attemptDelivery(delivery.id);
    await this.audit.record({
      action: 'webhook_endpoint.test_ping',
      actorId,
      organizationId,
      targetType: 'WebhookEndpoint',
      targetId: endpoint.id,
      metadata: { deliveryId: delivery.id, status: attempted?.status ?? 'PENDING' },
      ...context,
    });
    return attempted ?? delivery;
  }

  private async createDelivery(
    endpoint: WebhookEndpointRow,
    event: string,
    data: Record<string, unknown>,
  ): Promise<WebhookDeliveryRow> {
    return this.deliveries.create({
      data: {
        endpointId: endpoint.id,
        organizationId: endpoint.organizationId,
        event,
        payload: data,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: new Date(),
      },
    });
  }

  /**
   * Drena entregas PENDING vencidas (retries). Sem job próprio de
   * propósito: o pai agenda isto no mecanismo de jobs dele ou usa o
   * endpoint manual POST .../webhooks/deliveries/process-due.
   */
  /** Versão manual/tenant do dreno de retries (OWNER/ADMIN). */
  async processDueForOrganization(actorId: string, organizationId: string) {
    await this.organizations.assertMembership(actorId, organizationId, OrganizationRole.ADMIN);
    return this.processDueDeliveries(50, organizationId);
  }

  async processDueDeliveries(
    limit = 50,
    organizationId?: string,
  ): Promise<{ processed: number; succeeded: number }> {
    const due: WebhookDeliveryRow[] = await this.deliveries.findMany({
      where: {
        status: 'PENDING',
        nextAttemptAt: { lte: new Date() },
        ...(organizationId ? { organizationId } : {}),
      },
      orderBy: { nextAttemptAt: 'asc' },
      take: Math.min(Math.max(limit, 1), 200),
    });
    let succeeded = 0;
    for (const delivery of due) {
      const result = await this.attemptDelivery(delivery.id);
      if (result?.status === 'SUCCEEDED') succeeded += 1;
    }
    return { processed: due.length, succeeded };
  }

  /**
   * Uma tentativa de entrega. Revalida a URL (anti-SSRF) antes de
   * sair, assina o corpo, POST com timeout e sem seguir redirect.
   * 2xx = SUCCEEDED; qualquer outra coisa agenda retry com backoff
   * até WEBHOOK_MAX_ATTEMPTS, quando vira FAILED definitivo.
   */
  async attemptDelivery(deliveryId: string): Promise<WebhookDeliveryRow | null> {
    const delivery: WebhookDeliveryRow | null = await this.deliveries.findUnique({
      where: { id: deliveryId },
    });
    if (!delivery || delivery.status !== 'PENDING') return delivery;
    const endpoint: WebhookEndpointRow | null = await this.endpoints.findUnique({
      where: { id: delivery.endpointId },
    });
    const attempt = delivery.attempts + 1;
    const fail = async (lastError: string, responseStatus: number | null, responseBody: string | null) => {
      const exhausted = attempt >= WEBHOOK_MAX_ATTEMPTS;
      return this.deliveries.update({
        where: { id: delivery.id },
        data: {
          attempts: attempt,
          status: exhausted ? 'FAILED' : 'PENDING',
          responseStatus,
          responseBody: responseBody?.slice(0, 500) ?? null,
          lastError: lastError.slice(0, 500),
          nextAttemptAt: exhausted
            ? null
            : new Date(Date.now() + WEBHOOK_RETRY_DELAYS_MS[attempt - 1]),
        },
      }) as Promise<WebhookDeliveryRow>;
    };

    if (!endpoint) return fail('Endpoint removido antes da entrega.', null, null);
    const secret = decryptGameKey(endpoint.secretCiphertext);
    if (!secret) return fail('Segredo do endpoint ilegível (KEY_ENCRYPTION_KEY trocada?).', null, null);

    try {
      await assertWebhookUrlAllowed(endpoint.url);
    } catch {
      return fail('URL bloqueada pela guarda anti-SSRF.', null, null);
    }

    const body = JSON.stringify({
      id: delivery.id,
      event: delivery.event,
      createdAt: delivery.createdAt,
      organizationId: delivery.organizationId,
      data: delivery.payload,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    try {
      const response = await fetch(endpoint.url, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'TZ-Store-Webhooks/1.0',
          'x-tz-event': delivery.event,
          'x-tz-delivery-id': delivery.id,
          'x-tz-timestamp': timestamp,
          'x-tz-signature': signWebhookPayload(secret, timestamp, body),
        },
        body,
      });
      const responseBody = await response.text().catch(() => '');
      if (response.status >= 200 && response.status < 300) {
        return this.deliveries.update({
          where: { id: delivery.id },
          data: {
            attempts: attempt,
            status: 'SUCCEEDED',
            responseStatus: response.status,
            responseBody: responseBody.slice(0, 500),
            lastError: null,
            nextAttemptAt: null,
            deliveredAt: new Date(),
          },
        }) as Promise<WebhookDeliveryRow>;
      }
      return fail(`HTTP ${response.status}`, response.status, responseBody);
    } catch (error) {
      return fail((error as Error).message || 'Falha de rede na entrega.', null, null);
    }
  }
}
