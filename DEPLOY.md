# TZ Store — Guia de deploy (produção)

O código está pronto para produção. Falta só contratar os recursos abaixo,
preencher as variáveis e subir. Nada aqui exige mudar código.

## 1. O que você precisa contratar/pagar

| Recurso | Para quê | Opções típicas | Variáveis que ele gera |
|---|---|---|---|
| Domínio | loja + api (ex.: `loja.seudominio.com.br`, `api.seudominio.com.br`) | Registro.br, Cloudflare Registrar | `WEB_ORIGIN`, `WEB_PUBLIC_URL`, `NEXT_PUBLIC_API_URL`, `SMTP_FROM` |
| Servidor (VPS) com Docker | rodar web + api + Postgres + Redis via `docker-compose.prod.yml` | Hetzner, DigitalOcean, Contabo, AWS Lightsail | — (acesso SSH) |
| Gateway de pagamento | cobrar Pix/cartão, split produtor/afiliado, webhook | **Pagar.me** (já integrado no código) | `PAGARME_PUBLIC_KEY`, `PAGARME_SECRET_KEY`, `PAGARME_WEBHOOK_SECRET`, `PAGARME_PLATFORM_RECIPIENT_ID` |
| Storage de arquivos | arquivos dos produtos com URL assinada | **Cloudflare R2** (barato, sem taxa de egress) ou AWS S3 | `STORAGE_S3_ENDPOINT`, `STORAGE_S3_BUCKET`, `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY` |
| E-mail transacional (SMTP) | verificação/troca de e-mail, recuperação de senha, produto novo p/ seguidores, venda nova e saque aprovado/pago | Resend, Amazon SES, Brevo, Postmark | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` |
| TLS/HTTPS | certificado dos domínios | Grátis via Caddy ou Certbot/Let's Encrypt no servidor | — |

Banco (Postgres) e Redis já sobem no compose de produção — não precisa
contratar separados para começar. Quando crescer, migre para um Postgres
gerenciado e aponte `DATABASE_URL` (o código não muda).

## 2. Passo a passo

1. **Servidor**: crie a VPS (Ubuntu 24.04, 2 GB+ de RAM), instale Docker e
   o plugin compose.
2. **DNS**: aponte `loja.` e `api.` para o IP do servidor.
3. **Código**: clone o repositório no servidor.
4. **Variáveis**: `cp .env.production.example .env.production` e preencha tudo.
   Gere o segredo JWT com `openssl rand -hex 32` e crie uma senha forte
   para `POSTGRES_PASSWORD`.
5. **Subir**:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
   ```
   Isso sobe Postgres, Redis, roda as migrations e sobe API + Web
   (escutando só em `127.0.0.1:3001` e `127.0.0.1:3000`).
6. **Reverse proxy + TLS** (exemplo com Caddy, que emite HTTPS sozinho):
   ```
   loja.seudominio.com.br {
       reverse_proxy 127.0.0.1:3000
   }
   api.seudominio.com.br {
       reverse_proxy 127.0.0.1:3001
   }
   ```
7. **Gateway**: no painel da Pagar.me, cadastre o webhook para
   `https://api.seudominio.com.br/api/v1/webhooks/pagarme`
   (confirme a rota no controller de webhooks) e copie o segredo para
   `PAGARME_WEBHOOK_SECRET`. Faça uma compra de teste de valor baixo
   antes de abrir para o público.
8. **Storage**: crie o bucket privado no R2/S3, gere as chaves e preencha
   as variáveis `STORAGE_S3_*`. O bucket **não** deve ser público — o
   download é por URL assinada com validade curta.
9. **E-mail**: verifique o domínio no provedor SMTP (SPF/DKIM) e preencha
   `SMTP_*` (e `WEB_PUBLIC_URL` com o domínio da loja, usado nos links
   dos e-mails). Teste cadastro, recuperação de senha, publicação de
   produto com seguidor, uma venda e um saque aprovado/pago — os
   avisos saem pelo mesmo SMTP. Sem SMTP a API de produção nem sobe
   (validação de ambiente); em dev, o e-mail fica na outbox
   (tabela `EmailOutbox`) até um SMTP ser configurado.
10. **Conferência final**:
    - `GET https://api.seudominio.com.br/api/v1/observability/ready` → 200
    - Cadastro → e-mail de verificação chega
    - Produtor publica produto → aparece no marketplace
    - Compra real de teste → acesso liberado na biblioteca
    - Compra pelo link de afiliado → comissão registrada
   - Seguir um produtor e ele publicar produto → notificação e e-mail
     chegam; saque aprovado/pago → e-mail ao dono

