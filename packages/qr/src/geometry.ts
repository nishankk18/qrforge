/**
 * Shape builders. Module shapes are produced in "module space": the top-left data module is at (0, 0) and every
 * module is 1×1. Writers place module space on the page with a translate + uniform scale.
 */
import type { DotStyle, EyeDotStyle, EyeFrameStyle } from '@qrforge/shared/design';
import type { Seg } from './path';

/** How one corner of a rectangle is drawn. `size` is the radius (round) or leg length (cut). */
export type Corner = { kind: 'none' } | { kind: 'round'; size: number } | { kind: 'cut'; size: number };

const NONE: Corner = { kind: 'none' };
const round = (size: number): Corner => (size > 0 ? { kind: 'round', size } : NONE);
const cut = (size: number): Corner => (size > 0 ? { kind: 'cut', size } : NONE);
const cs = (c: Corner) => (c.kind === 'none' ? 0 : c.size);

/**
 * Closed rectangle subpath, clockwise on screen, with individually shaped corners.
 * Callers must keep the corner sizes on each edge ≤ that edge's length.
 */
export function rectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  tl: Corner = NONE,
  tr: Corner = NONE,
  br: Corner = NONE,
  bl: Corner = NONE,
): Seg[] {
  const segs: Seg[] = [{ t: 'M', x: x + cs(tl), y }];
  // top edge → top-right corner
  segs.push({ t: 'L', x: x + w - cs(tr), y });
  if (tr.kind === 'round') segs.push({ t: 'A', cx: x + w - tr.size, cy: y + tr.size, r: tr.size, a0: -90, a1: 0 });
  else if (tr.kind === 'cut') segs.push({ t: 'L', x: x + w, y: y + tr.size });
  // right edge → bottom-right corner
  segs.push({ t: 'L', x: x + w, y: y + h - cs(br) });
  if (br.kind === 'round')
    segs.push({ t: 'A', cx: x + w - br.size, cy: y + h - br.size, r: br.size, a0: 0, a1: 90 });
  else if (br.kind === 'cut') segs.push({ t: 'L', x: x + w - br.size, y: y + h });
  // bottom edge → bottom-left corner
  segs.push({ t: 'L', x: x + cs(bl), y: y + h });
  if (bl.kind === 'round') segs.push({ t: 'A', cx: x + bl.size, cy: y + h - bl.size, r: bl.size, a0: 90, a1: 180 });
  else if (bl.kind === 'cut') segs.push({ t: 'L', x, y: y + h - bl.size });
  // left edge → top-left corner
  segs.push({ t: 'L', x, y: y + cs(tl) });
  if (tl.kind === 'round') segs.push({ t: 'A', cx: x + tl.size, cy: y + tl.size, r: tl.size, a0: 180, a1: 270 });
  else if (tl.kind === 'cut') segs.push({ t: 'L', x: x + tl.size, y });
  segs.push({ t: 'Z' });
  return segs;
}

/** Rectangle with the same rounded radius on every corner (radius is clamped to half the shorter side). */
export function roundedRectPath(x: number, y: number, w: number, h: number, radius: number): Seg[] {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const c = round(r);
  return rectPath(x, y, w, h, c, c, c, c);
}

/** Full circle as two half arcs (SVG arcs cannot describe 360° in one segment). */
export function circlePath(cx: number, cy: number, r: number): Seg[] {
  return [
    { t: 'M', x: cx - r, y: cy },
    { t: 'A', cx, cy, r, a0: 180, a1: 360 },
    { t: 'A', cx, cy, r, a0: 0, a1: 180 },
    { t: 'Z' },
  ];
}

/** Radius of a module drawn as a dot (a little under 0.5 so neighbouring dots read as separate dots). */
export const DOT_RADIUS = 0.45;
/** Leg length of the diagonal cut used by the "classy" style. */
export const CLASSY_CUT = 0.5;

/**
 * Data-module shapes for one dot style.
 *
 * `isDark(r, c)` must return true only for modules drawn by this path (callers exclude eyes and the logo hole) and
 * false outside the matrix. Every style except "dots" is emitted as horizontal runs, so a row of adjacent modules
 * becomes one subpath — this keeps the SVG small. Corner rules follow qr-code-styling's neighbour logic
 * (4-neighbourhood): a corner is shaped only when both edges that meet there have no dark neighbour.
 *  - rounded: shaped corners get radius 0.5 (isolated module → circle, line end → half circle).
 *  - extra-rounded: like rounded, but a module with exactly one shaped corner gets radius 1 (a quarter disc).
 *  - classy: only the top-left and bottom-right corners are shaped, with a diagonal cut.
 * Within a run only the first module's left corners and the last module's right corners can be shaped, because
 * inner modules always have a neighbour on the left or right.
 */
