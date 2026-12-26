import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { GamePlatform, ProductStatus, ProductType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../../common/audit.service';
import { BillingService } from '../billing/billing.service';
import { parseCatalogCsv } from './catalog-csv';

/**
 * Import de catálogo (admin): CSV de jogos -> Product GAME_KEY em
 * DRAFT + Offer com o preço do arquivo. Nunca publica sozinho,
 * nunca inventa dado: preço, capa, descrição e categoria vêm do
 * arquivo (categoria ausente cai no default do schema); linha sem
 * preço válido é erro, não chute.
 *
 * Colunas (cabeçalho, caixa-insensível):
 *   name, slug, platform, category?, priceCents e/ou price,
 *   coverUrl?, description?
 * - platform: STEAM | MICROSOFT_PC (aceita "Microsoft PC"/"MICROSOFT").
 * - priceCents: inteiro >= 0. price: decimal "49.90" ou "49,90"
 *   (com "R$" opcional). Se os dois vierem, precisam concordar.
 * - slug: mesmo formato do cadastro manual, único no arquivo e no
 *   banco — duplicado é "skipped", não sobrescreve nada.
 *
 * Organização é explícita na requisição e validada; o produto nasce
 * nela, com producerId = admin que importou. Limite de produtos do
 * plano da organização é respeitado linha a linha (como no cadastro
 * manual). Relatório por linha: imported | skipped | error.
 */

export const CATALOG_IMPORT_MAX_BYTES = 1024 * 1024;
export const CATALOG_IMPORT_MAX_ROWS = 500;
const MAX_PRICE_CENTS = 100_000_000;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KNOWN_COLUMNS = new Set([
  'name', 'slug', 'platform', 'category', 'pricecents', 'price', 'coverurl', 'description',
]);

export type CatalogImportRowResult = {
  line: number;
  slug: string | null;
  status: 'imported' | 'skipped' | 'error';
  productId?: string;
  errors: string[];
};

export type CatalogImportReport = {
  organizationId: string;
  totalRows: number;
  imported: number;
  skipped: number;
  errors: number;
  rows: CatalogImportRowResult[];
};

type ValidRow = {
  line: number;
  name: string;
  slug: string;
  platform: GamePlatform;
  category?: string;
  priceCents: number;
  coverUrl?: string;
  description?: string;
};

function parsePlatform(raw: string): GamePlatform | null {
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (normalized === 'STEAM') return GamePlatform.STEAM;
  if (normalized === 'MICROSOFT_PC' || normalized === 'MICROSOFT') {
    return GamePlatform.MICROSOFT_PC;
  }
  return null;
}

/** "49.90" | "49,90" | "R$ 1.234,56" -> centavos; null se inválido. */
export function parsePriceToCents(raw: string): number | null {
  let text = raw.trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '');
  if (!text || !/^[0-9.,]+$/.test(text)) return null;
  if (text.includes(',') && text.includes('.')) {
    // pt-BR: ponto é milhar, vírgula é decimal.
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (text.includes(',')) {
    text = text.replace(',', '.');
  }
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

function validateRow(
  line: number,
  get: (column: string) => string,
): { row?: ValidRow; slug: string | null; errors: string[] } {
  const errors: string[] = [];
  const name = get('name');
  const slug = get('slug').toLowerCase();
  const platformRaw = get('platform');
  const category = get('category');
  const priceCentsRaw = get('pricecents');
  const priceRaw = get('price');
  const coverUrl = get('coverurl');
  const description = get('description');

  if (name.length < 3 || name.length > 120) errors.push('name deve ter 3–120 caracteres.');
  if (slug.length < 3 || slug.length > 160 || !SLUG_PATTERN.test(slug)) {
    errors.push('slug inválido (minúsculas, números e hífens, 3–160 caracteres).');
  }
  const platform = parsePlatform(platformRaw);
  if (!platform) errors.push('platform deve ser STEAM ou MICROSOFT_PC.');
  if (category && (category.length < 2 || category.length > 80)) {
    errors.push('category deve ter 2–80 caracteres.');
  }
  if (description.length > 5000) errors.push('description deve ter no máximo 5000 caracteres.');
  if (coverUrl) {
    let urlOk = coverUrl.length <= 1000;
    if (urlOk) {
      try {
        const url = new URL(coverUrl);
        urlOk = url.protocol === 'http:' || url.protocol === 'https:';
      } catch {
        urlOk = false;
      }
    }
    if (!urlOk) errors.push('coverUrl deve ser uma URL http(s) válida (máx. 1000 caracteres).');
  }

  let priceCents: number | null = null;
  if (priceCentsRaw) {
    if (!/^\d+$/.test(priceCentsRaw)) {
      errors.push('priceCents deve ser inteiro >= 0.');
    } else {
      priceCents = Number(priceCentsRaw);
    }
  }
  if (priceRaw) {
    const fromPrice = parsePriceToCents(priceRaw);
    if (fromPrice === null) {
      errors.push('price deve ser decimal >= 0 com no máximo 2 casas (ex.: 49.90 ou 49,90).');
    } else if (priceCents !== null && priceCents !== fromPrice) {
      errors.push('priceCents e price divergem.');
    } else {
      priceCents = fromPrice;
    }
  }
  if (priceCents === null && !priceCentsRaw && !priceRaw) {
    errors.push('preço ausente: informe priceCents ou price (preço não é inventado).');
  }
  if (priceCents !== null && priceCents > MAX_PRICE_CENTS) {
    errors.push(`preço acima do teto de ${MAX_PRICE_CENTS} centavos.`);
  }

  if (errors.length > 0 || !platform || priceCents === null) {
    return { slug: slug || null, errors };
  }
  return {
    slug,
    errors,
    row: {
      line,
      name,
      slug,
      platform,
      ...(category ? { category } : {}),
      priceCents,
      ...(coverUrl ? { coverUrl } : {}),
      ...(description ? { description } : {}),
    },
  };
}

@Injectable()
export class CatalogImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Optional() private readonly billing?: BillingService,
  ) {}

  async importCatalog(
    adminUserId: string,
    organizationId: string,
    csvText: string,
    sourceName?: string,
  ): Promise<CatalogImportReport> {
    if (!organizationId || typeof organizationId !== 'string') {
      throw new BadRequestException('organizationId é obrigatório: a organização do catálogo é explícita.');
    }
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!organization) {
      throw new BadRequestException('Organização não encontrada para o import.');
    }
    if (Buffer.byteLength(csvText ?? '', 'utf8') > CATALOG_IMPORT_MAX_BYTES) {
      throw new BadRequestException(
        `CSV acima do limite de ${CATALOG_IMPORT_MAX_BYTES} bytes.`,
      );
    }

    let parsed;
    try {
      parsed = parseCatalogCsv(csvText);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    const headers = parsed.headers.map((h) => h.toLowerCase());
    const unknown = headers.filter((h) => !KNOWN_COLUMNS.has(h));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Coluna(s) desconhecida(s): ${unknown.join(', ')}. Esperado: name, slug, platform, category, priceCents/price, coverUrl, description.`,
      );
    }
    for (const required of ['name', 'slug', 'platform']) {
      if (!headers.includes(required)) {
        throw new BadRequestException(`Coluna obrigatória ausente: ${required}.`);
      }
    }
    if (!headers.includes('pricecents') && !headers.includes('price')) {
      throw new BadRequestException('Coluna de preço ausente: informe priceCents e/ou price.');
    }
    if (parsed.rows.length === 0) {
      throw new BadRequestException('CSV sem linhas de dados.');
    }
    if (parsed.rows.length > CATALOG_IMPORT_MAX_ROWS) {
      throw new BadRequestException(
        `CSV com ${parsed.rows.length} linhas acima do limite de ${CATALOG_IMPORT_MAX_ROWS} por import.`,
      );
    }

    const results: CatalogImportRowResult[] = [];
    const seenSlugs = new Set<string>();

    for (const csvRow of parsed.rows) {
      const byLower = new Map(
        Object.entries(csvRow.values).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const { row, slug, errors } = validateRow(csvRow.line, (c) => byLower.get(c) ?? '');
      if (!row) {
        results.push({ line: csvRow.line, slug, status: 'error', errors });
        continue;
      }
      if (seenSlugs.has(row.slug)) {
        results.push({
          line: row.line, slug: row.slug, status: 'skipped',
          errors: ['slug duplicado no arquivo (primeira ocorrência vale).'],
        });
        continue;
      }
      seenSlugs.add(row.slug);

      const existing = await this.prisma.product.findUnique({
        where: { slug: row.slug },
        select: { id: true },
      });
      if (existing) {
        results.push({
          line: row.line, slug: row.slug, status: 'skipped',
          errors: ['slug já existe no catálogo; nada foi sobrescrito.'],
        });
        continue;
      }

      try {
        if (this.billing) await this.billing.assertCanCreateProduct(organizationId);
        const product = await this.prisma.$transaction(async (tx: any) => {
          const created = await tx.product.create({
            data: {
              name: row.name,
              slug: row.slug,
              description: row.description ?? null,
              ...(row.category ? { category: row.category } : {}),
              coverUrl: row.coverUrl ?? null,
              type: ProductType.GAME_KEY,
              platform: row.platform,
              // Draft sempre: publicar é decisão manual posterior.
              status: ProductStatus.DRAFT,
              producerId: adminUserId,
              organizationId,
            },
            select: { id: true },
          });
          await tx.offer.create({
            data: { productId: created.id, name: row.name, price: row.priceCents },
          });
          return created;
        });
        results.push({
          line: row.line, slug: row.slug, status: 'imported',
          productId: product.id, errors: [],
        });
      } catch (error: any) {
        // Corrida de slug único entre a checagem e o insert vira skip;
        // limite de plano e demais falhas viram erro da linha.
        if (error?.code === 'P2002') {
          results.push({
            line: row.line, slug: row.slug, status: 'skipped',
            errors: ['slug já existe no catálogo; nada foi sobrescrito.'],
          });
        } else {
          results.push({
            line: row.line, slug: row.slug, status: 'error',
            errors: [String(error?.message ?? 'Falha ao importar a linha.').slice(0, 300)],
          });
        }
      }
    }

    const report: CatalogImportReport = {
      organizationId,
      totalRows: results.length,
      imported: results.filter((r) => r.status === 'imported').length,
      skipped: results.filter((r) => r.status === 'skipped').length,
      errors: results.filter((r) => r.status === 'error').length,
      rows: results,
    };

    await this.audit.record({
      action: 'catalog.imported',
      actorId: adminUserId,
      organizationId,
      targetType: 'Organization',
      targetId: organizationId,
      metadata: {
        sourceName: sourceName?.slice(0, 200) ?? null,
        totalRows: report.totalRows,
        imported: report.imported,
        skipped: report.skipped,
        errors: report.errors,
        productIds: results
          .filter((r) => r.productId)
          .map((r) => r.productId)
          .slice(0, 50),
      },
    });

    return report;
  }
}
