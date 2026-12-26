#!/usr/bin/env node
/**
 * Rotação de KEY_ENCRYPTION_KEY — re-cifra o estoque de keys
 * (KeyUnit) e os segredos de webhook de saída do material antigo
 * para o novo, recalculando o keyHash. Procedimento completo em
 * KEY_ROTATION.md na raiz do repo. Resumo:
 *
 *   1. Backup do banco.
 *   2. pnpm --filter @tz/api build   (o script usa o dist compilado)
 *   3. Dry-run (não escreve nada):
 *        KEY_ENCRYPTION_KEY_OLD=<atual> KEY_ENCRYPTION_KEY=<nova> \
 *          node apps/api/scripts/rotate-keys.mjs --dry-run
 *   4. Pare a API (ninguém importando/entregando key no meio), rode
 *      sem --dry-run, confira as contagens (ilegíveis deve ser 0).
 *   5. Troque KEY_ENCRYPTION_KEY da API para a nova, suba de novo e
 *      teste um reveal. Só então apague a antiga do ambiente.
 *
 * Idempotente/resumível: interrompeu no meio, rode de novo com os
 * mesmos materiais. Logs só com contagens — valor de key nunca é
 * impresso. A nova chave precisa ter 32+ caracteres (mesma regra
 * de produção em env.validation).
 *
 * Flags: --dry-run | --batch-size=N (1..1000, padrão 100) |
 *        --keys-only (não rotaciona segredos de webhook — as
 *        entregas quebram quando a env trocar; evite)
 */
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// O Prisma Client não carrega .env sozinho fora do Nest (mesmo
// padrão do seed.js). Variáveis já exportadas no shell vencem:
// loadEnvFile não sobrescreve o que já existe em process.env.
for (const candidate of [join(here, '..', '.env'), join(here, '..', '..', '..', '.env')]) {
  try {
    process.loadEnvFile(candidate);
    break;
  } catch {}
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const keysOnly = args.includes('--keys-only');
const batchArg = args.find((a) => a.startsWith('--batch-size='));
const batchSize = batchArg ? Number(batchArg.split('=')[1]) : undefined;
const unknown = args.filter(
  (a) => a !== '--dry-run' && a !== '--keys-only' && !a.startsWith('--batch-size='),
);
if (unknown.length > 0 || (batchArg && (!Number.isInteger(batchSize) || batchSize < 1))) {
  console.error(`Uso: node apps/api/scripts/rotate-keys.mjs [--dry-run] [--batch-size=N] [--keys-only]`);
  process.exit(2);
}

const oldMaterial = process.env.KEY_ENCRYPTION_KEY_OLD ?? '';
const newMaterial = process.env.KEY_ENCRYPTION_KEY ?? '';
if (!oldMaterial || !newMaterial) {
  console.error(
    'Defina KEY_ENCRYPTION_KEY_OLD (material atual) e KEY_ENCRYPTION_KEY (material novo). Veja KEY_ROTATION.md.',
  );
  process.exit(2);
}
if (oldMaterial === newMaterial) {
  console.error('KEY_ENCRYPTION_KEY_OLD e KEY_ENCRYPTION_KEY são iguais: nada a rotacionar.');
  process.exit(2);
}
if (newMaterial.length < 32) {
  console.error('A nova KEY_ENCRYPTION_KEY precisa ter pelo menos 32 caracteres.');
  process.exit(2);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL ausente (exporte ou deixe no .env).');
  process.exit(2);
}

const corePath = join(here, '..', 'dist', 'common', 'key-rotation.js');
if (!existsSync(corePath)) {
  console.error('Build da API não encontrado. Rode antes: pnpm --filter @tz/api build');
  process.exit(2);
}

const { rotateEncryptionKey } = await import(corePath);
const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();

try {
  console.log(
    `[rotate-keys] ${dryRun ? 'DRY-RUN (nada será escrito)' : 'rotação real'}${keysOnly ? ' — somente KeyUnit (--keys-only)' : ' — KeyUnit + segredos de webhook'}`,
  );
  const report = await rotateEncryptionKey(prisma, {
    oldMaterial,
    newMaterial,
    dryRun,
    batchSize,
    includeWebhooks: !keysOnly,
    log: (message) => console.log(message),
  });
  console.log('[rotate-keys] relatório final (contagens):');
  console.log(JSON.stringify(report, null, 2));
  const failed =
    report.keyUnits.undecryptable +
    report.keyUnits.last4Mismatch +
    (report.webhookEndpoints?.undecryptable ?? 0);
  if (failed > 0) {
    console.error(
      `[rotate-keys] ATENÇÃO: ${failed} linha(s) não rotacionada(s) (ilegíveis/divergentes). ` +
        'Não troque a KEY_ENCRYPTION_KEY da API antes de investigar — ver KEY_ROTATION.md.',
    );
    process.exitCode = 1;
  } else if (!dryRun) {
    console.log(
      '[rotate-keys] OK. Agora troque KEY_ENCRYPTION_KEY da API para o material novo, suba e teste um reveal.',
    );
  }
} finally {
  await prisma.$disconnect();
}