## 3. Segurança já embutida no código

- A API **recusa subir** em produção com configuração insegura
  (segredo JWT curto, CORS aberto, cookie inseguro, pagamento mock,
  storage local, SMTP ausente, `ADMIN_2FA_REQUIRED` diferente de
  `true`) — ver `apps/api/src/config/env.validation.ts`.
- **2FA obrigatório para admin** (`ADMIN_2FA_REQUIRED=true`, exigido
  em produção; desligado por padrão em desenvolvimento): conta
  `ADMIN` sem TOTP ativo não obtém sessão plena — no login, ela só
  recebe um token restrito (15 min) para configurar e ativar o
  aplicativo autenticador, e só então entra. Tokens antigos e refresh
  de admin sem 2FA também são recusados. Admin com TOTP segue o
  desafio normal de código; usuários não-admin não são afetados.
- Headers de segurança (helmet + CSP), CORS só para os domínios de
  `WEB_ORIGIN`, rate limit por IP/rota (mais baixo em auth), validação
  estrita de entrada, hashes nunca devolvidos nas respostas.
- Webhook do gateway com verificação de assinatura HMAC e idempotência.
- Logs estruturados em JSON com `requestId`; métricas em
  `/api/v1/observability/metrics`; readiness em `/observability/ready`.

## 4. Operação: comissões, saques e conta

- **Comissão de afiliado**: nasce `PENDING` e vira saldo sacável
  (`AVAILABLE`) após a garantia de `COMMISSION_GUARANTEE_DAYS` dias
  (padrão 7). Um job interno libera vencidas a cada
  `COMMISSION_RELEASE_INTERVAL_MS` (padrão 1h) e a liberação também
  acontece ao consultar saldo/comissões. Reembolso/chargeback cancela
  comissão ainda não paga e ajusta saque aberto.
- **Saque (payout)**: o afiliado solicita em *Afiliado → Pagamentos*
  informando a chave Pix; o admin revisa em *Admin → Saques*, aprova,
  paga manualmente fora da plataforma e só então marca como pago.
  Nada é pago automaticamente. Recusar devolve o saldo ao afiliado.
- **Configurações do admin**: toggles de operação (cadastros, checkout,
  candidaturas de afiliados) ficam em *Admin → Configurações*; o resto
  é ambiente (somente leitura na tela, sem segredos).
- **E-mail (outbox)**: todo e-mail transacional é gravado na tabela
  `EmailOutbox` antes de tentar o SMTP e despachado na hora; se o
  provedor recusar/cair, um worker interno reenvia com backoff
  exponencial (padrão: até 8 tentativas, teto de 1h entre elas —
  variáveis `MAIL_OUTBOX_*`). Eventos repetidos (venda, saque,
  produto novo) têm chave de idempotência e nunca duplicam. Para
  auditar: `SELECT status, count(*) FROM "EmailOutbox" GROUP BY 1;`
  — `FAILED` guarda o último erro em `lastError`.
- **Conta**: troca de e-mail com confirmação no novo endereço, 2FA
  TOTP opcional com códigos de recuperação (defina
  `TOTP_ENCRYPTION_KEY` forte e estável em produção) e exclusão de
  conta com anonimização preservando pedidos.

## 5. Backup (não pule)

Scripts prontos em `scripts/backup-postgres.sh` e
`scripts/restore-postgres.sh` (rode da raiz do repositório). O backup é
um dump em formato custom (`pg_dump -Fc`, já comprimido — sem `gzip`),
com timestamp UTC no nome (`backups/tz-store-AAAAMMDDTHHMMSSZ.dump`),
checksum `.sha256` ao lado, escrita atômica (arquivo temporário + `mv`,
nunca aparece dump pela metade), permissão `600`, lock contra execução
simultânea (`flock`, com fallback `mkdir`) e rotação local. A senha
nunca é impressa nem vai na linha de comando do `pg_dump`/`pg_restore`.

### Fazer backup

Com `pg_dump` instalado no host (cliente do Postgres), via
`DATABASE_URL` ou variáveis `PG*` (`PGHOST`, `PGPORT`, `PGUSER`,
`PGPASSWORD`, `PGDATABASE`):

```bash
DATABASE_URL='postgresql://tz:SENHA@host:5432/tz_store' ./scripts/backup-postgres.sh
```

Sem `pg_dump` no host (caso típico da VPS, onde o Postgres roda no
compose de produção), o dump roda dentro do container — é o caminho
recomendado em produção e não exige instalar nada:

```bash
BACKUP_VIA_DOCKER_COMPOSE=1 ./scripts/backup-postgres.sh
```

