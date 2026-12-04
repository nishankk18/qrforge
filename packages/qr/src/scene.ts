/**
 * Builds a format-independent "scene" (frame, background, module shapes, logo, caption) that the SVG and EPS
 * writers serialise. Keeping layout and geometry here guarantees both formats look the same.
 */
import type { Design } from '@qrforge/shared/design';
import { contrastRatio } from './color';
import {
  alignmentPath,
  eyeDotPath,
  eyeFramePath,
  eyeOrigins,
  modulePath,
  rectPath,
  roundedRectPath,
} from './geometry';
import { alignmentCenters, getMatrix, isEyeModule, isProtectedModule } from './matrix';
import type { Seg } from './path';
import { type ResolvedDesign, type ResolvedGradient, resolveDesign } from './resolve';
import { charCount, textWidthEm } from './text';

/** Font stack for captions (SVG). EPS uses Helvetica-Bold. */
export const CAPTION_FONT_FAMILY = 'Bricolage Grotesque, IBM Plex Sans, Arial, sans-serif';
/** Caption letter spacing in em. */
export const LETTER_SPACING_EM = 0.06;
/**
 * Widths are estimated with Helvetica-Bold metrics; brand fonts can be a little wider, so text is sized as if it
 * were 12 % wider than the estimate.
 */
const FONT_SAFETY = 1.12;
/** Cap height of Helvetica/Arial (em) — used to centre caps vertically on a line. */
const CAP_HEIGHT_EM = 0.718;
/** Card background (the task/spec defines the card as white). */
const CARD_FILL = '#FFFFFF';
/** Text on the white card must reach at least this contrast, otherwise the frame colour is used for the text. */
const CARD_TEXT_MIN_CONTRAST = 3;

export type Paint = { type: 'solid'; color: string } | { type: 'gradient'; gradient: ResolvedGradient };

export type SceneItem =
  | {
      kind: 'fill';
      /** 'page' = output units (px / pt); 'modules' = module space (see Scene.modules). */
      space: 'page' | 'modules';
      segs: Seg[];
      paint: Paint;
      evenOdd?: boolean;
      /** Axis-aligned squares only → the SVG can use crispEdges. */
      crisp?: boolean;
      /** Subpaths never overlap, so writers may split the fill into batches (EPS path-size limits). */
      splittable?: boolean;
    }
  | { kind: 'stroke'; segs: Seg[]; color: string; width: number }
  | {
      kind: 'text';
      text: string;
      /** Horizontal centre and baseline, page units. */
      x: number;
      baseline: number;
      fontSize: number;
      letterSpacing: number;
      color: string;
    }
  | { kind: 'image'; href: string; x: number; y: number; size: number };

export interface Scene {
  width: number;
  height: number;
  /** Module count per side (without quiet zone). */
  moduleCount: number;
  /** Placement of module space on the page: page = origin + module * unit. */
  modules: { x: number; y: number; unit: number };
  items: SceneItem[];
  design: ResolvedDesign;
  /** Logo placement even when no href is available (EPS notes it). */
  logoBox: { x: number; y: number; size: number } | null;
}

export interface Dimensions {
  width: number;
  height: number;
}

interface FrameGeometry extends Dimensions {
  /** The square that holds the code plus its quiet zone. */
  tile: { x: number; y: number; size: number };
}

function hasCaption(d: ResolvedDesign): boolean {
  return d.frame.style !== 'none' && d.frame.text !== '';
}

/** Outer size and code position for a frame style. Independent of the data (only depends on the design). */
function frameGeometry(d: ResolvedDesign, W: number): FrameGeometry {
  const text = hasCaption(d);
  switch (d.frame.style) {
    case 'caption': {
      const pad = W * 0.06;
      const bottom = text ? W * 0.17 : pad;
      return { width: W, height: Math.round(W - pad + bottom), tile: { x: pad, y: pad, size: W - 2 * pad } };
    }
    case 'card': {
      const pad = W * 0.065;
      const bottom = text ? W * 0.15 : pad;
      return { width: W, height: Math.round(W - pad + bottom), tile: { x: pad, y: pad, size: W - 2 * pad } };
    }
    case 'badge': {
      if (!text) break;
      const { top, pill, pointer, gap } = badgeMetrics(W);
      const tileY = top + pill + pointer + gap;
      return { width: W, height: Math.round(tileY + W), tile: { x: 0, y: tileY, size: W } };
    }
    default:
      break;
  }
  return { width: W, height: W, tile: { x: 0, y: 0, size: W } };
}

function badgeMetrics(W: number) {
  const pill = W * 0.11;
  return { top: W * 0.02, pill, pointer: pill * 0.3, gap: W * 0.01, padX: pill * 0.6 };
}

