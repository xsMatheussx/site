/** CSV simples e seguro: escapa aspas/vírgulas/quebras e neutraliza
 *  fórmulas de planilha (células começando com = + - @). */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r;]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvHeaderLine(headers: string[]): string {
  // BOM p/ Excel pt-BR reconhecer UTF-8.
  return '\uFEFF' + headers.map(csvCell).join(',') + '\r\n';
}

export function csvRowLine(row: unknown[]): string {
  return row.map(csvCell).join(',') + '\r\n';
}

export function toCsv(headers: string[], rows: unknown[][]): string {
  return csvHeaderLine(headers) + rows.map(csvRowLine).join('');
}

/** Centavos -> "123.45" (decimal p/ planilha somar). */
export function centsToDecimal(cents: number): string {
  return (cents / 100).toFixed(2);
}
