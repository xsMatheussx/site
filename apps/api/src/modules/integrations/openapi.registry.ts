/**
 * Registry curado do OpenAPI (sem @nestjs/swagger).
 *
 * Cobertura honesta: o OpenApiService enumera TODOS os controllers/
 * rotas registrados via DiscoveryService (método, caminho, parâmetros
 * de path, público vs. autenticado, papéis) e gera uma operação para
 * cada um. Este registry adiciona, para os recursos principais,
 * resumo, corpo de requisição e schemas de resposta escritos à mão.
 * Rota fora do registry aparece com operação genérica (200 + erros
 * padrão), sem schema de corpo — não inventamos contrato que não foi
 * conferido no código.
 *
 * Chave: "MÉTODO /caminho" sem o prefixo global /api/v1 (que vai em
 * servers[0].url), parâmetros no formato {id}.
 */

export type CuratedOperation = {
  summary: string;
  tags: string[];
  security?: Array<Record<string, string[]>> | [];
  requestBody?: Record<string, unknown>;
  responses?: Record<string, unknown>;
  parameters?: Array<Record<string, unknown>>;
};

const jsonBody = (schema: Record<string, unknown>, required = true) => ({
  required,
  content: { 'application/json': { schema } },
});

const ok = (schema: Record<string, unknown>, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const paged = (item: string) => ({
  type: 'object',
  properties: {
    data: { type: 'array', items: ref(item) },
    meta: ref('PageMeta'),
  },
});
const pageParams = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
  { name: 'q', in: 'query', schema: { type: 'string', maxLength: 120 } },
];
const bearer = [{ bearerAuth: [] }];
const apiKey = [{ apiKeyAuth: [] }];

