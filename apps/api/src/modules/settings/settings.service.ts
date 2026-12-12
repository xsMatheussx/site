import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { commissionGuaranteeDays } from '../../common/commission';

/**
 * Toggles operacionais persistidos (editáveis pelo admin) + leitura
 * somente-leitura da configuração de infraestrutura (ambiente).
 * Segredos nunca são expostos: só "configurado ou não".
 */
export const TOGGLE_DEFAULTS = {
  registrationsOpen: true,
  checkoutEnabled: true,
  affiliateApplicationsOpen: true,
} as const;

export type ToggleKey = keyof typeof TOGGLE_DEFAULTS;

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  // Toggles são lidos em caminho quente (checkout/cadastro): cache
  // curto em memória, invalidado na escrita. Outras instâncias veem
  // a mudança em até 5s.
  private cache: { at: number; values: Record<ToggleKey, boolean> } | null = null;

  async toggles(): Promise<Record<ToggleKey, boolean>> {
    if (this.cache && Date.now() - this.cache.at < 5000) return { ...this.cache.values };
    const rows = await this.prisma.platformSetting.findMany({
      where: { key: { in: Object.keys(TOGGLE_DEFAULTS) } },
    });
    const result = { ...TOGGLE_DEFAULTS } as Record<ToggleKey, boolean>;
    for (const row of rows) {
      if (typeof row.value === 'boolean') result[row.key as ToggleKey] = row.value;
    }
    this.cache = { at: Date.now(), values: result };
    return { ...result };
  }

  async isEnabled(key: ToggleKey): Promise<boolean> {
    return (await this.toggles())[key];
  }

  async updateToggles(adminUserId: string, patch: Partial<Record<ToggleKey, boolean>>) {
    const entries = (Object.keys(TOGGLE_DEFAULTS) as ToggleKey[]).filter(
      (key) => typeof patch[key] === 'boolean',
    );
    await this.prisma.$transaction([
      ...entries.map((key) =>
        this.prisma.platformSetting.upsert({
          where: { key },
          update: { value: patch[key] as boolean, updatedById: adminUserId },
          create: { key, value: patch[key] as boolean, updatedById: adminUserId },
        }),
      ),
      this.prisma.auditLog.create({
        data: {
          userId: adminUserId,
          action: 'settings.toggles.update',
          entity: 'PlatformSetting',
          metadata: Object.fromEntries(entries.map((key) => [key, patch[key]])),
        },
      }),
    ]);
    this.cache = null;
    return this.toggles();
  }

  /** Configuração de ambiente, somente leitura e sem segredos. */
  environment() {
    const env = process.env;
    return {
      nodeEnv: env.NODE_ENV ?? 'development',
      paymentProvider: env.PAYMENT_PROVIDER ?? 'mock',
      paymentConfigured: (env.PAYMENT_PROVIDER ?? 'mock') !== 'mock' && Boolean(env.PAGARME_SECRET_KEY),
      storageProvider: env.STORAGE_PROVIDER ?? 'local',
      storageConfigured: (env.STORAGE_PROVIDER ?? 'local') !== 'local',
      smtpConfigured: Boolean(env.SMTP_HOST),
      redisConfigured: Boolean(env.REDIS_URL),
      webOriginConfigured: Boolean(env.WEB_ORIGIN),
      commissionGuaranteeDays: commissionGuaranteeDays(env),
    };
  }
}
