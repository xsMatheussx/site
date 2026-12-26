import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { GamePlatform } from '@prisma/client';

/**
 * Criptografia das keys de jogos em repouso.
 *
 * A key em claro nunca é gravada no banco nem vai para log/resposta
 * (exceto o reveal do comprador dono). Guardamos:
 * - keyCiphertext: AES-256-GCM com chave derivada de KEY_ENCRYPTION_KEY
 *   (env obrigatória e forte em produção — ver env.validation).
 * - keyHash: HMAC-SHA256 da key normalizada, para dedupe de estoque
 *   sem guardar o valor (hash simples permitiria testar palpites).
 * - keyLast4: só o rabo, para exibição mascarada.
 *
 * Trocar KEY_ENCRYPTION_KEY depois de importar keys torna o estoque
 * ilegível: trate como segredo estável, igual ao TOTP_ENCRYPTION_KEY.
 * Para trocar de propósito existe rotação assistida (re-cifra o
 * estoque e recalcula o keyHash, que depende da mesma chave):
 * ver KEY_ROTATION.md na raiz do repo e common/key-rotation.ts.
 *
 * As variantes *With(material, ...) recebem o material da chave
 * explicitamente e são a base da rotação/testes; as funções sem
 * sufixo usam o material do ambiente, como sempre.
 */

function keyMaterial(): string {
  const material =
    process.env.KEY_ENCRYPTION_KEY ||
    process.env.JWT_ACCESS_SECRET ||
    'tz-store-dev-only';
  return material;
}

function encryptionKeyFrom(material: string): Buffer {
  return createHash('sha256').update(`tz-game-key:${material}`).digest();
}


/** Normalização canônica: Steam/Microsoft tratam key sem caixa/espaço. */
export function normalizeGameKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

/**
 * Validação frouxa de formato por plataforma: barra lixo óbvio sem
 * rejeitar formatos legítimos menos comuns.
 * - Steam: grupos de 5 alfanuméricos separados por hífen (3 a 5 grupos),
 *   ou sequência alfanumérica longa.
 * - Microsoft PC: 25 caracteres em 5 grupos de 5 (XXXXX-...-XXXXX).
 */
export function isPlausibleGameKey(platform: GamePlatform, normalized: string): boolean {
  if (!normalized || normalized.length < 10 || normalized.length > 64) return false;
  if (!/^[A-Z0-9-]+$/.test(normalized)) return false;
  if (platform === GamePlatform.MICROSOFT_PC) {
    return /^[A-Z0-9]{5}(-[A-Z0-9]{5}){4}$/.test(normalized);
  }
  return (
    /^[A-Z0-9]{4,6}(-[A-Z0-9]{4,6}){2,4}$/.test(normalized) ||
    /^[A-Z0-9]{15,40}$/.test(normalized)
  );
}

/**
 * keyHash depende do material de KEY_ENCRYPTION_KEY (HMAC com a
 * chave derivada): numa rotação ele precisa ser recalculado junto
 * com o ciphertext, senão o dedupe de estoque quebra.
 */
export function hashGameKeyWith(material: string, normalized: string): string {
  return createHmac('sha256', encryptionKeyFrom(material)).update(normalized).digest('hex');
}

export function hashGameKey(normalized: string): string {
  return hashGameKeyWith(keyMaterial(), normalized);
}

export function encryptGameKeyWith(material: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKeyFrom(material), iv);
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join(':');
}

export function encryptGameKey(normalized: string): string {
  return encryptGameKeyWith(keyMaterial(), normalized);
}

export function decryptGameKeyWith(material: string, stored: string): string | null {
  try {
    const [version, iv, tag, data] = String(stored ?? '').split(':');
    if (version !== 'v1' || !iv || !tag || !data) return null;
    const decipher = createDecipheriv('aes-256-gcm', encryptionKeyFrom(material), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

export function decryptGameKey(stored: string): string | null {
  return decryptGameKeyWith(keyMaterial(), stored);
}

/** Exibição mascarada: só os últimos 4 caracteres. */
export function maskGameKey(last4: string): string {
  return `••••-••••-••••-${last4}`;
}

export function platformLabel(platform: GamePlatform): string {
  return platform === GamePlatform.MICROSOFT_PC ? 'Key Microsoft · PC' : 'Key Steam · PC';
}

export function activationInstructions(platform: GamePlatform): string {
  return platform === GamePlatform.MICROSOFT_PC
    ? 'Ative em minecraft.net/redeem com a sua conta Microsoft. Esta é uma key Microsoft para PC, não é uma key Steam.'
    : 'Ative na Steam: menu Jogos > Ativar um produto na Steam e cole a key.';
}
