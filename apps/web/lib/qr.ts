/**
 * Encoder QR mínimo, gerado 100% localmente (sem serviço externo e sem
 * dependência nova): modo byte, correção de erro nível M, versões 1-10.
 * Suficiente para a URL otpauth:// do 2FA TOTP. A chave manual continua
 * disponível na tela para quem preferir digitar.
 */

// [total de codewords, EC por bloco, [[blocos, data codewords por bloco], ...]]
const EC_TABLE_M: Array<[number, number, Array<[number, number]>]> = [
  [26, 10, [[1, 16]]],
  [44, 16, [[1, 28]]],
  [70, 26, [[1, 44]]],
  [100, 18, [[2, 32]]],
  [134, 24, [[2, 43]]],
  [172, 16, [[4, 27]]],
  [196, 18, [[4, 31]]],
  [242, 22, [[2, 38], [2, 39]]],
  [292, 22, [[3, 36], [2, 37]]],
  [346, 26, [[4, 43], [1, 44]]],
];

const ALIGNMENT: number[][] = [
  [], [6, 18], [6, 22], [6, 26], [6, 30],
  [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0];

// Tabelas GF(256) com polinômio primitivo 0x11D.
const GF_EXP = new Array<number>(512);
const GF_LOG = new Array<number>(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function reedSolomonDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] ^= gfMul(coef, factor);
    });
  }
  return result;
}

function dataCapacityBits(version: number): number {
  const [, , groups] = EC_TABLE_M[version - 1];
  return groups.reduce((sum, [count, each]) => sum + count * each, 0) * 8;
}

function encodeDataCodewords(bytes: Uint8Array, version: number): number[] {
  const capacity = dataCapacityBits(version);
  const bits: number[] = [];
  const append = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  append(0b0100, 4); // modo byte
  append(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacity - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) append(pad, 8);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    codewords.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  }
  return codewords;
}

function interleaveWithEc(data: number[], version: number): number[] {
  const [, ecPerBlock, groups] = EC_TABLE_M[version - 1];
  const divisor = reedSolomonDivisor(ecPerBlock);
  const blocks: number[][] = [];
  let offset = 0;
  for (const [count, each] of groups) {
    for (let i = 0; i < count; i++) {
      const block = data.slice(offset, offset + each);
      offset += each;
      blocks.push([...block, ...reedSolomonRemainder(block, divisor)]);
    }
  }
  const result: number[] = [];
  const maxDataLength = Math.max(...groups.map(([, each]) => each));
  for (let i = 0; i < maxDataLength; i++) {
    for (const block of blocks) {
      if (i < block.length - ecPerBlock) result.push(block[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of blocks) result.push(block[block.length - ecPerBlock + i]);
  }
  return result;
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

/** Matriz do QR (true = módulo escuro), sem a margem branca. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  for (let v = 1; v <= 10; v++) {
    if (4 + (v <= 9 ? 8 : 16) + bytes.length * 8 <= dataCapacityBits(v)) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error("Texto longo demais para o QR local.");

  const size = version * 4 + 17;
  const modules: Array<Array<boolean | null>> = Array.from({ length: size }, () =>
    new Array<boolean | null>(size).fill(null),
  );
  const isFunction: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const set = (x: number, y: number, dark: boolean) => {
    if (x >= 0 && x < size && y >= 0 && y < size) {
      modules[y][x] = dark;
      isFunction[y][x] = true;
    }
  };

  const finder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, dist !== 2 && dist !== 4);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);

  for (let i = 0; i < size; i++) {
    if (modules[6][i] === null) set(i, 6, i % 2 === 0);
    if (modules[i][6] === null) set(6, i, i % 2 === 0);
  }

  const centers = ALIGNMENT[version - 1];
  for (const cy of centers) {
    for (const cx of centers) {
      const nearFinder =
        (cx === centers[0] && cy === centers[0]) ||
        (cx === centers[0] && cy === centers[centers.length - 1]) ||
        (cx === centers[centers.length - 1] && cy === centers[0]);
      if (nearFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Reserva áreas de formato (preenchidas no fim).
  for (let i = 0; i <= 5; i++) set(8, i, false);
  set(8, 7, false);
  set(8, 8, false);
  set(7, 8, false);
  for (let i = 9; i < 15; i++) set(14 - i, 8, false);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, false);
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, false);
  set(8, size - 8, true); // módulo escuro fixo
  if (version >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        set(size - 11 + j, i, false);
        set(i, size - 11 + j, false);
      }
    }
  }

  // Dados em zigue-zague, pulando a coluna 6.
  const codewords = interleaveWithEc(encodeDataCodewords(bytes, version), version);
  const bits: number[] = [];
  for (const cw of codewords) for (let i = 7; i >= 0; i--) bits.push((cw >>> i) & 1);
  for (let i = 0; i < REMAINDER_BITS[version - 1]; i++) bits.push(0);

  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? size - 1 - vertical : vertical;
        if (modules[y][x] === null) {
          modules[y][x] = bitIndex < bits.length ? bits[bitIndex++] === 1 : false;
        }
      }
    }
  }

  const penalty = (grid: boolean[][]): number => {
    let score = 0;
    const lines: boolean[][] = [...grid];
    for (let x = 0; x < size; x++) lines.push(grid.map((row) => row[x]));
    for (const line of lines) {
      let runColor = line[0];
      let runLength = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && line[i] === runColor) {
          runLength++;
        } else {
          if (runLength >= 5) score += 3 + (runLength - 5);
          runColor = line[i];
          runLength = 1;
        }
      }
    }
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const c = grid[y][x];
        if (c === grid[y][x + 1] && c === grid[y + 1][x] && c === grid[y + 1][x + 1]) score += 3;
      }
    }
    const dark = grid.flat().filter(Boolean).length;
    score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    return score;
  };

  const base = modules.map((row) => row.map((cell) => cell === true));
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row) => [...row]);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!isFunction[y][x] && maskBit(mask, x, y)) candidate[y][x] = !candidate[y][x];
      }
    }
    const score = penalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  // Informação de formato (nível M = 00) com BCH.
  const formatData = bestMask;
  let formatRemainder = formatData;
  for (let i = 0; i < 10; i++) {
    formatRemainder = (formatRemainder << 1) ^ (((formatRemainder >>> 9) & 1) * 0x537);
  }
  const formatBits = ((formatData << 10) | (formatRemainder & 0x3ff)) ^ 0x5412;
  const getBit = (value: number, index: number) => ((value >>> index) & 1) === 1;
  for (let i = 0; i <= 5; i++) bestGrid[i][8] = getBit(formatBits, i);
  bestGrid[7][8] = getBit(formatBits, 6);
  bestGrid[8][8] = getBit(formatBits, 7);
  bestGrid[8][7] = getBit(formatBits, 8);
  for (let i = 9; i < 15; i++) bestGrid[8][14 - i] = getBit(formatBits, i);
  for (let i = 0; i < 8; i++) bestGrid[8][size - 1 - i] = getBit(formatBits, i);
  for (let i = 8; i < 15; i++) bestGrid[size - 15 + i][8] = getBit(formatBits, i);
  bestGrid[size - 8][8] = true;

  if (version >= 7) {
    let versionRemainder = version;
    for (let i = 0; i < 12; i++) {
      versionRemainder = (versionRemainder << 1) ^ (((versionRemainder >>> 11) & 1) * 0x1f25);
    }
    const versionBits = (version << 12) | (versionRemainder & 0xfff);
    for (let i = 0; i < 18; i++) {
      const bit = getBit(versionBits, i);
      bestGrid[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
      bestGrid[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
    }
  }

  return bestGrid;
}
