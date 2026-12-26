/**
 * Validação de ambiente na subida (fail-fast).
 *
 * Regras:
 * - Produção: qualquer problema barra a subida (throw) com a lista
 *   completa do que falta/está inseguro — nunca o valor de um segredo.
 * - Dev/test: os mesmos problemas viram aviso (console.warn) e a lista
 *   é devolvida; nada bloqueia o fluxo local.
 * - Feature desligada não exige suas variáveis: gateway só exige chaves
 *   com PAYMENT_PROVIDER=pagarme, storage S3/R2 só com
 *   STORAGE_PROVIDER=s3|r2, SMTP só valida o par usuário/senha quando
 *   um dos dois está definido (em produção o host é obrigatório).
 * - Segredo placeholder/conhecido (change-me, dev-only, exemplo dos
 *   .env.example etc.) é recusado em produção mesmo se for longo.
 */

/**
 * ADMIN_2FA_REQUIRED=true exige 2FA (TOTP) ativo para contas ADMIN:
 * sem TOTP, o admin não obtém sessão plena (só o fluxo restrito de
 * configuração do 2FA no login). Padrão: desligado fora de produção;
 * em produção é obrigatório (validateEnv barra a subida sem ele).
 */
export function admin2faRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.ADMIN_2FA_REQUIRED === 'true';
}

/** Valor presente = definido e não só espaços. */
function present(env: NodeJS.ProcessEnv, key: string): boolean {
  return typeof env[key] === 'string' && env[key]!.trim() !== '';
}

const PLACEHOLDER_PATTERNS = [
  /change[-_ ]?me/i,
  /dev[-_ ]?only/i,
  /troque/i,
  /placeholder/i,
  /example|exemplo/i,
  /your[-_ ]/i,
  /^(secret|password|senha|test|teste|default|admin|tz-store|localhost)$/i,
  /<[^>]+>/, // <conta>, <senha> etc. dos exemplos
  /seudominio/i,
];

/** true se o valor parece placeholder de exemplo, não um segredo real. */
export function isPlaceholderValue(value: string | undefined): boolean {
  if (!value) return false;
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value.trim()));
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Flags de feature (somente booleanos — nunca valores/segredos) para
 * health/admin system-status e log de subida.
 */
export function envFeatureFlags(env: NodeJS.ProcessEnv = process.env) {
  const paymentProvider = (env.PAYMENT_PROVIDER ?? 'mock').toLowerCase();
  const storageProvider = (env.STORAGE_PROVIDER ?? 'local').toLowerCase();
  return {
    databaseConfigured: present(env, 'DATABASE_URL'),
    redisConfigured: present(env, 'REDIS_URL'),
    paymentsEnabled: paymentProvider === 'pagarme',
    paymentsConfigured:
      paymentProvider === 'pagarme' &&
      present(env, 'PAGARME_SECRET_KEY') &&
      present(env, 'PAGARME_WEBHOOK_SECRET'),
    storageRemote: storageProvider === 's3' || storageProvider === 'r2',
    storageConfigured:
      storageProvider === 'local' ||
      (present(env, 'STORAGE_S3_BUCKET') &&
        present(env, 'STORAGE_S3_ACCESS_KEY_ID') &&
        present(env, 'STORAGE_S3_SECRET_ACCESS_KEY')),
    smtpConfigured: present(env, 'SMTP_HOST'),
    keyEncryptionConfigured: present(env, 'KEY_ENCRYPTION_KEY'),
    totpEncryptionConfigured: present(env, 'TOTP_ENCRYPTION_KEY'),
    admin2faRequired: admin2faRequired(env),
    cookieSecure: env.COOKIE_SECURE === 'true' || env.NODE_ENV === 'production',
    jobsWorkerEnabled: !['off', 'false', '0', 'no'].includes(
      (env.JOBS_WORKER ?? 'on').toLowerCase(),
    ),
    errorTrackingConfigured: present(env, 'SENTRY_DSN'),
    openApiPublic: env.OPENAPI_PUBLIC !== 'false',
    exposeDevTokens:
      env.EXPOSE_DEV_TOKENS === 'true' && env.NODE_ENV !== 'production',
  };
}

