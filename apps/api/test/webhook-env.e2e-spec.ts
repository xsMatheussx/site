import { createHmac } from 'node:crypto';
import { PagarmeProvider } from '../src/modules/payments/providers/pagarme.provider';
import { validateEnv } from '../src/config/env.validation';

describe('webhook Pagar.me (assinatura)', () => {
  const secret = 'segredo-de-teste-webhook';
  const provider = new PagarmeProvider({
    get: (key: string) => (key === 'PAGARME_WEBHOOK_SECRET' ? secret : undefined),
  } as any);
  const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'charge.paid' }));

  it('aceita assinatura HMAC-SHA1 válida (com e sem prefixo sha1=)', () => {
    const sig = createHmac('sha1', secret).update(body).digest('hex');
    expect(provider.verifyWebhook(body, sig)).toBe(true);
    expect(provider.verifyWebhook(body, `sha1=${sig}`)).toBe(true);
  });

  it('recusa assinatura inválida, corpo adulterado e ausência de assinatura', () => {
    const sig = createHmac('sha1', secret).update(body).digest('hex');
    expect(provider.verifyWebhook(body, 'assinatura-falsa')).toBe(false);
    expect(provider.verifyWebhook(Buffer.from('{"id":"evt_2"}'), sig)).toBe(false);
    expect(provider.verifyWebhook(body, undefined)).toBe(false);
  });
});

describe('validateEnv', () => {
  const base = {
    DATABASE_URL: 'postgresql://u:p@host:5432/db',
    JWT_ACCESS_SECRET: 'x'.repeat(40),
  } as NodeJS.ProcessEnv;

  it('produção com mock/sem CORS/sem SMTP falha na subida', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/Configuração inválida/);
  });

  it('produção completa passa', () => {
    const problems = validateEnv({
      ...base,
      NODE_ENV: 'production',
      WEB_ORIGIN: 'https://loja.exemplo.com',
      COOKIE_SECURE: 'true',
      PAYMENT_PROVIDER: 'pagarme',
      PAGARME_SECRET_KEY: 'sk_test_x',
      STORAGE_PROVIDER: 'r2',
      SMTP_HOST: 'smtp.exemplo.com',
      ADMIN_2FA_REQUIRED: 'true',
    });
    expect(problems).toEqual([]);
  });

  it('desenvolvimento só avisa, não bloqueia', () => {
    expect(() => validateEnv({ NODE_ENV: 'development' })).not.toThrow();
  });
});
