# TZ Store

Marketplace de produtos digitais para produtores, afiliados e compradores:
produtor publica → marketplace lista → checkout → pagamento → acesso na
biblioteca do comprador, com comissão de afiliado.

## Estado real (dez/2026)

Validado de ponta a ponta em ambiente local, com testes automatizados:

- **Fluxo completo provado**: registro/login, produtor cria e publica
  produto, marketplace com busca/filtro por categoria/ordenação/paginação,
  checkout (Pix mock), confirmação, biblioteca, download do arquivo e
  comissão de afiliado.
- **Webhooks**: refund e chargeback revogam acesso (chargeback abre
  disputa), com idempotência por evento e assinatura HMAC do Pagar.me
  verificada em teste.
- **Acesso com expiração opcional** (`Access.expiresAt`; `null` =
  vitalício): acesso expirado some da biblioteca e o download é negado.
- **Segurança**: JWT com refresh rotativo, papéis (comprador/produtor/
  afiliado/admin), rate limiting, headers, validação estrita e respostas
  sem vazamento de hash de senha/token.
- **Web**: SEO completo (Open Graph, JSON-LD, sitemap dinâmico, robots),
  camada mobile aditiva (desktop intacto), acessibilidade (foco visível,
  skip-link, contraste AA no texto pequeno, reduced-motion) e capas via
  `next/image` quando o produto tem `coverUrl`.
- **Engajamento**: avaliações com resposta do produtor, denúncia e
  moderação, voto "útil" com ordenação, favoritos, vitrine pública do
  produtor, busca de produtores no marketplace e seguir produtor —
  com página **Conta → Produtores que sigo** e aviso (notificação
  interna + e-mail) quando ele publica produto novo.
- **E-mails transacionais** (via SMTP, sem quebrar quando ausente em
  dev): verificação/troca de e-mail, recuperação de senha, produto
  novo para seguidores, venda nova para o produtor e saque
  aprovado/pago. Envio fora da transação e sem duplicar em
  republicação, reconfirmação ou webhook repetido.
- **Erros em pt-BR no front**: toda tela traduz o erro da API
  (401, validação, genéricos) antes de mostrar ao usuário.
- **Pronto para ligar por variável de ambiente**: gateway Pagar.me,
  storage S3/R2 com URL assinada e e-mail transacional via SMTP.
  Em desenvolvimento, pagamento é `mock` e storage é local.

Suíte atual: **124 testes e2e de API + 43 testes de componente web**,
rodando também no CI (`.github/workflows/ci.yml`). Smoke de carga
local em `scripts/load-smoke.mjs` (marketplace, busca, produtores,
quote e criação de pedido).

## Stack

- `apps/web`: Next.js + React + TypeScript
- `apps/api`: NestJS + TypeScript (API REST versionada em `/api/v1`)
- PostgreSQL + Prisma (schema em `apps/api/schema.prisma`, espelhado em
  `prisma/schema.prisma`; migrations em `apps/api/migrations`)
- Redis (rate limiting distribuído; a API sobe sem ele em dev)
- pnpm workspaces, Docker

## Rodar local

Pré-requisitos: Node 22+, pnpm 10.15, Docker (para Postgres/Redis).

```bash
pnpm install --frozen-lockfile
docker compose up -d postgres redis
cp .env.example apps/api/.env   # ajuste DATABASE_URL e JWT_ACCESS_SECRET
pnpm --filter @tz/api prisma:generate
pnpm --filter @tz/api prisma:deploy
pnpm --filter @tz/api db:seed            # vitrine com 6 produtos de dev
pnpm dev                                 # web :3000, api :3001
```

Contas locais do seed (só desenvolvimento):
`produtor@tz.local` / `comprador@tz.local`, senha `senha-dev-123`.

Para limpar dados de teste do banco local e deixar a vitrine apresentável:

```bash
pnpm --filter @tz/api db:seed -- --clean
```

## Testar

```bash
pnpm -r typecheck
pnpm -r build
pnpm --filter @tz/api test:e2e   # precisa do Postgres local de pé
pnpm --filter @tz/web test       # componentes, sem dependência extra
```

## Produção: o que falta pagar/contratar

O código está pronto; falta contratar os recursos, preencher as variáveis
e subir. Passo a passo completo em [`DEPLOY.md`](DEPLOY.md). Resumo:

| Recurso | Variáveis |
|---|---|
| Domínio | `WEB_ORIGIN`, `NEXT_PUBLIC_API_URL`, `SMTP_FROM` |
| Servidor com Docker (web + api + Postgres + Redis no compose) | — |
| Gateway Pagar.me | `PAGARME_PUBLIC_KEY`, `PAGARME_SECRET_KEY`, `PAGARME_WEBHOOK_SECRET`, `PAGARME_PLATFORM_RECIPIENT_ID` |
| Storage R2/S3 | `STORAGE_S3_*` |
| SMTP transacional | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` |
| TLS | grátis (Caddy/Let's Encrypt no servidor) |

Em produção a API **recusa subir** com pagamento mock, sem CORS explícito
ou sem SMTP — é proposital, para não ir ao ar insegura por engano.

## Pendências conhecidas (não são código pronto)

- **`pnpm audit` não executado**: o endpoint de auditoria do registro npm
  responde 403 neste ambiente (política de rede), então **não** há
  confirmação de ausência de vulnerabilidades em dependências. Rodar
  `pnpm audit` num ambiente com acesso ao registro antes de publicar.
- **Order bump**: adiado por decisão do dono; não implementado.
- **Segurança e visitas (2026-12-13)**: revisão de segurança aplicada
  (sessão sem dados de recebimento, rate limit por IP real atrás de
  proxy via `TRUST_PROXY`, upload sem executável/HTML, headers/CSP
  no site) e analytics próprio de visitantes com consentimento
  (banner de cookies; páginas/origem/aparelho/produto/checkout/
  compra agregados no painel admin; sem IP cru, retenção de 180
  dias). Detalhes nas páginas de privacidade e cookies.
- **Taxa da plataforma** (decisão do dono em 2026-12-13): Pix
  4,9% + R$ 1,99 e cartão/boleto 8,9% + R$ 1,99 por venda,
  descontada do produtor (nunca somada ao comprador), configurável
  por `PLATFORM_FEE_*`. Comissão do afiliado incide sobre o líquido
  após a taxa; reembolso/chargeback reverte a taxa proporcionalmente.
  Compra exige CPF/CNPJ válido e valor mínimo de R$ 5,00
  (`MIN_ORDER_TOTAL_CENTS`); saque de produtor/afiliado exige dados
  de recebimento completos (documento, nome/razão social, nascimento
  para PF, endereço e chave Pix).
- **Publicação**: commits locais organizados, aguardando aprovação para
  push ao GitHub.

## Histórico

O projeto evoluiu em versões documentadas nos arquivos `V*_IMPLEMENTATION.md`
e documentos mestres na raiz. A validação completa (instalação limpa,
build, migrations, fluxo produtor → checkout → entrega) foi feita em
dez/2026; correções e melhorias posteriores estão no histórico de commits
quando publicado.
