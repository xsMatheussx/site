import { BadRequestException, Injectable } from '@nestjs/common';
import { VisitorEventType } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';

export const ANALYTICS_CONSENT_VERSION = 'cookies-2026-12-13';

const EVENT_TYPES = new Set<string>(Object.values(VisitorEventType));
const DEVICES = new Set(['mobile', 'tablet', 'desktop']);

/** Limpa texto livre curto: sem HTML, sem quebras, tamanho limitado. */
function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[<>"'`\u0000-\u001f]/g, '').trim().slice(0, max);
  return text || null;
}

/** Caminho sem query (query pode carregar token/e-mail) e sem ids longos. */
export function cleanPath(value: unknown): string | null {
  const raw = clean(value, 200);
  if (!raw || !raw.startsWith('/')) return null;
  const path = raw.split('?')[0].split('#')[0];
  // Nunca guardar token de acesso/entrega embutido na URL.
  return path.replace(/\/access\/[^/]+/g, '/access/[token]');
}

export function deviceFromUserAgent(userAgent: string | undefined): string {
  const ua = String(userAgent ?? '');
  if (/iPad|Tablet/i.test(ua)) return 'tablet';
  if (/Mobi|Android|iPhone/i.test(ua)) return 'mobile';
  return 'desktop';
}

/**
 * Hash de IP com sal que muda todo dia: serve para contar visitas do
 * dia sem permitir acompanhar a mesma pessoa entre dias (LGPD).
 */
export function ipHashForDay(ip: string, day = new Date().toISOString().slice(0, 10)): string {
  const salt = process.env.ANALYTICS_IP_SALT ?? process.env.JWT_ACCESS_SECRET ?? 'tz-analytics';
  return createHash('sha256').update(`${salt}:${day}:${ip}`).digest('hex');
}

@Injectable()
export class AnalyticsService {
  private lastCleanup = 0;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Registra um evento de visitante. Só com consentimento explícito
   * do banner de cookies; qualquer campo fora da lista é ignorado
   * (o DTO já barra, aqui é a segunda trava). Nada de senha, e-mail,
   * documento ou IP cru entra nesta tabela.
   */
  async record(body: any, meta: { ip?: string; userAgent?: string }) {
    if (body?.consent !== true) {
      throw new BadRequestException('Analytics só é registrado com consentimento.');
    }
    const type = String(body?.type ?? '');
    if (!EVENT_TYPES.has(type)) throw new BadRequestException('Tipo de evento inválido.');
    const path = cleanPath(body?.path);
    if (!path) throw new BadRequestException('Caminho inválido.');
    const visitorId = clean(body?.visitorId, 80);
    if (!visitorId || visitorId.length < 8) {
      throw new BadRequestException('Visitante inválido.');
    }
    const device = DEVICES.has(String(body?.device))
      ? String(body.device)
      : deviceFromUserAgent(meta.userAgent);

    await this.prisma.visitorEvent.create({
      data: {
        type: type as VisitorEventType,
        path,
        productSlug: clean(body?.productSlug, 120),
        referrerHost: clean(body?.referrerHost, 120),
        utmSource: clean(body?.utmSource, 80),
        utmMedium: clean(body?.utmMedium, 80),
        utmCampaign: clean(body?.utmCampaign, 80),
        device,
        visitorHash: createHash('sha256').update(visitorId).digest('hex'),
        ipHash: meta.ip ? ipHashForDay(meta.ip) : null,
        consentVersion: clean(body?.consentVersion, 40) ?? ANALYTICS_CONSENT_VERSION,
      },
    });
    void this.cleanupOldEvents();
    return { ok: true };
  }

  /** Retenção curta (padrão 180 dias), limpeza no máximo 1x/dia. */
  private async cleanupOldEvents() {
    const now = Date.now();
    if (now - this.lastCleanup < 24 * 60 * 60 * 1000) return;
    this.lastCleanup = now;
    const days = Math.min(
      Math.max(Number(process.env.ANALYTICS_RETENTION_DAYS ?? 180) || 180, 7),
      730,
    );
    try {
      await this.prisma.visitorEvent.deleteMany({
        where: { createdAt: { lt: new Date(now - days * 86400000) } },
      });
    } catch {
      // Limpeza é oportunista; falha aqui não pode quebrar o registro.
    }
  }

  /** Números agregados para o painel admin (sem dado individual). */
  async summary(daysInput?: number) {
    const days = [7, 30, 90].includes(Number(daysInput)) ? Number(daysInput) : 30;
    const from = new Date(Date.now() - days * 86400000);
    const where = { createdAt: { gte: from } };

    const [byType, topPages, topProducts, byDevice, bySource, visitors, events] =
      await Promise.all([
        this.prisma.visitorEvent.groupBy({ by: ['type'], where, _count: { _all: true } }),
        this.prisma.visitorEvent.groupBy({
          by: ['path'],
          where: { ...where, type: VisitorEventType.PAGE_VIEW },
          _count: { _all: true },
          orderBy: { _count: { path: 'desc' } },
          take: 10,
        }),
        this.prisma.visitorEvent.groupBy({
          by: ['productSlug'],
          where: { ...where, type: VisitorEventType.PRODUCT_VIEW, productSlug: { not: null } },
          _count: { _all: true },
          orderBy: { _count: { productSlug: 'desc' } },
          take: 10,
        }),
        this.prisma.visitorEvent.groupBy({ by: ['device'], where, _count: { _all: true } }),
        this.prisma.visitorEvent.groupBy({
          by: ['utmSource'],
          where: { ...where, utmSource: { not: null } },
          _count: { _all: true },
          orderBy: { _count: { utmSource: 'desc' } },
          take: 10,
        }),
        this.prisma.visitorEvent.findMany({
          where,
          select: { visitorHash: true },
          distinct: ['visitorHash'],
        }),
        this.prisma.visitorEvent.findMany({
          where,
          select: { createdAt: true, type: true },
          orderBy: { createdAt: 'asc' },
        }),
      ]);

    const totals: Record<string, number> = {
      PAGE_VIEW: 0, PRODUCT_VIEW: 0, CHECKOUT_START: 0, PURCHASE: 0,
    };
    for (const row of byType) totals[row.type] = row._count._all;

    const daily = new Map<string, { date: string; pageViews: number; purchases: number }>();
    for (let i = days - 1; i >= 0; i -= 1) {
      const date = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      daily.set(date, { date, pageViews: 0, purchases: 0 });
    }
    for (const event of events) {
      const bucket = daily.get(event.createdAt.toISOString().slice(0, 10));
      if (!bucket) continue;
      if (event.type === VisitorEventType.PAGE_VIEW) bucket.pageViews += 1;
      if (event.type === VisitorEventType.PURCHASE) bucket.purchases += 1;
    }

    const checkoutStarts = totals.CHECKOUT_START;
    return {
      days,
      totals: {
        ...totals,
        uniqueVisitors: visitors.length,
        checkoutConversionRate:
          checkoutStarts > 0 ? Number((totals.PURCHASE / checkoutStarts).toFixed(4)) : null,
      },
      topPages: topPages.map((r) => ({ path: r.path, views: r._count._all })),
      topProducts: topProducts.map((r) => ({ productSlug: r.productSlug, views: r._count._all })),
      byDevice: byDevice.map((r) => ({ device: r.device, events: r._count._all })),
      byUtmSource: bySource.map((r) => ({ utmSource: r.utmSource, events: r._count._all })),
      daily: [...daily.values()],
    };
  }
}
