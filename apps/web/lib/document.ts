/** CPF/CNPJ no front: máscara enquanto digita e validação igual à da API. */

export function onlyDigits(value: string): string {
  return value.replace(/\D/g, "");
}

export function maskDocumentInput(value: string): string {
  const digits = onlyDigits(value).slice(0, 14);
  if (digits.length <= 11) {
    return digits
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d)/, "$1.$2")
      .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
  }
  return digits
    .replace(/(\d{2})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1/$2")
    .replace(/(\d{4})(\d{1,2})$/, "$1-$2");
}

function allSameDigit(digits: string): boolean {
  return /^(\d)\1+$/.test(digits);
}

export function isValidDocument(value: string): boolean {
  const digits = onlyDigits(value);
  if (allSameDigit(digits)) return false;
  if (digits.length === 11) {
    for (const size of [9, 10]) {
      let sum = 0;
      for (let i = 0; i < size; i++) sum += Number(digits[i]) * (size + 1 - i);
      if (((sum * 10) % 11) % 10 !== Number(digits[size])) return false;
    }
    return true;
  }
  if (digits.length === 14) {
    const weights = [
      [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
      [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2],
    ];
    for (let round = 0; round < 2; round++) {
      let sum = 0;
      for (let i = 0; i < weights[round].length; i++) {
        sum += Number(digits[i]) * weights[round][i];
      }
      const rest = sum % 11;
      if ((rest < 2 ? 0 : 11 - rest) !== Number(digits[12 + round])) return false;
    }
    return true;
  }
  return false;
}
