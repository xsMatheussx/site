# TZ Store — Runbook de deploy e operação (produção)

Estado atual: **nada contratado, nada ativado, nenhum custo assumido.**
Este documento é o passo a passo para quando o Matheus disser que é hora
de pagar/subir. Até lá, ele serve para deixar tudo pronto e revisado.
Nenhum segredo real vai neste arquivo, no Git ou no chat: credenciais
entram só no `.env.production` do servidor (permissão `600`) ou pelo
fluxo seguro de captura, nunca coladas em conversa.

---

## ⚠️ AVISO CRÍTICO — `KEY_ENCRYPTION_KEY` (leia antes de importar qualquer key)

As keys de jogos em estoque são gravadas **criptografadas** (AES-256-GCM)
com a chave derivada de `KEY_ENCRYPTION_KEY` (mínimo 32 caracteres,
obrigatória em produção — a API recusa subir sem ela).

- **Perder essa chave = perder o estoque inteiro.** O backup do banco
  restaura os dados, mas sem a chave original as keys voltam ilegíveis
  e nenhum comprador consegue revelar o que comprou. Não existe
  recuperação: nem suporte, nem banco, nem fornecedor desfazem isso
  (o fornecedor só vende keys novas).
- **Trocar a chave depois de importar keys tem o mesmo efeito** que
  perdê-la, a menos que exista um procedimento de re-criptografia
  executado com as duas chaves presentes (ver abaixo).
- Guarde uma cópia da chave **fora do servidor** (gerenciador de senhas
  do Matheus), separada do backup do banco. Backup do banco + chave no
  mesmo lugar roubado = estoque vazado; chave só no servidor perdido =
  estoque morto.
- Gere uma vez, antes da primeira importação: `openssl rand -hex 32`.
  Nunca reuse o `JWT_ACCESS_SECRET` nem qualquer outro segredo nela.
- O mesmo cuidado, em menor escala, vale para `TOTP_ENCRYPTION_KEY`
  (trocar invalida o 2FA ativo de todo mundo) e `JWT_ACCESS_SECRET`
  (trocar derruba todas as sessões — chato, mas recuperável).

**Rotação de `KEY_ENCRYPTION_KEY`:** existe script testado —
`apps/api/scripts/rotate-keys.mjs`, procedimento completo em
`KEY_ROTATION.md` na raiz. Nunca troque só a env: o hash de dedupe
depende da chave e os segredos de webhook usam a mesma derivação, então
a rotação recalcula hash + ciphertext das keys e dos webhooks juntos.
Resumo da ordem segura:

1. Janela de manutenção + backup completo do banco (seção 9) e cópia
   guardada da chave antiga.
2. `KEY_ENCRYPTION_KEY_OLD` (antiga) e `KEY_ENCRYPTION_KEY` (nova) no
   ambiente, rodar o script com `--dry-run` e conferir as contagens.
3. Parar a API, rodar a rotação de verdade (idempotente/resumível, sem
   imprimir key nenhuma em log).
4. Trocar a env, reiniciar a API e conferir reveal + estoque. A chave
   antiga só é descartada depois dessa
   conferência — e mesmo assim, guarde-a até o próximo backup testado.

---

## 1. O que o Matheus precisa fornecer/pagar depois (nada ativado)

| # | Item | Para quê | O que ele gera / decisão |
|---|---|---|---|
| 1 | **Formalização (CNPJ)** | Gateway, emissão e conta PJ exigem empresa; hoje não há CNPJ | Decisão MEI vs ME + CNAE compatível com marketplace/venda de keys; razão social, endereço e foro para os textos legais |
| 2 | **Gateway Pagar.me** (já integrado) | Pix/cartão/boleto, split produtor/afiliado, cobrança recorrente de planos | Conta + KYC da empresa, recebedor da plataforma (`PAGARME_PLATFORM_RECIPIENT_ID`), chaves sandbox e produção entregues pelo fluxo seguro — nunca no chat |
| 3 | **Domínio** | `loja.` + `api.` (+ `www` opcional) | `WEB_ORIGIN`, `WEB_PUBLIC_URL`, `NEXT_PUBLIC_API_URL`, `COOKIE_DOMAIN`, `SMTP_FROM` |
| 4 | **VPS com Docker** | web + api + Postgres + Redis do `docker-compose.prod.yml` | Acesso SSH por chave; recomendação abaixo |
| 5 | **SMTP transacional** | Verificação, recuperação de senha, avisos de venda/saque | Provedor (Resend/SES/Brevo/Postmark) + domínio verificado SPF/DKIM/DMARC; `SMTP_*` |
| 6 | **Storage R2/S3** | Arquivos de produto com URL assinada (bucket privado) | Bucket + token/chaves escopadas; `STORAGE_S3_*` |
| 7 | **Estoque de keys do fornecedor** | Vender jogo exige key comprada de fornecedor legítimo | Contrato/compra das keys, região/plataforma conferidas; importação pela seção 8 |
| 8 | **Preços reais dos planos** | Os valores atuais são placeholders (seção 7) | Preço mensal/anual, limites e taxas de cada plano validados por ele |
| 9 | **Textos legais finais** | Termos, privacidade, cookies, reembolso com dados reais | Razão social/CNPJ, foro, e-mail de suporte, encarregado/DPO |

