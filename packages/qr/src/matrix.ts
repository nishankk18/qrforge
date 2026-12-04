/**
 * QR module matrix (via qrcode-generator) and helpers that know where the QR function patterns are.
 */
import qrcode from 'qrcode-generator';

export type Ecc = 'L' | 'M' | 'Q' | 'H';
/** matrix[row][col] === true → dark module. */
export type QrMatrix = boolean[][];

/** Error thrown when the data does not fit into a version-40 QR code at the requested error correction. */
export class QrDataTooLongError extends Error {
  constructor(cause?: unknown) {
    super('The content is too long for a QR code (code length overflow). Shorten it or lower the error correction.', {
      cause,
    });
    this.name = 'QrDataTooLongError';
  }
}

/** UTF-8 encode, then map each byte to a char (qrcode-generator's default byte mode takes `charCode & 0xff`). */
function toByteString(data: string): string {
  const bytes = new TextEncoder().encode(data);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * QR module matrix for `data` (UTF-8, byte mode, automatic version and mask).
 * Throws `QrDataTooLongError` when the data does not fit (version 40) at the requested ECC level.
 */
export function getMatrix(data: string, ecc: Ecc): QrMatrix {
  const qr = qrcode(0, ecc);
  qr.addData(toByteString(data), 'Byte');
  try {
    qr.make();
  } catch (err) {
    throw new QrDataTooLongError(err);
  }
  const n = qr.getModuleCount();
  const matrix: QrMatrix = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = new Array(n);
    for (let c = 0; c < n; c++) row[c] = qr.isDark(r, c);
    matrix.push(row);
  }
  return matrix;
}

/** QR version (1–40) for a matrix of `size` modules per side. */
export function versionOf(size: number): number {
  return (size - 17) / 4;
}

/** Alignment pattern centre coordinates per version (ISO/IEC 18004 Annex E), index = version - 1. */
// prettier-ignore
const ALIGNMENT_POSITIONS: readonly (readonly number[])[] = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50], [6, 30, 54], [6, 32, 58], [6, 34, 62],
  [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82], [6, 30, 58, 86], [6, 34, 62, 90],
  [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106], [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114], [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126], [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142], [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154], [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170],
];

/**
 * Centres `[row, col]` of the 5×5 alignment patterns for a matrix of `size` modules (none for version 1).
 * Positions that would overlap a finder pattern are skipped, as in the standard.
 */
export function alignmentCenters(size: number): Array<[number, number]> {
  const pos = ALIGNMENT_POSITIONS[versionOf(size) - 1] ?? [];
  const out: Array<[number, number]> = [];
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      out.push([pos[i], pos[j]]);
    }
  }
  return out;
}

/** True when (row, col) is inside one of the three 7×7 finder patterns ("eyes"). */
export function isEyeModule(row: number, col: number, size: number): boolean {
  const inBox = (r0: number, c0: number) => row >= r0 && row < r0 + 7 && col >= c0 && col < c0 + 7;
  return inBox(0, 0) || inBox(0, size - 7) || inBox(size - 7, 0);
}

/**
 * True for modules that scanners rely on to find and orient the code and must never be cleared for a logo:
 * finder patterns + separators, timing lines, both copies of the format information, the version information
 * (v7+) and the bottom-right alignment pattern (the one decoders use for perspective correction).
 * Other alignment patterns may be covered by a logo — that is what error correction is for.
 */
export function isProtectedModule(row: number, col: number, size: number): boolean {
  const n = size;
  // finder + 1-module separator
  if ((row < 8 && col < 8) || (row < 8 && col >= n - 8) || (row >= n - 8 && col < 8)) return true;
  // timing patterns
  if (row === 6 || col === 6) return true;
  // format information (around the top-left finder, and split between the other two)
  if (row === 8 && (col < 9 || col >= n - 8)) return true;
  if (col === 8 && (row < 9 || row >= n - 8)) return true;
  const version = versionOf(n);
  // version information blocks (6×3) next to the top-right and bottom-left finders
  if (version >= 7) {
    if (row < 6 && col >= n - 11 && col < n - 8) return true;
    if (col < 6 && row >= n - 11 && row < n - 8) return true;
  }
  // bottom-right alignment pattern (5×5 centred on n-7)
  if (version >= 2 && Math.abs(row - (n - 7)) <= 2 && Math.abs(col - (n - 7)) <= 2) return true;
  return false;
}
