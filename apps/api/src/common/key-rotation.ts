import {
  decryptGameKeyWith,
  encryptGameKeyWith,
  hashGameKeyWith,
} from './game-key-crypto';

/**
 * Rotação de KEY_ENCRYPTION_KEY (ver KEY_ROTATION.md na raiz).
 *
 * Re-cifra KeyUnit.keyCiphertext do material antigo para o novo e
 * recalcula KeyUnit.keyHash — o hash é HMAC com a chave derivada do
 * mesmo material (game-key-crypto.hashGameKeyWith), então ele muda
 * junto; sem recalcular, o dedupe de estoque quebraria.
 *
 * Também re-cifra WebhookEndpoint.secretCiphertext: os segredos de
 * webhook de saída usam a mesma derivação (encryptGameKey). O
 * secretHash deles é SHA-256 puro do segredo, não depende da chave,
 * e não muda. Pule com includeWebhooks=false só se souber o que
 * está fazendo (entregas quebram quando a env trocar).
 *
 * Propriedades:
 * - Idempotente/resumível: cada linha é classificada decifrando —
 *   se já decifra com o material novo, é pulada; se decifra com o
 *   antigo, é rotacionada; se não decifra com nenhum, é contada
 *   como falha e fica intocada. Rodar de novo após interrupção
 *   continua de onde parou, sem estado externo.
 * - Batches transacionais: as atualizações de um batch vão numa
 *   transação interativa; falha no meio volta o batch inteiro e a
 *   próxima execução retoma. Update é guardado pelo ciphertext
 *   lido (otimista): linha alterada concorrentemente aborta o
 *   batch em vez de sobrescrever.
 * - Dry-run: só classifica e conta, não escreve nada (nem auditoria).
 * - Logs só com contagens. Valor de key/segredo nunca é logado,
 *   retornado ou gravado em auditoria; o texto em claro existe só
 *   em memória durante o batch.
 */

export type KeyRotationCounts = {
  total: number;
  rotated: number;
  alreadyRotated: number;
  undecryptable: number;
  /** KeyUnits cujo keyLast4 não bate com o texto decifrado (intocadas). */
  last4Mismatch: number;
};

export type KeyRotationReport = {
  dryRun: boolean;
  keyUnits: KeyRotationCounts;
  webhookEndpoints: KeyRotationCounts | null;
};

export type KeyRotationOptions = {
  oldMaterial: string;
  newMaterial: string;
  dryRun?: boolean;
  batchSize?: number;
  includeWebhooks?: boolean;
  /** Grava AuditLog 'keys.encryption_rotated' (contagens) ao final. */
  audit?: boolean;
  log?: (message: string) => void;
};

/** Superfície mínima do PrismaClient/PrismaService que usamos. */
export type KeyRotationPrisma = {
  keyUnit: {
    findMany: (args: any) => Promise<any[]>;
    updateMany: (args: any) => Promise<{ count: number }>;
  };
  webhookEndpoint: {
    findMany: (args: any) => Promise<any[]>;
    updateMany: (args: any) => Promise<{ count: number }>;
  };
  auditLog: { create: (args: any) => Promise<unknown> };
  $transaction: <T>(fn: (tx: any) => Promise<T>, options?: any) => Promise<T>;
};

const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 1000;

function emptyCounts(): KeyRotationCounts {
  return { total: 0, rotated: 0, alreadyRotated: 0, undecryptable: 0, last4Mismatch: 0 };
}

type PreparedUpdate = {
  id: string;
  expectedCiphertext: string;
  data: Record<string, string>;
};

/**
 * Varre uma tabela em batches por cursor de id, classificando cada
 * ciphertext e aplicando as atualizações preparadas por batch.
 * `prepare` devolve os campos novos a partir do texto em claro, ou
 * 'last4-mismatch' para contar e não tocar na linha.
 */
