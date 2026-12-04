/**
 * A tiny vector-path model shared by the SVG and EPS writers, so both formats draw exactly the same shapes.
 *
 * Coordinates are "screen style" (x right, y down). Arcs are circular and described by centre, radius and start/end
 * angles in degrees, measured from +x towards +y (i.e. clockwise on screen). An arc with a1 > a0 turns clockwise on
 * screen. The arc's start point must equal the current point (shape builders guarantee this).
 *
 * The EPS writer flips the page (`0 H translate 1 -1 scale`) so the same numbers can be used there: in a y-down user
 * space PostScript's `arc` (increasing angles) turns clockwise on the page as well.
 */

export type Seg =
  | { t: 'M'; x: number; y: number }
  | { t: 'L'; x: number; y: number }
  | { t: 'A'; cx: number; cy: number; r: number; a0: number; a1: number }
  | { t: 'Z' };

/** Fixed-point precision used when writing numbers (1/1000 of a unit). */
const SCALE = 1000;

function fixed(v: number): number {
  const i = Math.round(v * SCALE);
  return i === 0 ? 0 : i; // normalise -0
}

/** Formats a fixed-point integer compactly: 1500 → "1.5", 500 → ".5", -250 → "-.25", 3000 → "3". */
function fmtFixed(i: number): string {
  if (i === 0) return '0';
  const neg = i < 0;
  const a = Math.abs(i);
  const int = Math.floor(a / SCALE);
  const frac = a % SCALE;
  let s = int === 0 ? '' : String(int);
  if (frac) s += `.${String(frac).padStart(3, '0').replace(/0+$/, '')}`;
  return neg ? `-${s}` : s;
}

/** Compact decimal (≤ 3 decimals, no trailing zeros, leading zero dropped). Deterministic. */
export function num(v: number): string {
  return fmtFixed(fixed(v));
}

/** Like `num` but keeps a leading zero (for XML attributes read by humans / picky tools). */
export function attrNum(v: number, decimals = 3): string {
  const p = 10 ** decimals;
  const r = Math.round(v * p) / p;
  const s = (r === 0 ? 0 : r).toFixed(decimals).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** Numbers joined for an SVG path: spaces only where needed (a minus sign already separates). */
function joinNums(values: number[]): string {
  let out = '';
  for (const v of values) {
    const s = fmtFixed(v);
    if (out && s[0] !== '-') out += ' ';
    out += s;
  }
  return out;
}

/** cos/sin in degrees, exact for multiples of 90° (keeps arc end points on the fixed-point grid). */
function cosd(deg: number): number {
  const m = ((deg % 360) + 360) % 360;
  if (m === 0) return 1;
  if (m === 90 || m === 270) return 0;
  if (m === 180) return -1;
  return Math.cos((deg * Math.PI) / 180);
}
function sind(deg: number): number {
  return cosd(deg - 90);
}

/** End point of an arc segment. */
export function arcEnd(s: Extract<Seg, { t: 'A' }>): { x: number; y: number } {
  return { x: s.cx + s.r * cosd(s.a1), y: s.cy + s.r * sind(s.a1) };
}

/**
 * Serialises segments into a compact SVG path `d` string (absolute moves, relative h/v/l/a).
 * Relative deltas are computed on the fixed-point grid, so there is no cumulative drift.
 */
export function toSvgPath(segs: readonly Seg[]): string {
  const out: string[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    switch (s.t) {
      case 'M': {
        const x = fixed(s.x);
        const y = fixed(s.y);
        out.push(`M${joinNums([x, y])}`);
        cx = sx = x;
        cy = sy = y;
        break;
      }
      case 'L': {
        const x = fixed(s.x);
        const y = fixed(s.y);
        const dx = x - cx;
        const dy = y - cy;
        if (dx === 0 && dy === 0) break;
        // A final line back to the subpath start is implied by the following close.
        const next = segs[i + 1];
        if (next && next.t === 'Z' && x === sx && y === sy) break;
        if (dy === 0) out.push(`h${fmtFixed(dx)}`);
        else if (dx === 0) out.push(`v${fmtFixed(dy)}`);
        else out.push(`l${joinNums([dx, dy])}`);
        cx = x;
        cy = y;
        break;
      }
      case 'A': {
        const end = arcEnd(s);
        const x = fixed(end.x);
        const y = fixed(end.y);
        const r = fmtFixed(fixed(s.r));
        const large = Math.abs(s.a1 - s.a0) > 180 ? 1 : 0;
        const sweep = s.a1 > s.a0 ? 1 : 0;
        const delta = joinNums([x - cx, y - cy]);
        out.push(`a${r} ${r} 0 ${large} ${sweep}${delta[0] === '-' ? '' : ' '}${delta}`);
        cx = x;
        cy = y;
        break;
      }
      case 'Z':
        out.push('z');
        cx = sx;
        cy = sy;
        break;
    }
  }
  return out.join('');
}

/**
 * Serialises segments as PostScript using the short procedures defined in the EPS prolog
 * (`m` moveto, `l` lineto, `a` arc, `an` arcn, `z` closepath). One subpath per line.
 */
export function toPsPath(segs: readonly Seg[]): string {
  const lines: string[] = [];
  let line: string[] = [];
  // Current point and subpath start on the fixed-point grid, to drop zero-length and closing lines.
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    switch (s.t) {
      case 'M':
        if (line.length) lines.push(line.join(' '));
        cx = sx = fixed(s.x);
        cy = sy = fixed(s.y);
        line = [`${fmtFixed(cx)} ${fmtFixed(cy)} m`];
        break;
      case 'L': {
        const x = fixed(s.x);
        const y = fixed(s.y);
        const next = segs[i + 1];
        if ((x === cx && y === cy) || (next && next.t === 'Z' && x === sx && y === sy)) break;
        line.push(`${fmtFixed(x)} ${fmtFixed(y)} l`);
        cx = x;
        cy = y;
        break;
      }
      case 'A': {
        line.push(`${num(s.cx)} ${num(s.cy)} ${num(s.r)} ${num(s.a0)} ${num(s.a1)} ${s.a1 > s.a0 ? 'a' : 'an'}`);
        const end = arcEnd(s);
        cx = fixed(end.x);
        cy = fixed(end.y);
        break;
      }
      case 'Z':
        line.push('z');
        cx = sx;
        cy = sy;
        break;
    }
  }
  if (line.length) lines.push(line.join(' '));
  return lines.join('\n');
}