export type EnvFeatureFlags = ReturnType<typeof envFeatureFlags>;

const BOOLEAN_KEYS = [
  'ADMIN_2FA_REQUIRED',
  'COOKIE_SECURE',
  'EXPOSE_DEV_TOKENS',
  'OPENAPI_PUBLIC',
  'SMTP_STARTTLS',
  'MAIL_OUTBOX_WORKER_ENABLED',
] as const;

/** Inteiros >= min (e <= max quando dado), validados só se definidos. */
const INTEGER_KEYS: Array<[string, number, number?]> = [
  ['API_PORT', 1, 65535],
  ['SMTP_PORT', 1, 65535],
  ['COMMISSION_GUARANTEE_DAYS', 0],
  ['COMMISSION_RELEASE_INTERVAL_MS', 0],
  ['KEY_RESERVATION_MINUTES', 1],
  ['KEY_JOB_INTERVAL_MS', 0],
  ['BILLING_JOB_INTERVAL_MS', 0],
  ['WEBHOOK_RETRY_INTERVAL_MS', 0],
  ['AFFILIATE_CLICK_DEDUPE_MINUTES', 0],
  ['ANALYTICS_RETENTION_DAYS', 1],
  ['STORAGE_MAX_BYTES', 1],
  ['STORAGE_SIGNED_URL_TTL_SECONDS', 1, 3600],
  ['MAIL_OUTBOX_INTERVAL_MS', 0],
  ['MAIL_OUTBOX_BATCH', 1],
  ['MAIL_OUTBOX_BASE_DELAY_MS', 0],
  ['MAIL_OUTBOX_MAX_DELAY_MS', 0],
  ['MAIL_OUTBOX_MAX_ATTEMPTS', 1],
  ['JOBS_CONCURRENCY', 1, 20],
  ['JOBS_MAX_ATTEMPTS', 1],
  ['JOBS_RETRY_BASE_MS', 0],
  ['JOBS_RETRY_MAX_MS', 0],
  ['JOBS_RECLAIM_IDLE_MS', 0],
  ['JOBS_STREAM_MAXLEN', 0],
  ['JOBS_DEDUPE_TTL_MS', 1000],
  ['JOBS_BLOCK_MS', 100],
];

/** Segredos opcionais: se definidos, precisam ter tamanho mínimo. */
const OPTIONAL_SECRETS: Array<[string, number]> = [
  ['KEY_ENCRYPTION_KEY', 32],
  ['TOTP_ENCRYPTION_KEY', 16],
  ['CHECKOUT_TOKEN_SECRET', 16],
  ['AFFILIATE_CLICK_HASH_SECRET', 16],
  ['ANALYTICS_IP_SALT', 16],
];