async function rotateTable(
  prisma: KeyRotationPrisma,
  table: 'keyUnit' | 'webhookEndpoint',
  ciphertextField: string,
  options: Required<Pick<KeyRotationOptions, 'oldMaterial' | 'newMaterial'>> & {
    dryRun: boolean;
    batchSize: number;
    log: (message: string) => void;
  },
  prepare: (row: any, plaintext: string) => Record<string, string> | 'last4-mismatch',
): Promise<KeyRotationCounts> {
  const counts = emptyCounts();
  let cursor: string | undefined;

  for (;;) {
    const rows: any[] = await prisma[table].findMany({
      orderBy: { id: 'asc' },
      take: options.batchSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, [ciphertextField]: true, ...(table === 'keyUnit' ? { keyLast4: true } : {}) },
    });
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1].id;

    const updates: PreparedUpdate[] = [];
    for (const row of rows) {
      counts.total += 1;
      const ciphertext = String(row[ciphertextField] ?? '');
      if (decryptGameKeyWith(options.newMaterial, ciphertext) !== null) {
        counts.alreadyRotated += 1;
        continue;
      }
      const plaintext = decryptGameKeyWith(options.oldMaterial, ciphertext);
      if (plaintext === null) {
        counts.undecryptable += 1;
        continue;
      }
      const data = prepare(row, plaintext);
      if (data === 'last4-mismatch') {
        counts.last4Mismatch += 1;
        continue;
      }
      updates.push({ id: row.id, expectedCiphertext: ciphertext, data });
    }

    if (updates.length > 0 && !options.dryRun) {
      await prisma.$transaction(
        async (tx: any) => {
          for (const update of updates) {
            const result = await tx[table].updateMany({
              where: { id: update.id, [ciphertextField]: update.expectedCiphertext },
              data: update.data,
            });
            if (result.count !== 1) {
              throw new Error(
                `Rotação abortada no batch: linha ${update.id} de ${table} mudou durante a rotação. Rode de novo para retomar.`,
              );
            }
          }
        },
        { timeout: 60_000 },
      );
    }
    counts.rotated += updates.length;
    options.log(
      `[rotate-keys] ${table}: processadas=${counts.total} ${options.dryRun ? 'rotacionaria' : 'rotacionadas'}=${counts.rotated} ` +
        `ja-na-nova=${counts.alreadyRotated} ilegíveis=${counts.undecryptable} last4-divergente=${counts.last4Mismatch}`,
    );
    if (rows.length < options.batchSize) break;
  }
  return counts;
}

export async function rotateEncryptionKey(
  prisma: KeyRotationPrisma,
  options: KeyRotationOptions,
): Promise<KeyRotationReport> {
  const oldMaterial = String(options.oldMaterial ?? '');
  const newMaterial = String(options.newMaterial ?? '');
  if (!oldMaterial) throw new Error('Material antigo (KEY_ENCRYPTION_KEY_OLD) ausente.');
  if (!newMaterial) throw new Error('Material novo (KEY_ENCRYPTION_KEY) ausente.');
  if (oldMaterial === newMaterial) {
    throw new Error('Material antigo e novo são iguais: nada a rotacionar.');
  }
  const dryRun = options.dryRun === true;
  const batchSize = Math.min(
    MAX_BATCH_SIZE,
    Math.max(1, Math.floor(options.batchSize ?? DEFAULT_BATCH_SIZE) || DEFAULT_BATCH_SIZE),
  );
  const log = options.log ?? (() => undefined);
  const shared = { oldMaterial, newMaterial, dryRun, batchSize, log };

  const keyUnits = await rotateTable(prisma, 'keyUnit', 'keyCiphertext', shared, (row, plaintext) => {
    // keyLast4 é derivado do texto normalizado gravado; divergência
    // indica dado inconsistente — não tocar e deixar para inspeção.
    if (row.keyLast4 && plaintext.slice(-4) !== row.keyLast4) return 'last4-mismatch';
    return {
      keyCiphertext: encryptGameKeyWith(newMaterial, plaintext),
      keyHash: hashGameKeyWith(newMaterial, plaintext),
    };
  });

  const webhookEndpoints =
    options.includeWebhooks === false
      ? null
      : await rotateTable(prisma, 'webhookEndpoint', 'secretCiphertext', shared, (_row, plaintext) => ({
          secretCiphertext: encryptGameKeyWith(newMaterial, plaintext),
        }));

  if (!dryRun && options.audit !== false) {
    await prisma.auditLog.create({
      data: {
        userId: null,
        organizationId: null,
        action: 'keys.encryption_rotated',
        entity: 'KeyUnit',
        entityId: null,
        metadata: { keyUnits, webhookEndpoints },
      },
    });
  }

  return { dryRun, keyUnits, webhookEndpoints };
}