Nesse modo ele usa o serviço `postgres` do `docker-compose.prod.yml`
(com `--env-file .env.production` automático se o arquivo existir ao
lado do compose) e `POSTGRES_USER`/`POSTGRES_DB` (padrões `tz` /
`tz_store`, os mesmos do compose).

Variáveis do backup:

| Variável | Padrão | O que faz |
|---|---|---|
| `BACKUP_DIR` | `./backups` | onde gravar (relativo à pasta atual) |
| `BACKUP_PREFIX` | `tz-store` | prefixo do nome do arquivo |
| `BACKUP_KEEP_DAYS` | `14` | apaga backups com mais de N dias (`0` desliga) |
| `BACKUP_KEEP_COUNT` | `14` | mantém só os N mais recentes (`0` desliga) |
| `BACKUP_VIA_DOCKER_COMPOSE` | `0` | `1` = dump dentro do container |
| `DOCKER_COMPOSE_FILE` | `docker-compose.prod.yml` | compose a usar no modo Docker |
| `DOCKER_COMPOSE_ENV_FILE` | `.env.production` ao lado do compose, se existir | `--env-file` do compose |
| `DOCKER_COMPOSE_POSTGRES_SERVICE` | `postgres` | serviço do Postgres no compose |

Rotação: a cada backup novo, um arquivo antigo é apagado (dump +
checksum) quando estoura a idade **ou** a quantidade mantida; o backup
recém-criado nunca é apagado na mesma execução. Com backup diário e os
padrões `14`/`14`, ficam as últimas ~2 semanas.

### Agendar (cron) e guardar fora da máquina

Exemplo de cron diário às 03:15 no servidor (ajuste o caminho):

```cron
15 3 * * * cd /caminho/da/tz-store && mkdir -p backups && BACKUP_VIA_DOCKER_COMPOSE=1 ./scripts/backup-postgres.sh >> backups/backup.log 2>&1
```

Backup só no mesmo servidor **não** protege contra perda/roubo/falha do
servidor. Copie `backups/` para fora da máquina regularmente — por
exemplo `rsync`/`scp` para outra máquina sua, ou um bucket privado
separado no mesmo R2/S3 dos arquivos de produto (prefixo/bucket
próprio, nunca público; o dump contém todos os dados dos clientes).
Confira de vez em quando que a cópia externa está atualizada e que o
checksum confere (`cd backups && sha256sum -c <arquivo>.dump.sha256`).

### Restaurar (testado antes de precisar)

> ⚠️ O restore **sobrescreve o banco alvo**
> (`pg_restore --clean --if-exists --no-owner --no-privileges
> --single-transaction`): objetos existentes são apagados e recriados
> do dump, tudo numa transação (se falhar no meio, volta atrás). Pare a
> API antes de restaurar em produção para ninguém escrever no banco
> durante o processo.

O script exige confirmação explícita (`--yes` ou `RESTORE_CONFIRM=1`),
recusa arquivo inexistente/vazio e valida o `.sha256` ao lado antes de
restaurar (checksum divergente = aborta sem tocar no banco):

```bash
# com pg_restore no host:
DATABASE_URL='postgresql://tz:SENHA@host:5432/tz_store' \
  ./scripts/restore-postgres.sh --yes backups/tz-store-AAAAMMDDTHHMMSSZ.dump

# ou via Docker Compose de produção (dump entra por stdin no container):
RESTORE_VIA_DOCKER_COMPOSE=1 \
  ./scripts/restore-postgres.sh --yes backups/tz-store-AAAAMMDDTHHMMSSZ.dump
```

**Teste a restauração pelo menos uma vez antes de ter cliente
pagante** — e depois periodicamente: restaure num banco descartável
(ex.: um Postgres local/container separado apontando `DATABASE_URL`
para ele, nunca o de produção), suba a API contra ele e confira
`/observability/ready` + login + uma compra de teste. Backup que nunca
foi restaurado é só uma esperança, não um backup.

## 6. Pendências de verificação

- **`pnpm audit` bloqueado neste ambiente** (403 de política no
  endpoint de auditoria do registro npm): dependências **não** foram
  confirmadas livres de vulnerabilidades conhecidas. Antes de ir ao
  ar, rode `pnpm audit` onde o registro responda e corrija o que
  aparecer sem upgrade maior arriscado, fixando versões.
- Suíte validada localmente: 124 testes e2e de API + 43 de componente
  web, lint/typecheck/build verdes.
- Order bump adiado por decisão do dono.

## 7. Decisões que dependem de você (não são código)