export const OPENAPI_SCHEMAS: Record<string, unknown> = {
  Error: {
    type: 'object',
    description: 'Formato único de erro (HttpExceptionFilter).',
    properties: {
      statusCode: { type: 'integer', example: 400 },
      message: { type: ['string', 'array'], items: { type: 'string' } },
      path: { type: 'string', example: '/api/v1/organizations' },
      requestId: { type: 'string', nullable: true },
      timestamp: { type: 'string', format: 'date-time' },
    },
    required: ['statusCode', 'message', 'path', 'timestamp'],
  },
  PageMeta: {
    type: 'object',
    properties: {
      page: { type: 'integer' },
      limit: { type: 'integer' },
      total: { type: 'integer' },
      pages: { type: 'integer' },
    },
    required: ['page', 'limit', 'total', 'pages'],
  },
  Organization: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      slug: { type: 'string' },
      myRole: { type: 'string', enum: ['OWNER', 'ADMIN', 'MEMBER'], nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  Product: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      organizationId: { type: 'string' },
      name: { type: 'string' },
      slug: { type: 'string' },
      category: { type: 'string' },
      type: { type: 'string', enum: ['FILE', 'COURSE', 'CONTENT', 'COMMUNITY', 'GAME_KEY'] },
      platform: { type: 'string', enum: ['STEAM', 'MICROSOFT_PC'], nullable: true },
      status: { type: 'string', enum: ['DRAFT', 'PUBLISHED', 'ARCHIVED'] },
      coverUrl: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  Plan: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      slug: { type: 'string' },
      priceMonthlyCents: { type: 'integer' },
      priceYearlyCents: { type: 'integer', nullable: true },
      currency: { type: 'string', example: 'BRL' },
      maxProducts: { type: 'integer', nullable: true },
      maxAffiliates: { type: 'integer', nullable: true },
      maxSalesPerMonth: { type: 'integer', nullable: true },
      trialDays: { type: 'integer' },
      isFree: { type: 'boolean' },
      active: { type: 'boolean' },
    },
  },
  AuditLog: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      actorId: { type: 'string', nullable: true, description: 'Usuário que agiu; null = sistema/job.' },
      organizationId: { type: 'string', nullable: true },
      action: { type: 'string', example: 'organization.invitation_created' },
      targetType: { type: 'string', nullable: true, example: 'Organization' },
      targetId: { type: 'string', nullable: true },
      metadata: { type: 'object', nullable: true, additionalProperties: true },
      ip: { type: 'string', nullable: true },
      userAgent: { type: 'string', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  ApiKey: {
    type: 'object',
    description: 'O valor em claro (apiKey) só aparece na criação.',
    properties: {
      id: { type: 'string' },
      organizationId: { type: 'string' },
      name: { type: 'string' },
      prefix: { type: 'string', example: 'tz_live_ab12cd34' },
      maskedKey: { type: 'string', example: 'tz_live_ab12cd34••••••••' },
      scopes: {
        type: 'array',
        items: { type: 'string', enum: ['read:organization', 'read:products', 'read:sales'] },
      },
      lastUsedAt: { type: 'string', format: 'date-time', nullable: true },
      revokedAt: { type: 'string', format: 'date-time', nullable: true },
      expiresAt: { type: 'string', format: 'date-time', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
      apiKey: { type: 'string', description: 'Somente na criação.' },
    },
  },
  WebhookEndpoint: {
    type: 'object',
    description: 'O segredo em claro (secret) só aparece na criação/rotação.',
    properties: {
      id: { type: 'string' },
      organizationId: { type: 'string' },
      url: { type: 'string', format: 'uri' },
      description: { type: 'string', nullable: true },
      maskedSecret: { type: 'string' },
      events: {
        type: 'array',
        items: {
          type: 'string',
          enum: [
            'sale.paid',
            'subscription.changed',
            'subscription.invoice_paid',
            'key.delivered',
            'payout.paid',
            'ping',
            '*',
          ],
        },
      },
      active: { type: 'boolean' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      secret: { type: 'string', description: 'Somente na criação/rotação.' },
    },
  },
  WebhookDelivery: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      endpointId: { type: 'string' },
      organizationId: { type: 'string' },
      event: { type: 'string' },
      payload: { type: 'object', additionalProperties: true },
      status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
      attempts: { type: 'integer' },
      responseStatus: { type: 'integer', nullable: true },
      lastError: { type: 'string', nullable: true },
      nextAttemptAt: { type: 'string', format: 'date-time', nullable: true },
      deliveredAt: { type: 'string', format: 'date-time', nullable: true },
      createdAt: { type: 'string', format: 'date-time' },
    },
  },
  SalesSummary: {
    type: 'object',
    properties: {
      organizationId: { type: 'string' },
      allTime: ref('SalesWindow'),
      last30Days: ref('SalesWindow'),
    },
  },
  SalesWindow: {
    type: 'object',
    properties: {
      sales: { type: 'integer' },
      grossCents: { type: 'integer' },
      platformFeeCents: { type: 'integer' },
      producerNetCents: { type: 'integer' },
      currency: { type: 'string', example: 'BRL' },
    },
  },
};

