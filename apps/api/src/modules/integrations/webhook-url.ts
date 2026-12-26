import { BadRequestException } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * Guarda anti-SSRF dos webhooks de saída.
 *
 * - Só http/https, sem credencial embutida na URL.
 * - Em produção, só https e nenhum destino privado/loopback/
 *   link-local/reservado (inclui o metadata 169.254.169.254).
 * - Loopback (localhost/127.0.0.0/8/::1) só é aceito com
 *   NODE_ENV=test|development, para stub local em teste; as demais
 *   faixas privadas continuam barradas em qualquer ambiente.
 * - Hostname é resolvido (todos os A/AAAA) e cada IP é conferido,
 *   na criação/edição e de novo antes de cada entrega. Resta a
 *   janela clássica de DNS rebinding entre resolução e conexão;
 *   redirects não são seguidos (3xx conta como falha da entrega),
 *   o que fecha o desvio mais simples.
 */

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split('.').map((part) => Number(part));
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null;
}

export function isLoopbackIp(ip: string): boolean {
  const v4 = ipv4Parts(ip);
  if (v4) return v4[0] === 127;
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === '::1' || normalized === '0:0:0:0:0:0:0:1';
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const v4 = ipv4Parts(ip);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 0 || // "esta rede"
      a === 10 || // privada
      a === 127 || // loopback
      (a === 169 && b === 254) || // link-local / metadata de nuvem
      (a === 172 && b >= 16 && b <= 31) || // privada
      (a === 192 && b === 168) || // privada
      (a === 100 && b >= 64 && b <= 127) || // CGNAT
      (a === 192 && b === 0) || // IETF special registry
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      a >= 224 // multicast/reservado
    );
  }
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
      normalized.startsWith('fea') || normalized.startsWith('feb')) return true; // fe80::/10
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7
  if (normalized.startsWith('ff')) return true; // multicast
  // IPv4 mapeado em IPv6 (::ffff:127.0.0.1) cai na regra do IPv4.
  const mapped = normalized.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateOrReservedIp(mapped[1]);
  return false;
}

export function loopbackAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'test' || env.NODE_ENV === 'development';
}

/**
 * Valida a URL do endpoint e devolve a forma normalizada.
 * Lança BadRequestException com o motivo (uso em CRUD) — na entrega,
 * o serviço captura e registra como falha sem vazar detalhe interno.
 */
export async function assertWebhookUrlAllowed(rawUrl: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new BadRequestException('URL de webhook inválida.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BadRequestException('URL de webhook precisa ser http ou https.');
  }
  if (url.username || url.password) {
    throw new BadRequestException('URL de webhook não pode conter credenciais.');
  }
  const production = process.env.NODE_ENV === 'production';
  if (production && url.protocol !== 'https:') {
    throw new BadRequestException('Em produção, webhook só aceita https.');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLocalhostName = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (isLocalhostName || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    if (isLocalhostName && loopbackAllowed()) return url.toString();
    throw new BadRequestException('URL de webhook aponta para destino interno.');
  }

  const literal = isIP(hostname);
  const addresses = literal
    ? [hostname]
    : await lookup(hostname, { all: true, verbatim: true })
        .then((rows) => rows.map((row) => row.address))
        .catch(() => {
          throw new BadRequestException('Não foi possível resolver o host da URL de webhook.');
        });
  if (!addresses.length) {
    throw new BadRequestException('Não foi possível resolver o host da URL de webhook.');
  }
  for (const address of addresses) {
    if (isLoopbackIp(address) && loopbackAllowed()) continue;
    if (isPrivateOrReservedIp(address)) {
      throw new BadRequestException('URL de webhook aponta para destino interno.');
    }
  }
  return url.toString();
}