export function validateEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const prod = env.NODE_ENV === 'production';
  const push = (message: string) => problems.push(message);

  // ---- base -------------------------------------------------------
  if (
    present(env, 'NODE_ENV') &&
    !['development', 'test', 'staging', 'production'].includes(env.NODE_ENV!)
  ) {
    push('NODE_ENV deve ser development, test, staging ou production');
  }

  if (!present(env, 'DATABASE_URL')) {
    push('DATABASE_URL não definida');
  } else {
    const url = parseUrl(env.DATABASE_URL!.trim());
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) {
      push('DATABASE_URL deve ser uma URL postgresql:// válida');
    }
  }

  // Redis sustenta fila de jobs, rate limit distribuído e cache:
  // obrigatório em produção; em dev o app degrada sem ele.
  if (prod && !present(env, 'REDIS_URL')) {
    push('REDIS_URL não definida: fila de jobs e rate limit precisam do Redis em produção');
  } else if (present(env, 'REDIS_URL')) {
    const url = parseUrl(env.REDIS_URL!.trim());
    if (!url || !['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
      push('REDIS_URL deve ser uma URL redis:// ou rediss:// válida');
    }
  }

  if (!present(env, 'JWT_ACCESS_SECRET') || env.JWT_ACCESS_SECRET!.trim().length < 32) {
    push('JWT_ACCESS_SECRET ausente ou curta (mínimo 32 caracteres)');
  } else if (prod && isPlaceholderValue(env.JWT_ACCESS_SECRET)) {
    push('JWT_ACCESS_SECRET parece placeholder de exemplo: gere um segredo real (openssl rand -hex 32)');
  }
  if (
    present(env, 'JWT_ACCESS_EXPIRES_IN') &&
    !/^\d+([smhd])?$/.test(env.JWT_ACCESS_EXPIRES_IN!.trim())
  ) {
    push('JWT_ACCESS_EXPIRES_IN deve ser segundos ou duração como 15m, 1h, 7d');
  }

  for (const key of BOOLEAN_KEYS) {
    if (present(env, key) && !['true', 'false'].includes(env[key]!.trim())) {
      push(`${key} deve ser "true" ou "false"`);
    }
  }
  for (const [key, min, max] of INTEGER_KEYS) {
    if (!present(env, key)) continue;
    const raw = env[key]!.trim();
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < min || (max !== undefined && value > max)) {
      push(
        `${key} deve ser um inteiro entre ${min} e ${max ?? 'sem limite superior'}`,
      );
    }
  }
  for (const [key, min] of OPTIONAL_SECRETS) {
    if (!present(env, key)) continue;
    if (env[key]!.trim().length < min) {
      push(`${key} curta (mínimo ${min} caracteres)`);
    } else if (prod && isPlaceholderValue(env[key])) {
      push(`${key} parece placeholder de exemplo: gere um valor real e estável`);
    }
  }
  if (present(env, 'LOG_LEVEL') && !['debug', 'info', 'warn', 'error'].includes(env.LOG_LEVEL!.trim())) {
    push('LOG_LEVEL deve ser debug, info, warn ou error');
  }
  if (
    present(env, 'TRUST_PROXY') &&
    !['true', 'false'].includes(env.TRUST_PROXY!.trim()) &&
    !/^\d+$/.test(env.TRUST_PROXY!.trim())
  ) {
    push('TRUST_PROXY deve ser "true", "false" ou o número de proxies (ex.: 1)');
  }
  if (present(env, 'JOBS_WORKER') && !['on', 'off', 'true', 'false', '1', '0', 'yes', 'no'].includes(env.JOBS_WORKER!.trim().toLowerCase())) {
    push('JOBS_WORKER deve ser on/off (ou true/false)');
  }

  // ---- taxa da plataforma -----------------------------------------
  for (const key of [
    'PLATFORM_FEE_PIX_PERCENT', 'PLATFORM_FEE_CARD_PERCENT', 'PLATFORM_FEE_BOLETO_PERCENT',
  ]) {
    const raw = env[key];
    if (raw !== undefined && raw.trim() !== '') {
      const value = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        push(`${key} deve ser um percentual entre 0 e 100`);
      }
    }
  }
  for (const key of [
    'PLATFORM_FEE_PIX_FIXED_CENTS', 'PLATFORM_FEE_CARD_FIXED_CENTS',
    'PLATFORM_FEE_BOLETO_FIXED_CENTS', 'MIN_ORDER_TOTAL_CENTS',
  ]) {
    const raw = env[key];
    if (raw !== undefined && raw.trim() !== '' && !/^\d+$/.test(raw.trim())) {
      push(`${key} deve ser um inteiro de centavos maior ou igual a zero`);
    }
  }

  // ---- URLs públicas / CORS ----------------------------------------
  const origins = (env.WEB_ORIGIN ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  for (const origin of origins) {
    if (origin === '*') {
      if (prod) push('WEB_ORIGIN não pode conter * em produção (liste os domínios exatos)');
      continue;
    }
    const url = parseUrl(origin);
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      push('WEB_ORIGIN deve listar origens http(s) válidas separadas por vírgula');
      break;
    }
    if (prod && url.protocol !== 'https:') {
      push('WEB_ORIGIN em produção só aceita origens https://');
      break;
    }
    if (prod && ['localhost', '127.0.0.1'].includes(url.hostname)) {
      push('WEB_ORIGIN em produção não pode apontar para localhost');
      break;
    }
  }
  if (present(env, 'WEB_PUBLIC_URL')) {
    const url = parseUrl(env.WEB_PUBLIC_URL!.trim());
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      push('WEB_PUBLIC_URL deve ser uma URL http(s) válida');
    } else if (prod && url.protocol !== 'https:') {
      push('WEB_PUBLIC_URL em produção deve ser https://');
    }
  }
  if (
    present(env, 'COOKIE_DOMAIN') &&
    !/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(env.COOKIE_DOMAIN!.trim())
  ) {
    push('COOKIE_DOMAIN deve ser um domínio (ex.: .seudominio.com.br)');
  }

  // ---- pagamento (só quando o gateway está ligado) ------------------
  const paymentProvider = (env.PAYMENT_PROVIDER ?? 'mock').trim().toLowerCase();
  if (!['mock', 'pagarme'].includes(paymentProvider)) {
    push('PAYMENT_PROVIDER deve ser "mock" ou "pagarme"');
  }
  if (paymentProvider === 'pagarme') {
    if (!present(env, 'PAGARME_SECRET_KEY')) {
      push('PAGARME_SECRET_KEY não definida (obrigatória com PAYMENT_PROVIDER=pagarme)');
    } else if (prod && isPlaceholderValue(env.PAGARME_SECRET_KEY)) {
      push('PAGARME_SECRET_KEY parece placeholder de exemplo');
    }
    if (!present(env, 'PAGARME_WEBHOOK_SECRET')) {
      push('PAGARME_WEBHOOK_SECRET não definida: webhook de pagamento/assinatura não pode ser validado');
    }
  }
  if (present(env, 'PAGARME_API_BASE_URL')) {
    const url = parseUrl(env.PAGARME_API_BASE_URL!.trim());
    if (!url || url.protocol !== 'https:') {
      push('PAGARME_API_BASE_URL deve ser https://');
    } else if (prod && url.hostname !== 'api.pagar.me') {
      push('PAGARME_API_BASE_URL em produção só aceita https://api.pagar.me');
    }
  }
  if (present(env, 'PAGARME_PLAN_MAP')) {
    try {
      const parsed = JSON.parse(env.PAGARME_PLAN_MAP!);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        push('PAGARME_PLAN_MAP deve ser um objeto JSON (ex.: {"basico:MONTHLY":"plan_x"})');
      }
    } catch {
      push('PAGARME_PLAN_MAP deve ser JSON válido (ex.: {"basico:MONTHLY":"plan_x"})');
    }
  }

  // ---- storage (só quando remoto está ligado) -----------------------
  const storageProvider = (env.STORAGE_PROVIDER ?? 'local').trim().toLowerCase();
  if (!['local', 's3', 'r2'].includes(storageProvider)) {
    push('STORAGE_PROVIDER deve ser "local", "s3" ou "r2"');
  }
  if (storageProvider === 's3' || storageProvider === 'r2') {
    for (const key of [
      'STORAGE_S3_BUCKET',
      'STORAGE_S3_ACCESS_KEY_ID',
      'STORAGE_S3_SECRET_ACCESS_KEY',
    ]) {
      if (!present(env, key)) {
        push(`${key} não definida (obrigatória com STORAGE_PROVIDER=${storageProvider})`);
      }
    }
    if (storageProvider === 'r2' && !present(env, 'STORAGE_S3_ENDPOINT')) {
      push('STORAGE_S3_ENDPOINT não definida (obrigatória com STORAGE_PROVIDER=r2)');
    }
  }
  if (present(env, 'STORAGE_S3_ENDPOINT')) {
    const url = parseUrl(env.STORAGE_S3_ENDPOINT!.trim());
    if (!url || !['http:', 'https:'].includes(url.protocol)) {
      push('STORAGE_S3_ENDPOINT deve ser uma URL http(s) válida');
    } else if (prod && url.protocol !== 'https:') {
      push('STORAGE_S3_ENDPOINT em produção deve ser https://');
    }
  }

  // ---- e-mail (par usuário/senha só quando SMTP está ligado) --------
  if (present(env, 'SMTP_HOST')) {
    if (present(env, 'SMTP_USER') !== present(env, 'SMTP_PASSWORD')) {
      push('SMTP_USER e SMTP_PASSWORD devem ser definidos juntos (ou nenhum dos dois)');
    }
    if (present(env, 'SMTP_FROM') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.SMTP_FROM!.trim())) {
      push('SMTP_FROM deve ser um e-mail válido');
    }
    if (prod && env.SMTP_STARTTLS === 'false') {
      push('SMTP_STARTTLS=false não pode ir para produção (e-mail sem TLS)');
    }
  }

  // ---- observabilidade (opcional) -----------------------------------
  if (present(env, 'SENTRY_DSN')) {
    const url = parseUrl(env.SENTRY_DSN!.trim());
    if (!url || url.protocol !== 'https:' || !url.hostname || !url.username) {
      push('SENTRY_DSN deve ser um DSN https válido (ou ficar vazio para desligar)');
    }
  }
  if (present(env, 'SENTRY_TRACES_SAMPLE_RATE')) {
    const value = Number(env.SENTRY_TRACES_SAMPLE_RATE);
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      push('SENTRY_TRACES_SAMPLE_RATE deve ser um número entre 0 e 1');
    }
  }

  // ---- produção: barra inseguro/incompleto --------------------------
  if (prod) {
    if (origins.length === 0) {
      push('WEB_ORIGIN deve listar os domínios exatos em produção (sem *)');
    }
    if (env.COOKIE_SECURE !== 'true') push('COOKIE_SECURE=true é obrigatório em produção');
    if (paymentProvider === 'mock') {
      push('PAYMENT_PROVIDER=mock não pode ir para produção (use pagarme)');
    }
    if (storageProvider === 'local') {
      push('STORAGE_PROVIDER=local não é recomendado em produção (use s3/r2)');
    }
    if (!present(env, 'SMTP_HOST')) {
      push('SMTP_HOST não definido: verificação/recuperação de senha não enviarão e-mail');
    }
    if (!present(env, 'KEY_ENCRYPTION_KEY')) {
      push('KEY_ENCRYPTION_KEY ausente (mínimo 32 caracteres): keys de jogos são criptografadas com ela e trocar depois torna o estoque ilegível');
    }
    if (!admin2faRequired(env)) {
      push(
        'ADMIN_2FA_REQUIRED=true é obrigatório em produção (admin sem 2FA não pode ter sessão plena)',
      );
    }
    if (env.EXPOSE_DEV_TOKENS === 'true') {
      push('EXPOSE_DEV_TOKENS=true não pode ir para produção (expõe tokens de verificação/recuperação)');
    }
  } else if (env.ADMIN_2FA_REQUIRED === 'false') {
    // Fora de produção o padrão é desligado (sem aviso); desligar
    // explicitamente gera aviso para não ir assim para produção.
    push('ADMIN_2FA_REQUIRED=false: contas admin podem entrar sem 2FA (não use em produção)');
  }

  if (problems.length) {
    const message = `Configuração inválida:\n- ${problems.join('\n- ')}`;
    if (prod) throw new Error(message);
    console.warn(`[env] ${message}`);
  }
  return problems;
}
