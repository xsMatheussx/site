import { parseDocument } from './document';

/**
 * Dados obrigatórios para produtor/afiliado sacar (decisão do dono,
 * 2026-12-13): documento válido, nome completo ou razão social,
 * data de nascimento (pessoa física), endereço completo e chave
 * Pix de recebimento. Sem tudo preenchido, o saque é bloqueado com
 * a lista do que falta, em português simples.
 *
 * Os dados ficam no Profile. Documento completo e endereço nunca
 * vão para resposta pública; o próprio dono vê mascarado, e o admin
 * vê só o necessário para pagar (chave Pix + documento mascarado).
 */

export type PayoutProfile = {
  legalName?: string | null;
  name?: string | null;
  document?: string | null;
  birthDate?: Date | string | null;
  zipCode?: string | null;
  street?: string | null;
  addressNumber?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  pixKey?: string | null;
};

export type MissingPayoutField = { field: string; label: string };

const LABELS: Record<string, string> = {
  legalName: 'nome completo ou razão social',
  document: 'CPF ou CNPJ válido',
  birthDate: 'data de nascimento',
  zipCode: 'CEP',
  street: 'rua/avenida',
  addressNumber: 'número do endereço',
  neighborhood: 'bairro',
  city: 'cidade',
  state: 'UF',
  pixKey: 'chave Pix para receber',
};

function filled(value: unknown, min = 1): boolean {
  return typeof value === 'string' && value.trim().length >= min;
}

export function missingPayoutData(
  profile: PayoutProfile | null | undefined,
  fallbackPixKey?: string | null,
): MissingPayoutField[] {
  const p: PayoutProfile = profile ?? {};
  const missing: MissingPayoutField[] = [];
  const add = (field: string) => missing.push({ field, label: LABELS[field] });

  if (!filled(p.legalName, 3) && !filled(p.name, 3)) add('legalName');
  const document = parseDocument(p.document);
  if (!document) add('document');
  // Nascimento só é exigido de pessoa física (CPF).
  if (document?.type === 'CPF' && !p.birthDate) add('birthDate');
  if (!filled(p.zipCode) || String(p.zipCode).replace(/\D/g, '').length !== 8) add('zipCode');
  if (!filled(p.street, 3)) add('street');
  if (!filled(p.addressNumber)) add('addressNumber');
  if (!filled(p.neighborhood, 2)) add('neighborhood');
  if (!filled(p.city, 2)) add('city');
  if (!filled(p.state) || String(p.state).trim().length !== 2) add('state');
  if (!filled(p.pixKey, 3) && !filled(fallbackPixKey, 3)) add('pixKey');
  return missing;
}

export function payoutDataComplete(
  profile: PayoutProfile | null | undefined,
  fallbackPixKey?: string | null,
): boolean {
  return missingPayoutData(profile, fallbackPixKey).length === 0;
}

export function missingPayoutDataMessage(missing: MissingPayoutField[]): string {
  const labels = missing.map((m) => m.label).join(', ');
  return `Antes de sacar, complete seus dados de recebimento: falta ${labels}.`;
}
