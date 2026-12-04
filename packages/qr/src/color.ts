/**
 * Colour helpers: hex parsing/normalisation and WCAG luminance/contrast.
 * Pure functions, no DOM.
 */

const HEX_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Normalises a hex colour to `#RRGGBB` (upper case). Returns `fallback` for anything that is not a 3- or 6-digit
 * hex colour — this also guarantees the value is safe to place inside an SVG attribute.
 */
export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const m = HEX_RE.exec(value.trim());
  if (!m) return fallback;
  let h = m[1];
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  return `#${h.toUpperCase()}`;
}

/** `[r, g, b]` in 0–1. Invalid input is treated as black. */
export function hexToRgb01(hex: string): [number, number, number] {
  const norm = normalizeHex(hex, '#000000');
  const v = Number.parseInt(norm.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

/** WCAG relative luminance of a hex colour (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb01(hex).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two hex colours (1–21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
