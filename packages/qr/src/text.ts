/**
 * Caption text helpers: cleaning, width estimation (no font files available at render time), XML and PostScript
 * string escaping.
 */

/**
 * Helvetica-Bold advance widths (1/1000 em) for ASCII 32–126, from the Adobe AFM. Arial Bold is metric-compatible,
 * and the brand fonts are close enough once a safety margin is applied (see FONT_SAFETY in layout.ts).
 */
// prettier-ignore
const HELVETICA_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 278, 333, 333, 389, 584, 278, 333, 278, 278, // space ! " # $ % & ' ( ) * + , - . /
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, // 0-9 : ; < = > ?
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, // @ A-O
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, // P-Z [ \ ] ^ _
  278, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, // ` a-o
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,      // p-z { | } ~
];

/** True for East Asian wide characters and emoji (roughly one em wide). */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Estimated advance width of one character in em (bold sans). */
export function charWidthEm(ch: string): number {
  const cp = ch.codePointAt(0) ?? 32;
  if (cp >= 32 && cp <= 126) return HELVETICA_BOLD[cp - 32] / 1000;
  if (isWide(cp)) return 1;
  // Accented Latin letters: use the base letter.
  const base = ch.normalize('NFD').charAt(0);
  const bcp = base.charCodeAt(0);
  if (base !== ch.charAt(0) && bcp >= 32 && bcp <= 126) return HELVETICA_BOLD[bcp - 32] / 1000;
  return 0.62;
}

/** Estimated width of `text` in em, without letter spacing. */
export function textWidthEm(text: string): number {
  let w = 0;
  for (const ch of text) w += charWidthEm(ch);
  return w;
}

/** Number of user-perceived characters (code points) — used for letter spacing. */
export function charCount(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/**
 * Makes caption text safe to render on one line: drops control characters and lone surrogates (both are invalid in
 * XML), turns any whitespace run into one space and trims.
 */
export function cleanCaption(text: unknown): string {
  if (typeof text !== 'string') return '';
  return (
    text
      // eslint-disable-next-line no-control-regex -- removing control characters is the point
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F￾￿]/g, '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** Escapes text for XML content and attribute values. */
export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * PostScript string literal for ISO Latin-1 encoded fonts. Characters outside Latin-1 become "?" (Helvetica has no
 * glyphs for them); non-ASCII Latin-1 characters use octal escapes so the EPS stays 7-bit clean.
 */
export function toPsString(text: string): { literal: string; length: number } {
  let out = '';
  let length = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 63;
    length++;
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (cp >= 32 && cp <= 126) out += ch;
    else if (cp >= 160 && cp <= 255) out += `\\${cp.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return { literal: `(${out})`, length };
}