export const CURATED_OPERATIONS: Record<string, CuratedOperation> = {
  // ------------------------------------------------------------- auth
  'POST /auth/register': {
    summary: 'Cadastra usuário (define cookie de refresh tz_refresh)',
    tags: ['auth'],
    security: [],
    requestBody: jsonBody({
      type: 'object',
      properties: {
        name: { type: 'string' },
        email: { type: 'string', format: 'email' },
        password: { type: 'string', format: 'password' },
      },
      required: ['name', 'email', 'password'],
    }),
  },
  'POST /auth/login': {
    summary: 'Login (access token no corpo, refresh em cookie httpOnly)',
    tags: ['auth'],
    security: [],
    requestBody: jsonBody({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        password: { type: 'string', format: 'password' },
      },
      required: ['email', 'password'],
    }),
  },
  'POST /auth/refresh': {
    summary: 'Renova a sessão pelo cookie tz_refresh',
    tags: ['auth'],
    security: [{ refreshCookie: [] }],
  },
  'POST /auth/logout': { summary: 'Encerra a sessão e limpa o cookie', tags: ['auth'], security: bearer },
  'GET /auth/me': { summary: 'Usuário da sessão atual', tags: ['auth'], security: bearer },

  // --------------------------------------------------------- produtos
  'GET /products': {
    summary: 'Catálogo público de produtos',
    tags: ['products'],
    security: [],
    parameters: pageParams,
    responses: { '200': ok(paged('Product')) },
  },
  'GET /products/public/{slug}': {
    summary: 'Produto público pelo slug',
    tags: ['products'],
    security: [],
    responses: { '200': ok(ref('Product')) },
  },
  'GET /products/mine': { summary: 'Produtos do produtor/organizações do usuário', tags: ['products'], security: bearer },
  'POST /products': { summary: 'Cria produto no tenant', tags: ['products'], security: bearer },
  'PATCH /products/{id}': { summary: 'Atualiza produto', tags: ['products'], security: bearer },
  'POST /products/{id}/archive': { summary: 'Arquiva produto', tags: ['products'], security: bearer },

  // ----------------------------------------------------- organizações
  'POST /organizations': {
    summary: 'Cria organização (criador vira OWNER)',
    tags: ['organizations'],
    security: bearer,
    requestBody: jsonBody({
      type: 'object',
      properties: { name: { type: 'string' }, slug: { type: 'string' } },
      required: ['name'],
    }),
    responses: { '201': ok(ref('Organization'), 'Criada') },
  },
  'GET /organizations': {
    summary: 'Organizações das quais o usuário é membro',
    tags: ['organizations'],
    security: bearer,
    parameters: pageParams,
    responses: { '200': ok(paged('Organization')) },
  },
  'GET /organizations/{id}': {
    summary: 'Organização (não-membro recebe 404)',
    tags: ['organizations'],
    security: bearer,
    responses: { '200': ok(ref('Organization')) },
  },
  'PATCH /organizations/{id}': { summary: 'Atualiza organização (OWNER/ADMIN)', tags: ['organizations'], security: bearer },
  'GET /organizations/{id}/members': { summary: 'Membros da organização', tags: ['organizations'], security: bearer, parameters: pageParams },
  'PATCH /organizations/{id}/members/{userId}': { summary: 'Troca papel de membro (OWNER)', tags: ['organizations'], security: bearer },
  'DELETE /organizations/{id}/members/{userId}': { summary: 'Remove membro ou sai da organização', tags: ['organizations'], security: bearer },
  'POST /organizations/{id}/invitations': { summary: 'Convida membro por e-mail (OWNER/ADMIN)', tags: ['organizations'], security: bearer },
  'GET /organizations/{id}/invitations': { summary: 'Convites da organização', tags: ['organizations'], security: bearer, parameters: pageParams },
  'DELETE /organizations/{id}/invitations/{invitationId}': { summary: 'Revoga convite pendente', tags: ['organizations'], security: bearer },
  'POST /organizations/invitations/accept': { summary: 'Aceita convite pelo token do e-mail', tags: ['organizations'], security: bearer },

  // ---------------------------------------------------- billing/planos
  'GET /plans': {
    summary: 'Planos públicos ativos',
    tags: ['billing'],
    security: [],
    responses: {
      '200': ok({ type: 'object', properties: { data: { type: 'array', items: ref('Plan') } } }),
    },
  },
  'GET /organizations/{organizationId}/billing': { summary: 'Assinatura, uso e limites da organização', tags: ['billing'], security: bearer },
  'POST /organizations/{organizationId}/billing/subscribe': { summary: 'Assina um plano (OWNER/ADMIN)', tags: ['billing'], security: bearer },
  'POST /organizations/{organizationId}/billing/change-plan': { summary: 'Troca de plano (upgrade imediato, downgrade agendado)', tags: ['billing'], security: bearer },
  'POST /organizations/{organizationId}/billing/cancel': { summary: 'Cancela a assinatura', tags: ['billing'], security: bearer },
  'POST /organizations/{organizationId}/billing/reactivate': { summary: 'Reativa assinatura cancelada no fim do ciclo', tags: ['billing'], security: bearer },
  'GET /organizations/{organizationId}/billing/invoices': { summary: 'Faturas da organização', tags: ['billing'], security: bearer, parameters: pageParams },
  'GET /admin/billing/plans': { summary: 'Planos (admin)', tags: ['billing', 'admin'], security: bearer, parameters: pageParams },
  'POST /admin/billing/plans': { summary: 'Cria plano (admin)', tags: ['billing', 'admin'], security: bearer },
  'PATCH /admin/billing/plans/{id}': { summary: 'Atualiza plano (admin)', tags: ['billing', 'admin'], security: bearer },
  'DELETE /admin/billing/plans/{id}': { summary: 'Exclui plano sem assinaturas/faturas (admin)', tags: ['billing', 'admin'], security: bearer },

  // ------------------------------------------------------------ keys
  'GET /products/{productId}/keys/stock': { summary: 'Estoque de keys do produto (contagens)', tags: ['keys'], security: bearer },
  'GET /products/{productId}/keys': { summary: 'Keys do produto mascaradas (nunca o valor)', tags: ['keys'], security: bearer, parameters: pageParams },
  'POST /products/{productId}/keys/import': {
    summary: 'Importa keys para o estoque (resposta só com contagens)',
    tags: ['keys'],
    security: bearer,
  },
  'POST /products/{productId}/keys/{keyUnitId}/revoke': { summary: 'Revoga key ainda disponível', tags: ['keys'], security: bearer },
  'GET /keys/library': { summary: 'Biblioteca de keys do comprador (mascaradas)', tags: ['keys'], security: bearer },
  'POST /keys/library/{deliveryId}/reveal': { summary: 'Revela a key do comprador dono (auditado)', tags: ['keys'], security: bearer },

  // --------------------------------------------------------- checkout
  'GET /checkout/quote/{slug}': { summary: 'Cotação pública do produto', tags: ['checkout'], security: [] },
  'POST /checkout/orders': { summary: 'Cria pedido (convidado ou logado)', tags: ['checkout'], security: [] },
  'POST /checkout/orders/{orderId}/confirm': { summary: 'Confirma pagamento do pedido', tags: ['checkout'], security: [] },

  // ---------------------------------------------- admin / auditoria
  'GET /admin/audit-logs': {
    summary: 'Trilha de auditoria com filtros (admin)',
    tags: ['admin'],
    security: bearer,
    parameters: [
      ...pageParams,
      { name: 'action', in: 'query', schema: { type: 'string' }, description: 'Ação exata, ex.: keys.imported' },
      { name: 'actorId', in: 'query', schema: { type: 'string' } },
      { name: 'organizationId', in: 'query', schema: { type: 'string' } },
      { name: 'targetType', in: 'query', schema: { type: 'string' } },
      { name: 'from', in: 'query', schema: { type: 'string', format: 'date-time' } },
      { name: 'to', in: 'query', schema: { type: 'string', format: 'date-time' } },
    ],
    responses: { '200': ok(paged('AuditLog')) },
  },
  'GET /admin/dashboard': { summary: 'Resumo da plataforma (admin)', tags: ['admin'], security: bearer },
  'GET /admin/payouts': { summary: 'Saques aguardando revisão (admin)', tags: ['admin'], security: bearer, parameters: pageParams },
  'POST /admin/payouts/{id}/approve': { summary: 'Aprova saque (admin)', tags: ['admin'], security: bearer },
  'POST /admin/payouts/{id}/reject': { summary: 'Rejeita saque (admin)', tags: ['admin'], security: bearer },
  'POST /admin/payouts/{id}/mark-paid': { summary: 'Marca saque como pago (admin)', tags: ['admin'], security: bearer },
  'GET /admin/settings': { summary: 'Configurações da plataforma (admin)', tags: ['admin'], security: bearer },
  'PUT /admin/settings': { summary: 'Atualiza toggles operacionais (admin)', tags: ['admin'], security: bearer },

  // ----------------------------------------------------- integrações
  'POST /organizations/{organizationId}/api-keys': {
    summary: 'Cria API key da organização (OWNER/ADMIN; valor só nesta resposta)',
    tags: ['integrations'],
    security: bearer,
    requestBody: jsonBody({
      type: 'object',
      properties: {
        name: { type: 'string' },
        scopes: {
          type: 'array',
          items: { type: 'string', enum: ['read:organization', 'read:products', 'read:sales'] },
        },
        expiresAt: { type: 'string', format: 'date-time' },
      },
      required: ['name'],
    }),
    responses: { '201': ok(ref('ApiKey'), 'Criada') },
  },
  'GET /organizations/{organizationId}/api-keys': {
    summary: 'API keys da organização, mascaradas (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
    parameters: pageParams,
    responses: { '200': ok(paged('ApiKey')) },
  },
  'POST /organizations/{organizationId}/api-keys/{apiKeyId}/revoke': {
    summary: 'Revoga API key (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
    responses: { '200': ok(ref('ApiKey')) },
  },
  'POST /organizations/{organizationId}/webhooks': {
    summary: 'Cria webhook de saída (OWNER/ADMIN; segredo só nesta resposta)',
    tags: ['integrations'],
    security: bearer,
    requestBody: jsonBody({
      type: 'object',
      properties: {
        url: { type: 'string', format: 'uri' },
        description: { type: 'string' },
        events: { type: 'array', items: { type: 'string' } },
        active: { type: 'boolean' },
      },
      required: ['url', 'events'],
    }),
    responses: { '201': ok(ref('WebhookEndpoint'), 'Criado') },
  },
  'GET /organizations/{organizationId}/webhooks': {
    summary: 'Webhooks da organização (MEMBER+)',
    tags: ['integrations'],
    security: bearer,
    parameters: pageParams,
    responses: { '200': ok(paged('WebhookEndpoint')) },
  },
  'GET /organizations/{organizationId}/webhooks/{endpointId}': {
    summary: 'Um webhook da organização',
    tags: ['integrations'],
    security: bearer,
    responses: { '200': ok(ref('WebhookEndpoint')) },
  },
  'PATCH /organizations/{organizationId}/webhooks/{endpointId}': {
    summary: 'Atualiza webhook / rotaciona segredo (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
    responses: { '200': ok(ref('WebhookEndpoint')) },
  },
  'DELETE /organizations/{organizationId}/webhooks/{endpointId}': {
    summary: 'Remove webhook e seu log de entregas (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
  },
  'POST /organizations/{organizationId}/webhooks/{endpointId}/test': {
    summary: 'Envia ping de teste assinado (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
    responses: { '200': ok(ref('WebhookDelivery')) },
  },
  'GET /organizations/{organizationId}/webhooks/deliveries': {
    summary: 'Log de entregas de webhook da organização (MEMBER+)',
    tags: ['integrations'],
    security: bearer,
    parameters: pageParams,
    responses: { '200': ok(paged('WebhookDelivery')) },
  },
  'GET /organizations/{organizationId}/webhooks/{endpointId}/deliveries': {
    summary: 'Log de entregas de um webhook (MEMBER+)',
    tags: ['integrations'],
    security: bearer,
    parameters: pageParams,
    responses: { '200': ok(paged('WebhookDelivery')) },
  },
  'POST /organizations/{organizationId}/webhooks/deliveries/process-due': {
    summary: 'Drena retries vencidos da organização (OWNER/ADMIN)',
    tags: ['integrations'],
    security: bearer,
  },
  'GET /integrations/v1/organization': {
    summary: 'Organização dona da API key (scope read:organization)',
    tags: ['integrations'],
    security: apiKey,
    responses: { '200': ok(ref('Organization')) },
  },
  'GET /integrations/v1/products': {
    summary: 'Produtos da organização da API key (scope read:products)',
    tags: ['integrations'],
    security: apiKey,
    parameters: pageParams,
    responses: { '200': ok(paged('Product')) },
  },
  'GET /integrations/v1/sales/summary': {
    summary: 'Resumo de vendas da organização da API key (scope read:sales)',
    tags: ['integrations'],
    security: apiKey,
    responses: { '200': ok(ref('SalesSummary')) },
  },
  'GET /openapi.json': {
    summary: 'Este documento OpenAPI 3.0 (OPENAPI_PUBLIC=false exige admin)',
    tags: ['integrations'],
    security: [],
  },
  'GET /health': { summary: 'Saúde do serviço', tags: ['health'], security: [] },
};
