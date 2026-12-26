# Cobrança recorrente de planos (Fase 2)

Estado: implementado localmente, **não homologado** — falta validar
com credenciais de sandbox reais do Pagar.me antes de qualquer
cobrança de verdade. Nada aqui confirma pagamento pelo frontend.

## Como funciona

- Sem `PAYMENT_PROVIDER=pagarme` + `PAGARME_SECRET_KEY`, o gateway
  fica desligado: fatura nasce `PENDING` e só confirma por
  reconciliação manual do admin (comportamento anterior preservado).
- Com gateway configurado, assinar/trocar plano sincroniza cliente,
  plano e assinatura no Pagar.me (cartão tokenizado ou boleto
  recorrente). Pix não é recorrente no Pagar.me: é cobrança avulsa
  da fatura do ciclo via `/orders`.
- Fatura só vira `PAID` no webhook assinado
  `POST /api/v1/billing/webhook/pagarme` (HMAC-SHA1 com
  `PAGARME_WEBHOOK_SECRET`, idempotente via `WebhookEvent`) ou por
  confirmação manual do admin. Falha entra em dunning (carência de
  7 dias, job expira e volta ao plano gratuito).
- Cartão nunca passa pelo servidor: só `cardToken` gerado no
  gateway com a chave pública.

## Configuração (env)

- `PAYMENT_PROVIDER=pagarme`
- `PAGARME_SECRET_KEY` (sandbox: `sk_test_...`), `PAGARME_PUBLIC_KEY`
- `PAGARME_WEBHOOK_SECRET`
- `PAGARME_PLAN_MAP` opcional: JSON `{"basico:MONTHLY":"plan_x"}`;
  sem ele, o plano é criado no gateway na primeira assinatura e o
  id fica salvo em `Plan.providerPlanMonthlyId/YearlyId`.
- `PAGARME_API_BASE_URL` opcional (produção: só `api.pagar.me`).

Status sem segredo: `GET /api/v1/admin/billing/gateway-status` e no
`current` da organização (`gateway`).

## TODO-verificar em sandbox (não inventado)

1. Corpo/resposta exatos de `POST /subscriptions` na v5
   (`card.card_token` vs `card_id`, `current_invoice`).
2. Troca de plano: endpoint/verbo (hoje `PATCH /subscriptions/:id`
   com `plan_id`); se recusar, audita e mantém estado local.
3. Cancelamento: `DELETE /subscriptions/:id`.
4. Boleto recorrente: vencimento/instruções e URL na invoice.
5. Header/algoritmo de assinatura do webhook de assinaturas
   (hoje reaproveita o HMAC-SHA1 dos pagamentos avulsos).
6. Eventos reais e payloads (`charge.paid`,
   `charge.payment_failed`, `subscription.canceled/expired`) e
   como a invoice do ciclo se liga à nossa `SubscriptionInvoice`
   (hoje: metadata.invoiceId, providerInvoiceId, providerPaymentId
   ou fatura pendente mais antiga da assinatura).
7. Trial no gateway vs trial local (evitar cobrança duplicada na
   conversão) e proration de upgrade (hoje fatura avulsa local).
