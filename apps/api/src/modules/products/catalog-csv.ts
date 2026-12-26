/**
 * Parser CSV mínimo (RFC 4180) para o import de catálogo:
 * aspas com escape "", CRLF/LF, BOM, delimitador vírgula ou
 * ponto-e-vírgula (Excel pt-BR) detectado pela linha de cabeçalho.
 * Sem dependência nova. Devolve linhas com o número físico da
 * linha no arquivo (cabeçalho = 1) para o relatório por linha.
 */

export type CatalogCsvRow = {
  /** Linha física no arquivo (1 = cabeçalho). */
  line: number;
  values: Record<string, string>;
};

export type CatalogCsv = {
  headers: string[];
  rows: CatalogCsvRow[];
};

function detectDelimiter(headerLine: string): ',' | ';' {
  let commas = 0;
  let semicolons = 0;
  let inQuotes = false;
  for (const ch of headerLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ',') commas += 1;
    else if (!inQuotes && ch === ';') semicolons += 1;
  }
  return semicolons > commas ? ';' : ',';
}

/** Quebra o texto em registros (arrays de células) com a linha inicial de cada um. */
function parseRecords(text: string, delimiter: string): { line: number; cells: string[] }[] {
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let recordHasContent = false;

  const endRecord = () => {
    cells.push(cell);
    cell = '';
    // Linha totalmente vazia não vira registro.
    if (recordHasContent || cells.some((c) => c.trim() !== '')) {
      records.push({ line: recordLine, cells });
    }
    cells = [];
    recordHasContent = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line += 1;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '') {
      inQuotes = true;
      recordHasContent = true;
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = '';
      recordHasContent = true;
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      endRecord();
      line += 1;
      recordLine = line;
    } else if (ch === '\n') {
      endRecord();
      line += 1;
      recordLine = line;
    } else {
      cell += ch;
      if (ch.trim() !== '') recordHasContent = true;
    }
  }
  if (inQuotes) {
    throw new Error(`CSV inválido: aspas não fechadas (registro iniciado na linha ${recordLine}).`);
  }
  if (cell !== '' || cells.length > 0) endRecord();
  return records;
}

export function parseCatalogCsv(raw: string): CatalogCsv {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  if (!text.trim()) throw new Error('CSV vazio.');
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] ?? '';
  const delimiter = detectDelimiter(firstLine);
  const records = parseRecords(text, delimiter);
  if (records.length === 0) throw new Error('CSV vazio.');

  const headers = records[0].cells.map((h) => h.trim());
  if (headers.some((h) => h === '')) {
    throw new Error('CSV inválido: cabeçalho com coluna sem nome.');
  }
  const seen = new Set<string>();
  for (const header of headers) {
    const key = header.toLowerCase();
    if (seen.has(key)) throw new Error(`CSV inválido: coluna duplicada "${header}".`);
    seen.add(key);
  }

  const rows: CatalogCsvRow[] = records.slice(1).map((record) => {
    if (record.cells.length > headers.length) {
      throw new Error(
        `CSV inválido: linha ${record.line} tem ${record.cells.length} colunas, cabeçalho tem ${headers.length}.`,
      );
    }
    const values: Record<string, string> = {};
    headers.forEach((header, index) => {
      values[header] = (record.cells[index] ?? '').trim();
    });
    return { line: record.line, values };
  });

  return { headers, rows };
}
