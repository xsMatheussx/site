/**
 * Validação de ambiente na subida (fail-fast).
 * Em produção, recusa subir com configuração insegura/incompleta.
 * Em desenvolvimento, apenas avisa.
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

export function validateEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const prod = env.NODE_ENV === 'production';

  if (!env.DATABASE_URL) problems.push('DATABASE_URL não definida');
  if (!env.JWT_ACCESS_SECRET || env.JWT_ACCESS_SECRET.length < 32) {
    problems.push('JWT_ACCESS_SECRET ausente ou curta (mínimo 32 caracteres)');
  }
  if (
    env.ADMIN_2FA_REQUIRED &&
    env.ADMIN_2FA_REQUIRED !== 'true' &&
    env.ADMIN_2FA_REQUIRED !== 'false'
  ) {
    problems.push('ADMIN_2FA_REQUIRED deve ser "true" ou "false"');
  }
  for (const key of [
    'PLATFORM_FEE_PIX_PERCENT', 'PLATFORM_FEE_CARD_PERCENT', 'PLATFORM_FEE_BOLETO_PERCENT',
  ]) {
    const raw = env[key];
    if (raw !== undefined) {
      const value = Number(String(raw).replace(',', '.'));
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        problems.push(`${key} deve ser um percentual entre 0 e 100`);
      }
    }
  }
  for (const key of [
    'PLATFORM_FEE_PIX_FIXED_CENTS', 'PLATFORM_FEE_CARD_FIXED_CENTS',
    'PLATFORM_FEE_BOLETO_FIXED_CENTS', 'MIN_ORDER_TOTAL_CENTS',
  ]) {
    const raw = env[key];
    if (raw !== undefined && (!/^\d+$/.test(raw))) {
      problems.push(`${key} deve ser um inteiro de centavos maior ou igual a zero`);
    }
  }
  if (prod) {
    if (!env.WEB_ORIGIN || env.WEB_ORIGIN.includes('*')) {
      problems.push('WEB_ORIGIN deve listar os domínios exatos em produção (sem *)');
    }
    if (env.COOKIE_SECURE !== 'true') problems.push('COOKIE_SECURE=true é obrigatório em produção');
    if ((env.PAYMENT_PROVIDER ?? 'mock') === 'mock') {
      problems.push('PAYMENT_PROVIDER=mock não pode ir para produção (use pagarme)');
    }
    if (env.PAYMENT_PROVIDER === 'pagarme' && !env.PAGARME_SECRET_KEY) {
      problems.push('PAGARME_SECRET_KEY não definida');
    }
    if ((env.STORAGE_PROVIDER ?? 'local') === 'local') {
      problems.push('STORAGE_PROVIDER=local não é recomendado em produção (use s3/r2)');
    }
    if (!env.SMTP_HOST) problems.push('SMTP_HOST não definido: verificação/recuperação de senha não enviarão e-mail');
    if (!admin2faRequired(env)) {
      problems.push(
        'ADMIN_2FA_REQUIRED=true é obrigatório em produção (admin sem 2FA não pode ter sessão plena)',
      );
    }
  } else if (env.ADMIN_2FA_REQUIRED === 'false') {
    // Fora de produção o padrão é desligado (sem aviso); desligar
    // explicitamente gera aviso para não ir assim para produção.
    problems.push('ADMIN_2FA_REQUIRED=false: contas admin podem entrar sem 2FA (não use em produção)');
  }

  if (problems.length) {
    const message = `Configuração inválida:\n- ${problems.join('\n- ')}`;
    if (prod) throw new Error(message);
    console.warn(`[env] ${message}`);
  }
  return problems;
}