/** Largest font size (≤ maxFont) at which `text` fits into `maxWidth`, letter spacing included. */
function fitFontSize(text: string, maxFont: number, maxWidth: number): number {
  const em = textWidthEm(text) + LETTER_SPACING_EM * Math.max(0, charCount(text) - 1);
  if (em <= 0) return maxFont;
  return Math.min(maxFont, maxWidth / (em * FONT_SAFETY));
}

/** Width of `text` at `fontSize` (estimate incl. safety margin and letter spacing). */
function textWidth(text: string, fontSize: number): number {
  return (textWidthEm(text) + LETTER_SPACING_EM * Math.max(0, charCount(text) - 1)) * fontSize * FONT_SAFETY;
}

/** Caption colour on the white card: the chosen text colour when readable on white, else the frame colour. */
export function cardTextColor(frame: { color: string; textColor: string }): string {
  return contrastRatio(frame.textColor, CARD_FILL) >= CARD_TEXT_MIN_CONTRAST ? frame.textColor : frame.color;
}

/** Output size of a render for `design` at `width` (frames add height). Does not depend on the data. */
export function renderDimensions(design: Partial<Design> | null | undefined, width: number): Dimensions {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1024;
  const { width: w, height } = frameGeometry(resolveDesign(design), safeWidth);
  return { width: w, height };
}

function textItem(text: string, x: number, centerY: number, fontSize: number, color: string): SceneItem {
  return {
    kind: 'text',
    text,
    x,
    baseline: centerY + (CAP_HEIGHT_EM / 2) * fontSize,
    fontSize,
    letterSpacing: LETTER_SPACING_EM * fontSize,
    color,
  };
}

export interface SceneOptions {
  /** Output width in page units (px for SVG, pt for EPS). */
  width: number;
  logoHref?: string;
}

