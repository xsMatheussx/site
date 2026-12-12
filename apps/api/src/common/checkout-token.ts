import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Token opaco de posse do pedido, emitido só na criação do checkout.
 * É um HMAC do orderId com segredo do servidor: quem só conhece o
 * orderId (afiliado, produtor, admin) não consegue derivá-lo, e ele
 * não precisa ser armazenado no banco.
 */
function secret(): string {
  return (
    process.env.CHECKOUT_TOKEN_SECRET ||
    process.env.JWT_ACCESS_SECRET ||
    'tz-checkout-dev-secret'
  );
}

export function checkoutTokenFor(orderId: string): string {
  return createHmac('sha256', secret()).update(`checkout:${orderId}`).digest('hex');
}

export function isValidCheckoutToken(orderId: string, token: unknown): boolean {
  if (typeof token !== 'string' || token.length !== 64) return false;
  const expected = Buffer.from(checkoutTokenFor(orderId));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
