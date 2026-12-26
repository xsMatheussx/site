# Rotação de `KEY_ENCRYPTION_KEY`

`KEY_ENCRYPTION_KEY` cifra em repouso (AES-256-GCM, chave derivada via
`sha256("tz-game-key:" + material)` — `apps/api/src/common/game-key-crypto.ts`):

- `KeyUnit.keyCiphertext` — estoque de keys de jogos;
- `KeyUnit.keyHash` — **também depende da chave** (HMAC-SHA256 com a chave
  derivada), então a rotação recalcula o hash junto com o ciphertext;
- `WebhookEndpoint.secretCiphertext` — segredos de webhook de saída usam a
  mesma derivação e são rotacionados junto (o `secretHash` é SHA-256 puro,
  não depende da chave e não muda).

Trocar a env sem rotacionar torna estoque e segredos ilegíveis. A rotação é
assistida pelo script `apps/api/scripts/rotate-keys.mjs` (núcleo testável em
`apps/api/src/common/key-rotation.ts`): batches transacionais, idempotente e
resumível (cada linha é classificada decifrando com a chave nova/antiga;
rodar de novo continua de onde parou), logs só com contagens — valor de key
nunca é impresso nem gravado em auditoria.

## Procedimento

1. **Backup do banco** e guarde a chave atual e a nova em local seguro
   (nova com 32+ caracteres, mesma regra de produção).
2. **Build da API** (o script usa o `dist` compilado):
   `pnpm --filter @tz/api build` (sem pnpm no PATH:
   `cd apps/api && ./node_modules/.bin/nest build`)
3. **Dry-run** — não escreve nada, só conta o que seria rotacionado:
   ```sh
   KEY_ENCRYPTION_KEY_OLD='<material atual>' \
   KEY_ENCRYPTION_KEY='<material novo>' \
   node apps/api/scripts/rotate-keys.mjs --dry-run
   ```
   Confira: `undecryptable` e `last4Mismatch` devem ser **0**. Se não forem,
   pare e investigue (chave antiga errada ou dado inconsistente) — essas
   linhas ficam intocadas e quebrariam com a troca.
4. **Pare a API** (ninguém importando/entregando key nem disparando webhook
   no meio) e rode a rotação real, sem `--dry-run`. Opções:
   `--batch-size=N` (padrão 100) e `--keys-only` (pula segredos de webhook —
   evite: as entregas quebram quando a env trocar).
   Interrompeu no meio? Rode de novo com os mesmos materiais: linhas já na
   chave nova são puladas.
5. **Troque a env da API**: `KEY_ENCRYPTION_KEY` = material novo, suba a API
   e teste (reveal de uma key entregue, importação de uma key nova, entrega
   de webhook de teste). A rotação real grava `AuditLog`
   `keys.encryption_rotated` com as contagens.
6. Só depois de validar, **apague a chave antiga** do ambiente/segredos.

## Se algo der errado

- Antes do passo 5, a API continua com a chave antiga: linhas já
  rotacionadas ficam ilegíveis para ela. Por isso a janela é com a API
  parada — ou conclua a rotação e troque a env, ou restaure o backup.
- Exit code ≠ 0 com linhas ilegíveis/divergentes: não troque a env; o
  relatório final traz as contagens por tabela.