export function buildScene(data: string, design: Partial<Design> | null | undefined, opts: SceneOptions): Scene {
  const d = resolveDesign(design, opts.logoHref);
  const W = opts.width;
  const matrix = getMatrix(data, d.effectiveEcc);
  const n = matrix.length;
  const m = d.margin;
  const geo = frameGeometry(d, W);
  const { tile } = geo;
  const H = geo.height;
  const unit = tile.size / (n + 2 * m);
  const ox = tile.x + m * unit;
  const oy = tile.y + m * unit;
  const items: SceneItem[] = [];
  const caption = hasCaption(d);

  // 1. Canvas background (everything outside the frame shape too).
  if (!d.transparentBg) {
    items.push({ kind: 'fill', space: 'page', segs: rectPath(0, 0, W, H), paint: { type: 'solid', color: d.bg } });
  }

  // 2. Frame decoration + the code's own background tile. Framed codes always get a solid tile: without it the
  //    modules would sit on the frame colour and could not be scanned.
  const tileRadius = Math.min(W * 0.03, m * unit * 0.9);
  const tileBg = (): SceneItem => ({
    kind: 'fill',
    space: 'page',
    segs: roundedRectPath(tile.x, tile.y, tile.size, tile.size, tileRadius),
    paint: { type: 'solid', color: d.bg },
  });
  const tileBottom = tile.y + tile.size;

  if (d.frame.style === 'caption') {
    items.push({
      kind: 'fill',
      space: 'page',
      segs: roundedRectPath(0, 0, W, H, W * 0.07),
      paint: { type: 'solid', color: d.frame.color },
    });
    items.push(tileBg());
    if (caption) {
      const fs = fitFontSize(d.frame.text, W * 0.075, W - 2 * tile.x - W * 0.04);
      items.push(textItem(d.frame.text, W / 2, tileBottom + (H - tileBottom) * 0.46, fs, d.frame.textColor));
    }
  } else if (d.frame.style === 'card') {
    const sw = W * 0.016;
    const card = roundedRectPath(sw / 2, sw / 2, W - sw, H - sw, W * 0.07 - sw / 2);
    items.push({ kind: 'fill', space: 'page', segs: card, paint: { type: 'solid', color: CARD_FILL } });
    items.push({ kind: 'stroke', segs: card, color: d.frame.color, width: sw });
    items.push(tileBg());
    if (caption) {
      const fs = fitFontSize(d.frame.text, W * 0.07, W - 2 * tile.x - W * 0.04);
      const centerY = tileBottom + (H - sw - tileBottom) * 0.46;
      items.push(textItem(d.frame.text, W / 2, centerY, fs, cardTextColor(d.frame)));
    }
  } else if (d.frame.style === 'badge' && caption) {
    const b = badgeMetrics(W);
    const fs = fitFontSize(d.frame.text, b.pill * 0.5, W * 0.92 - 2 * b.padX);
    const pillW = Math.min(W * 0.92, textWidth(d.frame.text, fs) + 2 * b.padX);
    const px = (W - pillW) / 2;
    const pillBottom = b.top + b.pill;
    const tri = b.pill * 0.5;
    const segs: Seg[] = [
      ...roundedRectPath(px, b.top, pillW, b.pill, b.pill / 2),
      // Pointer under the pill (starts slightly inside it so the two shapes join without a seam).
      { t: 'M', x: W / 2 - tri / 2, y: pillBottom - 1e-3 * W },
      { t: 'L', x: W / 2 + tri / 2, y: pillBottom - 1e-3 * W },
      { t: 'L', x: W / 2, y: pillBottom + b.pointer },
      { t: 'Z' },
    ];
    items.push({ kind: 'fill', space: 'page', segs, paint: { type: 'solid', color: d.frame.color } });
    items.push(textItem(d.frame.text, W / 2, b.top + b.pill / 2, fs, d.frame.textColor));
  }

  // 3. Modules.
  let hole: ((r: number, c: number) => boolean) | null = null;
  if (d.logo && d.logo.excavate) {
    // Clear every module whose centre lies under the logo or within one module of it — but never the patterns
    // scanners need to find the code (see isProtectedModule).
    const half = (n * d.logo.size) / 2 + 1;
    const mid = n / 2;
    hole = (r, c) =>
      Math.abs(r + 0.5 - mid) < half && Math.abs(c + 0.5 - mid) < half && !isProtectedModule(r, c, n);
  }
  // Alignment patterns are drawn as whole shapes (see alignmentPath); one that touches the logo hole is left out
  // entirely — its modules carry no data, so clearing them costs no error correction.
  const alignment: boolean[][] = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const alignmentSegs: Seg[] = [];
  for (const [ar, ac] of alignmentCenters(n)) {
    let cleared = false;
    for (let r = ar - 2; r <= ar + 2; r++) {
      for (let c = ac - 2; c <= ac + 2; c++) {
        alignment[r][c] = true;
        if (hole && hole(r, c)) cleared = true;
      }
    }
    if (!cleared) alignmentSegs.push(...alignmentPath(ac - 2, ar - 2, d.eyeFrameStyle));
  }

  const isBody = (r: number, c: number) =>
    r >= 0 &&
    c >= 0 &&
    r < n &&
    c < n &&
    matrix[r][c] &&
    !alignment[r][c] &&
    !isEyeModule(r, c, n) &&
    !(hole && hole(r, c));

  const bodyPaint: Paint = d.gradient ? { type: 'gradient', gradient: d.gradient } : { type: 'solid', color: d.fg };
  const eyePaint: Paint = d.eyeColor ? { type: 'solid', color: d.eyeColor } : bodyPaint;

  const body = modulePath(n, isBody, d.dotStyle);
  if (body.length) {
    items.push({
      kind: 'fill',
      space: 'modules',
      segs: body,
      paint: bodyPaint,
      crisp: d.dotStyle === 'square',
      splittable: true,
    });
  }
  if (alignmentSegs.length) {
    items.push({
      kind: 'fill',
      space: 'modules',
      segs: alignmentSegs,
      paint: bodyPaint,
      evenOdd: true,
      crisp: d.eyeFrameStyle === 'square',
    });
  }
  const eyes: Seg[] = [];
  for (const [ex, ey] of eyeOrigins(n)) {
    eyes.push(
      ...eyeFramePath(ex, ey, d.eyeFrameStyle, d.eyeDotStyle),
      ...eyeDotPath(ex, ey, d.eyeDotStyle, d.eyeFrameStyle),
    );
  }
  items.push({
    kind: 'fill',
    space: 'modules',
    segs: eyes,
    paint: eyePaint,
    evenOdd: true,
    crisp: d.eyeFrameStyle === 'square' && d.eyeDotStyle === 'square',
  });

  // 4. Logo, centred on the code (quiet zone excluded), `size` × code width.
  let logoBox: Scene['logoBox'] = null;
  if (d.logo) {
    const codeW = n * unit;
    const size = codeW * d.logo.size;
    logoBox = { x: ox + (codeW - size) / 2, y: oy + (codeW - size) / 2, size };
    if (d.logo.href) items.push({ kind: 'image', href: d.logo.href, ...logoBox });
  }

  return {
    width: W,
    height: H,
    moduleCount: n,
    modules: { x: ox, y: oy, unit },
    items,
    design: d,
    logoBox,
  };
}