- **Publicar no GitHub**: o trabalho local ainda não foi enviado ao
  repositório remoto; publicar é decisão sua.
- **Taxa da plataforma** (decidida em 2026-12-13): Pix 4,9% +
  R$ 1,99 e cartão/boleto 8,9% + R$ 1,99 por venda, descontada do
  produtor e configurável por `PLATFORM_FEE_*` no ambiente (ver
  `.env.production.example`). Comissão do afiliado sobre o líquido
  após a taxa; reembolso reverte a taxa proporcionalmente. Para o
  split no gateway reter a taxa, preencha
  `PAGARME_PLATFORM_RECIPIENT_ID` com o recebedor da plataforma.
  Compra exige CPF/CNPJ válido; saque exige dados de recebimento
  completos do produtor/afiliado.
- **Order bump** (oferta extra no checkout): adiado por decisão sua;
  não está implementado.
- **Gateway**: o código está integrado à Pagar.me; trocar para outro
  gateway é decisão sua e exige integração nova.
- **Prints de divulgação**: gerar imagens da loja para apresentar é
  opcional e fica para quando você pedir.

## 7. Checklist final GO / NO-GO

Auditoria de prontidão executada localmente (instalação limpa a partir
do lockfile, sem `node_modules` prévio):

### ✅ Pronto (provado, sem depender de pagamento nem decisão)

- [x] Instalação limpa `pnpm install --frozen-lockfile` (lockfile
      intacto; versões fixadas, nenhum `latest`)
- [x] Lint, typecheck e build de API e web
- [x] Suíte e2e da API: **92/92** em 21 arquivos (fluxo de compra,
      afiliado/comissão, cupons, reembolso/chargeback, expiração de
      acesso, permissões, rate limit, outbox de e-mail, paginação,
      métricas do admin, alertas internos para admin)
- [x] Testes de componentes da web: **41/41**
- [x] Dashboard admin com métricas reais (`GET /admin/metrics`:
      vendas/receita por dia em America/Sao_Paulo, conversão de
      cliques de afiliado, produtos/usuários novos) e alertas
      internos para admin (saque solicitado, denúncia nova, e-mail
      FAILED na outbox)
- [x] Scripts de backup/restore do Postgres
      (`scripts/backup-postgres.sh` / `scripts/restore-postgres.sh`:
      dump custom com checksum, rotação local e lock; testados com
      stubs — o dump/restore real entra no teste do servidor)
- [x] 16 migrations versionadas, incluindo a outbox de e-mail
      (`20261219090000_email_outbox`)
- [x] E-mail transacional com fila persistida, retry com backoff e
      idempotência — só falta o SMTP contratado para entregar
- [x] Paginação nas listagens (marketplace, painéis, produtores
      seguidos) e interface mobile aditiva (desktop intacto)
- [x] Dockerfiles de produção, `docker-compose.prod.yml` e CI
      (`.github/workflows/ci.yml`: install frozen, migrations, lint,
      typecheck, build, e2e, testes web)
- [x] API recusa subir em produção com configuração insegura
      (seção 3) — GO condicionado às variáveis reais abaixo

### 💳 Depende de pagamento/contratação (você avisa quando for pagar)

- [ ] Domínio + DNS (`WEB_ORIGIN`, `WEB_PUBLIC_URL`, `NEXT_PUBLIC_API_URL`)
- [ ] VPS com Docker (web + api + Postgres + Redis do compose)
- [ ] Conta Pagar.me + chaves + webhook cadastrado + compra de teste
- [ ] Bucket R2/S3 privado + chaves `STORAGE_S3_*`
- [ ] Provedor SMTP + domínio verificado (SPF/DKIM) + `SMTP_*`
- [ ] TLS no reverse proxy (grátis via Caddy/Let's Encrypt, mas
      depende do domínio/VPS acima)
- [ ] Backup diário agendado no servidor + restauração testada

### 🧭 Depende de decisão sua (não é código nem pagamento)

- [ ] Publicar o trabalho local no GitHub (hoje está só local)
- [ ] Taxa da plataforma conferida no ambiente (`PLATFORM_FEE_*`) e `PAGARME_PLATFORM_RECIPIENT_ID` preenchido
- [ ] Order bump no checkout (adiado; não implementado)
- [ ] Manter Pagar.me ou trocar de gateway (troca = integração nova)
- [ ] Prints de divulgação da loja (opcional, quando pedir)

**Veredito: GO para contratar os recursos e subir** — nenhum item de
código bloqueia o deploy. NO-GO apenas para abrir ao público antes
de concluir os itens 💳 e a conferência final do passo 10.
