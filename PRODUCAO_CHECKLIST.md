# TZ Store — Checklist de produção (GO / NO-GO)

Resumo executável do `DEPLOY.md`. Nada aqui está contratado/ativado:
item marcado é o que já existe no código/repositório; o resto depende
do Matheus autorizar gasto ou decisão. **NO-GO para abrir ao público
enquanto qualquer item 💳/🧭 estiver aberto.**

## ✅ Pronto no código (sem depender de pagamento)

- [x] Dockerfiles api/web (não-root, healthcheck, SIGTERM drenado) e
      `docker-compose.prod.yml` (postgres/redis internos sem porta
      pública, healthchecks, limites, logs rotacionados, migration como
      passo explícito via profile `migrate`, seed fora da imagem)
- [x] Exemplo de reverse proxy HTTPS com headers de segurança
      (`deploy/Caddyfile.example`) + orientação de `COOKIE_DOMAIN`
- [x] API recusa subir em produção com config insegura (JWT, CORS,
      cookie, gateway mock, storage local, SMTP, `KEY_ENCRYPTION_KEY`,
      `ADMIN_2FA_REQUIRED`) — `apps/api/src/config/env.validation.ts`
- [x] Backup/restore Postgres com checksum sha256, rotação, lock,
      confirmação explícita e conferência de legibilidade
      (`scripts/backup-postgres.sh`, `scripts/restore-postgres.sh`)
- [x] Smoke test pós-deploy somente-leitura (`scripts/smoke-test.sh`)
- [x] Keys de jogos criptografadas em repouso + dedupe por hash;
      aviso de perda da `KEY_ENCRYPTION_KEY` no topo do `DEPLOY.md`
- [x] Webhooks de pagamento/assinatura com HMAC e idempotência;
      pagamento nunca confirma pelo frontend
- [x] E-mail transacional com outbox persistida, retry e idempotência
- [x] 2FA TOTP obrigatório para admin em produção

## 💳 Depende de contratar/pagar (Matheus avisa quando for a hora)

- [ ] Formalização/CNPJ decidida e aberta (MEI vs ME, CNAE)
- [ ] Domínio + DNS (`loja.`, `api.`, SPF/DKIM/DMARC)
- [ ] VPS com Docker (4 GB RAM recomendado) + firewall 22/80/443
- [ ] Conta Pagar.me + KYC + recebedor da plataforma; sandbox
      homologado (incl. recorrência — ver `BILLING_GATEWAY.md`) antes
      das chaves de produção, entregues pelo fluxo seguro
- [ ] Bucket R2/S3 privado + chaves escopadas
- [ ] Provedor SMTP + domínio verificado
- [ ] Estoque inicial de keys de fornecedor legítimo (região/plataforma
      conferidas), importado em lote pequeno e testado
- [ ] Backup diário agendado + cópia fora do servidor + restore testado
      em banco descartável

## 🧭 Depende de decisão/validação do Matheus

- [ ] **Preços reais dos planos** — valores atuais são placeholders
      (Básico R$ 29,90 / Profissional R$ 79,90 / Premium R$ 199,90);
      validar preço, limites, taxas e trial ou desativar planos pagos
- [ ] Taxa da plataforma conferida no ambiente (`PLATFORM_FEE_*`)
- [ ] Textos legais com razão social/CNPJ, foro, suporte e DPO reais
- [ ] Primeiro admin criado pelo procedimento do `DEPLOY.md` (seção 6)
      com 2FA ativo e códigos de recuperação guardados
- [ ] `KEY_ENCRYPTION_KEY` gerada uma vez e guardada fora do servidor
      (perder = perder o estoque de keys; não há rotação implementada)
- [ ] `pnpm audit` rodado onde o registro responda
- [ ] Smoke manual completo (cadastro, compra sandbox, key, afiliado,
      reembolso, plano) — lista no `DEPLOY.md`, seção 10
