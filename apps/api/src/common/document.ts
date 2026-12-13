/**
 * CPF/CNPJ: validação dos dígitos verificadores, normalização
 * (guardamos só os dígitos) e máscara para exibição.
 * Documento completo nunca vai para resposta pública; onde a tela
 * precisa mostrar, use maskDocument().
 */

export type DocumentType = 'CPF' | 'CNPJ';

export function onlyDigits(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

function allSameDigit(digits: string): boolean {
  return /^(\d)\1+$/.test(digits);
}

export function isValidCpf(value: unknown): boolean {
  const cpf = onlyDigits(value);
  if (cpf.length !== 11 || allSameDigit(cpf)) return false;
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(cpf[i]) * (size + 1 - i);
    const check = ((sum * 10) % 11) % 10;
    if (check !== Number(cpf[size])) return false;
  }
  return true;
}

export function isValidCnpj(value: unknown): boolean {
  const cnpj = onlyDigits(value);
  if (cnpj.length !== 14 || allSameDigit(cnpj)) return false;
  const weights = [
    [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
  ];
  for (let round = 0; round < 2; round++) {
    let sum = 0;
    for (let i = 0; i < weights[round].length; i++) {
      sum += Number(cnpj[i]) * weights[round][i];
    }
    const rest = sum % 11;
    const check = rest < 2 ? 0 : 11 - rest;
    if (check !== Number(cnpj[12 + round])) return false;
  }
  return true;
}

export type ParsedDocument = { digits: string; type: DocumentType };

/** Devolve o documento normalizado ou null se inválido/ausente. */
export function parseDocument(value: unknown): ParsedDocument | null {
  const digits = onlyDigits(value);
  if (digits.length === 11 && isValidCpf(digits)) return { digits, type: 'CPF' };
  if (digits.length === 14 && isValidCnpj(digits)) return { digits, type: 'CNPJ' };
  return null;
}

export const INVALID_DOCUMENT_MESSAGE =
  'Informe um CPF ou CNPJ válido para continuar.';

/** Máscara parcial: mostra só o suficiente para a pessoa reconhecer. */
export function maskDocument(value: unknown): string | null {
  const digits = onlyDigits(value);
  if (digits.length === 11) return `***.***.${digits.slice(6, 9)}-${digits.slice(9)}`;
  if (digits.length === 14) {
    return `**.***.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  return null;
}

export function formatDocument(value: unknown): string | null {
  const digits = onlyDigits(value);
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
  }
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
  }
  return null;
}