TLS é grátis (Caddy + Let's Encrypt) e Postgres/Redis sobem no compose
— não precisam ser contratados separados para começar. Quando crescer,
Postgres gerenciado entra só trocando a `DATABASE_URL`.

**VPS sugerida:** Ubuntu 24.04, 2 vCPU, **4 GB de RAM** (2 GB roda, mas
build da imagem + Postgres + Next apertam; com 2 GB, builde as imagens
fora e só puxe no servidor), 40 GB+ de disco SSD. Os limites de
CPU/memória do compose são tetos de proteção, não reserva — ajuste
conforme o tamanho contratado.

## 2. Topologia

```
internet ──HTTPS──> Caddy (deploy/Caddyfile.example, TLS automático)
                      ├─ loja.dominio ──> 127.0.0.1:3000  web (Next standalone)
                      └─ api.dominio  ──> 127.0.0.1:3001  api (NestJS)
                                                              ├─ postgres:5432 (rede backend, sem porta pública)
                                                              └─ redis:6379    (rede backend, sem porta pública)
api ──saída──> Pagar.me / SMTP / R2-S3
```

- `docker-compose.prod.yml`: `postgres`, `redis`, `api`, `web` +
  `migrate` sob profile (passo explícito, seção 5). Healthchecks em
  todos; `web` só sobe com a API saudável; logs com rotação
  (10 MB × 3); limites de CPU/memória; `api`/`web` como usuário `node`,
  filesystem somente-leitura (tmpfs em `/tmp`), `cap_drop: ALL`,
  `no-new-privileges`, `init` repassando SIGTERM (a API drena via
  `enableShutdownHooks`; `stop_grace_period` de 30 s).
- Postgres e Redis **não publicam porta** e ficam numa rede
  `internal: true`. Quem fala com a internet é só o Caddy (80/443).
- Imagens nomeadas `tz-store-api:${IMAGE_TAG}` / `tz-store-web:${IMAGE_TAG}`
  para rollback por tag (seção 11). Use a tag = commit curto do deploy.

## 3. Preparar o servidor (uma vez)

1. Criar a VPS, apontar DNS `loja.` e `api.` (A/AAAA) para ela.
2. SSH só por chave; usuário de deploy sem login de root; firewall
   liberando **22, 80, 443** e nada mais (UFW ou painel do provedor).
3. Instalar Docker + plugin compose e o Caddy; manter o sistema
   atualizado (`unattended-upgrades` ou rotina manual).
4. Clonar o repositório no servidor (quando o Matheus autorizar o
   GitHub como fonte do deploy; até lá, o código local é a referência).
5. `cp deploy/Caddyfile.example /etc/caddy/Caddyfile`, trocar o domínio,
   `caddy validate --config /etc/caddy/Caddyfile`, recarregar o Caddy.
   O certificado só emite com DNS propagado e porta 80 aberta.

## 4. Variáveis de ambiente (`.env.production`)

Base: `.env.production.example`. Regras que não podem quebrar:

- `chmod 600 .env.production`; arquivo fora do Git (`.gitignore` já cobre).
- Cada segredo gerado separado com `openssl rand -hex 32`:
  `JWT_ACCESS_SECRET`, `KEY_ENCRYPTION_KEY` (aviso no topo!),
  `TOTP_ENCRYPTION_KEY`, `AFFILIATE_CLICK_HASH_SECRET`.
  `POSTGRES_PASSWORD` com `openssl rand -hex 24` (URL-safe, sem
  `@ : / ? # %`, porque entra na `DATABASE_URL` montada pelo compose).
- Domínios coerentes entre si:
  `WEB_ORIGIN=https://loja.seudominio.com.br`,
  `WEB_PUBLIC_URL` igual, `NEXT_PUBLIC_API_URL=https://api.seudominio.com.br/api/v1`,
  **`COOKIE_DOMAIN=.seudominio.com.br`** (web e API em subdomínios do
  mesmo pai; sem isso o JS da loja não lê o cookie CSRF da API e
  mutações por cookie falham), `COOKIE_SECURE=true`, `TRUST_PROXY=1`
  (só atrás do Caddy).
- `NEXT_PUBLIC_API_URL` é embutida no build da web: mudou o domínio da
  API, rebuild da imagem web é obrigatório.
- A API **recusa subir** em produção com configuração insegura (JWT
  curto, CORS aberto, cookie inseguro, `PAYMENT_PROVIDER=mock`, storage
  local, SMTP ausente, `KEY_ENCRYPTION_KEY` curta/ausente,
  `ADMIN_2FA_REQUIRED` ≠ `true`) — ver `apps/api/src/config/env.validation.ts`.
  Se ela não sobe, leia o erro: ele lista exatamente o que falta.
- Taxas da plataforma (`PLATFORM_FEE_*`): padrão decidido Pix 4,9% +
  R$ 1,99 e cartão/boleto 8,9% + R$ 1,99, descontadas do produtor.
  Confira antes de abrir; mudar depois afeta vendas novas, não as feitas.

## 5. Deploy (primeira vez e atualizações)

```bash
cd /caminho/da/tz-store
export IMAGE_TAG=$(git rev-parse --short HEAD)   # tag p/ rollback
DC="docker compose -f docker-compose.prod.yml --env-file .env.production"

$DC build                                        # builda api + web
$DC up -d postgres redis                         # banco e fila primeiro
# (em atualização com banco existente: backup ANTES da migration — seção 9)
$DC --profile migrate run --rm migrate           # migrations: passo EXPLÍCITO
$DC up -d api web                                # sobe a aplicação
$DC ps                                           # todos healthy?
WEB_URL=https://loja.seudominio.com.br API_URL=https://api.seudominio.com.br \
  ./scripts/smoke-test.sh                        # smoke pós-deploy
```

- **Migration é passo explícito, sempre.** `prisma migrate deploy` só
  aplica migrations versionadas; nada gera migration em produção e
  **seed nunca roda em produção** (é de desenvolvimento, recusa
  `NODE_ENV=production` e nem entra na imagem).
- Migration que apaga/renomeia coluna é mudança destrutiva: backup antes,
  janela combinada, e preferência por expand/contract (adiciona → migra
  dado → remove numa release seguinte), porque rollback de imagem não
  desfaz migration (seção 11).
- Antes do proxy/DNS, o smoke roda direto nos containers:
  `WEB_URL=http://127.0.0.1:3000 API_URL=http://127.0.0.1:3001 ./scripts/smoke-test.sh`.

## 6. Primeiro admin

Não existe CLI de criação de admin — o caminho é cadastro normal +
promoção no banco, uma única vez:

1. Cadastrar a conta do Matheus pela loja (e-mail real) e confirmar o
   e-mail pelo link recebido (SMTP precisa estar funcionando).
2. Promover no Postgres do compose (troque o e-mail; confira o retorno):

   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production \
     exec postgres psql -U tz -d tz_store -c \
     "UPDATE \"User\" SET roles = ARRAY(SELECT DISTINCT unnest(roles || ARRAY['ADMIN']::\"UserRole\"[])) WHERE email = 'email-do-matheus@exemplo.com' AND \"emailVerifiedAt\" IS NOT NULL RETURNING email, roles;"
   ```

   Retorno vazio = e-mail não cadastrado ou não verificado; não force.
3. Entrar na loja: com `ADMIN_2FA_REQUIRED=true`, admin sem TOTP só
   recebe o fluxo restrito de configurar o autenticador. Ativar o 2FA
   e guardar os códigos de recuperação fora do servidor.
4. Conferir acesso ao painel admin e **não** criar outras contas admin
   sem necessidade. Promoção é operação manual auditável: anote data e
   quem fez.

## 7. Planos: preços atuais são PLACEHOLDERS — validar antes de vender

A migration de planos (e o seed de dev) cria Gratuito / Básico
(R$ 29,90/mês) / Profissional (R$ 79,90/mês) / Premium (R$ 199,90/mês),
com limites, taxas por plano e trial de 14 dias. **Esses valores são
ponto de partida de desenvolvimento, não preço validado.** Antes de
abrir assinatura para qualquer cliente:

- Matheus valida preço mensal/anual, limites (produtos, afiliados,
  vendas/mês), taxa por plano e trial de cada plano — ou manda
  desativar os planos pagos (`active`/`isPublic`) até decidir.
- Ajuste pelo CRUD de admin (`GET/POST/PATCH/DELETE /api/v1/admin/billing/plans`),
  nunca editando migration já aplicada.
- Se usar `PAGARME_PLAN_MAP`, os planos no gateway precisam ter os
  mesmos valores; divergência cobra errado no cartão do cliente.

## 8. Gateway, storage, SMTP e estoque de keys

### Gateway Pagar.me — sandbox antes de produção, sempre

1. **Sandbox primeiro:** conta de teste, `PAYMENT_PROVIDER=pagarme`,
   chaves `sk_test_`/`pk_test_`, webhooks cadastrados apontando para
   `https://api.seudominio.com.br/api/v1/webhooks/pagarme` (pagamentos)
   e `https://api.seudominio.com.br/api/v1/billing/webhook/pagarme`
   (assinaturas de plano), segredo em `PAGARME_WEBHOOK_SECRET`.
2. Homologar em sandbox o que `BILLING_GATEWAY.md` lista como
   TODO-verificar (corpo de `POST /subscriptions`, troca/cancelamento
   de plano, boleto recorrente, assinatura do webhook de assinaturas,
   trial local vs gateway). **Cobrança recorrente não está homologada**
   até isso passar com credenciais reais de sandbox.
3. Compra sandbox completa: Pix, cartão e boleto; webhook confirma,
   acesso/key libera, comissão de afiliado registra, reembolso reverte.
   Pagamento **nunca** confirma pelo frontend — só webhook assinado
   (HMAC) ou confirmação manual do admin.
4. **Produção:** KYC aprovado, chaves de produção pelo fluxo seguro,
   `PAGARME_PLATFORM_RECIPIENT_ID` do recebedor da plataforma (é ele que
   retém a taxa no split), webhooks recadastrados no ambiente de
   produção, compra real de valor baixo e reembolso dela antes de abrir.
   Dinheiro de venda **não** cai direto na conta pessoal: passa pelo
   gateway rastreável por pedido, com repasse posterior.

### Storage R2/S3

Bucket **privado** (download só por URL assinada de validade curta),
token/chave escopados só nesse bucket, `STORAGE_PROVIDER=r2` (ou `s3`),
endpoint/região/bucket em `STORAGE_S3_*`. Testar upload de arquivo de
produto e download pela biblioteca antes de abrir. Bucket público =
produto de graça para quem achar a URL.

### SMTP

Domínio verificado no provedor (SPF + DKIM + DMARC publicados no DNS),
`SMTP_FROM` no domínio da loja, `WEB_PUBLIC_URL` correta (links dos
e-mails). Sem SMTP a API de produção nem sobe. Todo e-mail passa pela
outbox (`EmailOutbox`) com retry/backoff e idempotência; auditar com
`SELECT status, count(*) FROM "EmailOutbox" GROUP BY 1;` — `FAILED`
guarda o último erro em `lastError`.

### Estoque de keys do fornecedor

1. Só key de fornecedor legítimo, com plataforma (Steam/Microsoft PC) e
   região de ativação conferidas contra o anúncio do produto. Key de
   região errada vendida como global é reembolso + reputação.
2. Produto criado e revisado (capa = jogo anunciado, preço, plataforma).
3. Importar em lote pequeno primeiro:
   `POST /api/v1/products/:productId/keys/import` (produtor dono ou
   admin) com `keys` (uma por linha), `batchRef` e `supplierRef`
   preenchidos para rastrear o lote. Dedupe é por hash: key repetida
   não entra duas vezes. **Nunca** colar keys em chat, log, planilha
   compartilhada ou commit.
4. Conferir estoque (`GET /api/v1/products/:productId/keys/stock`),
   fazer uma compra de teste com key própria do lote, revelar na
   biblioteca e ativar de verdade uma vez. Só então importar o lote
   inteiro.
5. Lembrete do topo deste arquivo: o estoque inteiro depende da
   `KEY_ENCRYPTION_KEY` guardada fora do servidor.

## 9. Backup e restore (não pule)

Scripts em `scripts/backup-postgres.sh` e `scripts/restore-postgres.sh`:
dump custom (`pg_dump -Fc`), timestamp UTC, checksum `.sha256`,
escrita atômica, permissão `600`, lock contra execução simultânea,
rotação local (`BACKUP_KEEP_DAYS`/`BACKUP_KEEP_COUNT`, padrão 14/14) e
conferência de legibilidade (`pg_restore --list`) antes de publicar.

```bash
# Na VPS (Postgres no compose — caminho recomendado, nada p/ instalar):
BACKUP_VIA_DOCKER_COMPOSE=1 ./scripts/backup-postgres.sh

# Ou com pg_dump no host:
DATABASE_URL='postgresql://tz:SENHA@host:5432/tz_store' ./scripts/backup-postgres.sh
```

Cron diário sugerido (ajuste o caminho):

```cron
15 3 * * * cd /caminho/da/tz-store && mkdir -p backups && BACKUP_VIA_DOCKER_COMPOSE=1 ./scripts/backup-postgres.sh >> backups/backup.log 2>&1
```

- **Backup só no mesmo servidor não é backup.** Copiar `backups/` para
  fora da máquina (outra máquina sua ou bucket privado separado, nunca
  público — o dump tem todos os dados dos clientes) e conferir o
  checksum da cópia externa de tempos em tempos.
- O backup **não** inclui: `.env.production` (guarde os segredos no
  gerenciador de senhas — em especial a `KEY_ENCRYPTION_KEY`, sem a
  qual o estoque restaurado é ilegível), arquivos do R2/S3 (versionamento
  do bucket é decisão à parte) e o Redis (nota abaixo).

### Restore

> ⚠️ Restore **sobrescreve o banco alvo** (`--clean --if-exists
> --single-transaction`): se falhar no meio, a transação volta atrás,
> mas o que ele apaga/recria é o banco inteiro. Pare a API antes
> (`$DC stop api web`) para ninguém escrever durante o processo.

O script valida o `.sha256` e a legibilidade do dump antes de tocar no
banco e exige confirmação explícita (`--yes`, `RESTORE_CONFIRM=1` ou
digitar `RESTAURAR` no terminal):

```bash
RESTORE_VIA_DOCKER_COMPOSE=1 ./scripts/restore-postgres.sh --yes backups/tz-store-AAAAMMDDTHHMMSSZ.dump
$DC up -d api web && ./scripts/smoke-test.sh
```

**Teste de restauração:** antes do primeiro cliente pagante e depois
periodicamente, restaurar num banco descartável (nunca o de produção),
subir a API contra ele e conferir ready + login + reveal de key de
teste. Backup que nunca foi restaurado é esperança, não backup.

### Redis: persistência e o que se perde sem ele

Redis roda com AOF (`appendfsync everysec`) em volume próprio: restart
do container/servidor perde no máximo ~1 s de fila. Ele **não** entra
no backup do Postgres. Se o volume do Redis for perdido: fila de jobs
pendentes e contadores de rate-limit/dedupe somem e são recriados;
e-mail transacional **não** se perde (outbox fica no Postgres) e dado
de negócio nenhum mora só no Redis. Ou seja: Redis é reconstruível,
Postgres é a fonte da verdade — por isso o backup sério é o do Postgres.

## 10. Smoke tests e conferência de abertura

Automático (só leitura): `./scripts/smoke-test.sh` (seção 5).
Manual, antes de divulgar a loja:

- [ ] Cadastro → e-mail de verificação chega → login por cookie funciona
      (valida `COOKIE_DOMAIN`/CSRF entre `loja.` e `api.`)
- [ ] Recuperação de senha de ponta a ponta
- [ ] Admin com 2FA ativo entra; admin sem 2FA não ganha sessão plena
- [ ] Produto publicado aparece na loja com capa/preço certos
- [ ] Compra sandbox Pix e cartão → webhook → key liberada e revelada
- [ ] Compra por link de afiliado → comissão registrada
- [ ] Reembolso sandbox → acesso revogado, comissão/taxa revertidas
- [ ] Assinatura de plano sandbox (se for abrir planos) → fatura paga
      só via webhook; cancelamento e falha de pagamento (dunning)
- [ ] Upload/download de arquivo via storage assinado
- [ ] Backup feito + restore testado em banco descartável
- [ ] Preços dos planos validados (seção 7) e textos legais com dados reais
- [ ] `pnpm audit` rodado onde o registro responda (neste ambiente o
      endpoint de auditoria já respondeu 403; dependências não foram
      confirmadas livres de vulnerabilidade conhecida)

## 11. Rollback

(`$DC` abaixo é o mesmo atalho da seção 5:
`docker compose -f docker-compose.prod.yml --env-file .env.production`.)

- **Só código (sem migration destrutiva):** voltar a tag anterior e subir:
  `IMAGE_TAG=<tag-anterior> $DC up -d api web` + smoke. Por isso cada
  deploy usa `IMAGE_TAG` = commit e as imagens antigas não são apagadas
  na hora (`docker image prune` só depois de dias estáveis).
- **Com migration:** não existe migration de descida. Se a migration é
  compatível com o código antigo (expand/contract), rollback de imagem
  basta. Se não é, o caminho é restaurar o backup pré-deploy (seção 9)
  com a imagem antiga — aceitando perder o que foi escrito depois do
  backup. É por isso que backup antes de migration é obrigatório e
  migration destrutiva pede janela.
- **Configuração:** `.env.production` anterior guardado (sem segredo em
  Git) permite voltar env + reiniciar. Trocar `NEXT_PUBLIC_API_URL`
  exige rebuild da web mesmo no rollback.

## 12. Incidentes (básico)

1. **Confirmar o sintoma:** `./scripts/smoke-test.sh`, `$DC ps`,
   `$DC logs --tail=200 api web postgres redis`, disco (`df -h`) e
   memória. Ready em 503 = banco inacessível; health `degraded` com
   redis `down` = fila/rate-limit degradados, loja no ar.
2. **Loja fora do ar:** Caddy de pé? (`systemctl status caddy`,
   certificado vencido não deveria acontecer — renovação é automática;
   se falhou, DNS/porta 80). Containers `healthy`? Reiniciar só o
   serviço doente (`$DC restart api`), não a stack inteira no escuro.
3. **Disco cheio:** logs já rotacionam; suspeitos são `backups/` sem
   rotação externa, imagens Docker antigas e volume do Postgres.
   Nunca apagar volume (`docker volume rm`) para "liberar espaço".
4. **Gateway/webhook parado:** vendas pagas sem liberação = olhar
   webhooks recebidos no admin e no painel Pagar.me, conferir
   `PAGARME_WEBHOOK_SECRET` e se a rota responde; reconciliação manual
   pelo admin existe para o caso pontual. Não liberar acesso "na mão"
   sem registrar o motivo.
5. **E-mail parado:** `EmailOutbox` com `FAILED` crescente = SMTP/
   provedor; corrigir credencial/DNS e deixar o worker reenviar
   (backoff até 8 tentativas). Não reenviar em massa sem entender a causa.
6. **Suspeita de vazamento de segredo:** rotacionar o segredo afetado
   (JWT derruba sessões; senha do Postgres exige `ALTER USER` + env;
   chaves do gateway/storage/SMTP no provedor) e revisar logs de acesso
   do Caddy/API. `KEY_ENCRYPTION_KEY` é o caso especial do topo deste
   arquivo: **não** trocar sem o procedimento de re-criptografia.
7. **Banco corrompido/perdido:** parar API/web, restaurar o backup mais
   recente íntegro (checksum confere), smoke, comunicar o período de
   dados perdido com honestidade. Preservar logs e o dump ruim para
   investigação — não sobrescrever evidência no desespero.
8. Em qualquer incidente com cliente afetado: avisar nos canais da loja
   o que aconteceu, o que já voltou e o que falta — sem prometer prazo
   que não controla.

## 13. Operação contínua

- **Comissões:** nascem `PENDING`, viram sacáveis após
  `COMMISSION_GUARANTEE_DAYS` (padrão 7); job interno libera vencidas.
  Reembolso/chargeback cancela comissão não paga e ajusta saque aberto.
- **Saques:** solicitação do afiliado/produtor → admin revisa, paga
  manualmente fora da plataforma e só então marca como pago. Nada é
  pago automaticamente.
- **Atualizações:** sistema operacional e imagens base (`node:22-alpine`,
  `postgres:17-alpine`, `redis:8-alpine`) com rebuild + smoke em janela
  calma; major de Postgres exige plano de upgrade do volume, não só
  trocar a tag.
- **Monitoramento mínimo:** cron de backup com log conferido, alerta de
  disco, e uma checagem externa simples de `https://api.../observability/ready`
  (qualquer uptime checker) quando a loja estiver no ar.
- Checklist resumido de abertura: `PRODUCAO_CHECKLIST.md`.