export function modulePath(size: number, isDark: (r: number, c: number) => boolean, style: DotStyle): Seg[] {
  const segs: Seg[] = [];
  if (style === 'dots') {
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (isDark(r, c)) segs.push(...circlePath(c + 0.5, r + 0.5, DOT_RADIUS));
      }
    }
    return segs;
  }
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (!isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < size && isDark(r, c)) c++;
      const end = c - 1; // inclusive
      const len = c - start;
      if (style === 'square') {
        segs.push(...rectPath(start, r, len, 1));
        continue;
      }
      // Which outer corners are free (both adjoining edges without a dark neighbour)?
      const tl = !isDark(r - 1, start);
      const bl = !isDark(r + 1, start);
      const tr = !isDark(r - 1, end);
      const br = !isDark(r + 1, end);
      if (style === 'classy') {
        segs.push(...rectPath(start, r, len, 1, tl ? cut(CLASSY_CUT) : NONE, NONE, br ? cut(CLASSY_CUT) : NONE, NONE));
        continue;
      }
      let rStart = 0.5;
      let rEnd = 0.5;
      if (style === 'extra-rounded') {
        if (len === 1) {
          const count = +tl + +tr + +br + +bl;
          if (count === 1) rStart = rEnd = 1;
        } else {
          if (+tl + +bl === 1) rStart = 1;
          if (+tr + +br === 1) rEnd = 1;
        }
      }
      segs.push(
        ...rectPath(
          start,
          r,
          len,
          1,
          tl ? round(rStart) : NONE,
          tr ? round(rEnd) : NONE,
          br ? round(rEnd) : NONE,
          bl ? round(rStart) : NONE,
        ),
      );
    }
  }
  return segs;
}

/** Top-left corners (module space) of the three finder patterns. */
export function eyeOrigins(size: number): Array<[number, number]> {
  return [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ];
}

/**
 * Corner radii (outer, inner) of the "rounded" eye frame, chosen by the eye centre it surrounds, and the corner radius
 * of the "rounded" eye centre, chosen by its frame.
 *
 * Why they depend on each other: jsQR (used for in-browser scan tests) checks the finder's 1:1:3:1:1 profile along
 * both diagonals as well as the axes. Along a diagonal a square is √2 wider than a circle, so a frame and centre of
 * different roundness distort that profile. These radii keep the diagonal profile close to 1:1:3:1:1 for every pair
 * except square↔circle (see scan-test.ts) while keeping each style visibly what it says: the frame's roundness simply
 * echoes the centre's.
 */
export const ROUNDED_FRAME_RADII: Record<EyeDotStyle, readonly [number, number]> = {
  square: [1.25, 0.6],
  rounded: [1.75, 1.25],
  circle: [2.5, 2],
};
export const ROUNDED_DOT_RADIUS: Record<EyeFrameStyle, number> = { square: 0.5, rounded: 0.75, circle: 1 };

/** Outer ring (7×7, 1 module thick) of one eye. Needs the even-odd fill rule. */
export function eyeFramePath(x: number, y: number, style: EyeFrameStyle, dotStyle: EyeDotStyle = 'square'): Seg[] {
  switch (style) {
    case 'circle':
      return [...circlePath(x + 3.5, y + 3.5, 3.5), ...circlePath(x + 3.5, y + 3.5, 2.5)];
    case 'rounded': {
      const [outer, inner] = ROUNDED_FRAME_RADII[dotStyle] ?? ROUNDED_FRAME_RADII.rounded;
      return [...roundedRectPath(x, y, 7, 7, outer), ...roundedRectPath(x + 1, y + 1, 5, 5, inner)];
    }
    case 'square':
    default:
      return [...rectPath(x, y, 7, 7), ...rectPath(x + 1, y + 1, 5, 5)];
  }
}

/**
 * One 5×5 alignment pattern (ring + centre module) with its top-left at (x, y); needs the even-odd fill rule.
 *
 * Alignment patterns are drawn as a unit in the eye-frame style instead of module by module: decoders (jsQR in
 * particular) locate them by a 1:1:1 light/dark/light profile in all four directions, which dotted or cut modules
 * break. Each variant keeps that profile: square/square, rounded/rounded and circle/circle are concentric.
 */
export function alignmentPath(x: number, y: number, style: EyeFrameStyle): Seg[] {
  switch (style) {
    case 'circle':
      return [
        ...circlePath(x + 2.5, y + 2.5, 2.5),
        ...circlePath(x + 2.5, y + 2.5, 1.5),
        ...circlePath(x + 2.5, y + 2.5, 0.5),
      ];
    case 'rounded':
      return [
        ...roundedRectPath(x, y, 5, 5, 1.5),
        ...roundedRectPath(x + 1, y + 1, 3, 3, 0.5),
        ...roundedRectPath(x + 2, y + 2, 1, 1, 0.25),
      ];
    case 'square':
    default:
      return [...rectPath(x, y, 5, 5), ...rectPath(x + 1, y + 1, 3, 3), ...rectPath(x + 2, y + 2, 1, 1)];
  }
}

/** Centre (3×3) of one eye. */
export function eyeDotPath(x: number, y: number, style: EyeDotStyle, frameStyle: EyeFrameStyle = 'rounded'): Seg[] {
  switch (style) {
    case 'circle':
      return circlePath(x + 3.5, y + 3.5, 1.5);
    case 'rounded':
      return roundedRectPath(x + 2, y + 2, 3, 3, ROUNDED_DOT_RADIUS[frameStyle] ?? ROUNDED_DOT_RADIUS.rounded);
    case 'square':
    default:
      return rectPath(x + 2, y + 2, 3, 3);
  }
}
