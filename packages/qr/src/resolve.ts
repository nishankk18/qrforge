/**
 * Lenient design resolution for the renderer.
 *
 * API handlers validate designs with the shared zod schema, but the renderer is also fed designs from localStorage,
 * templates and old rows. Instead of throwing, every field is checked on its own and replaced by its default when
 * invalid. This also guarantees every value that reaches SVG/EPS output is safe (hex colours, known enums, finite
 * numbers).
 */
import {
  DEFAULT_DESIGN,
  DOT_STYLES,
  ECC_LEVELS,
  EYE_DOT_STYLES,
  EYE_FRAME_STYLES,
  FRAME_STYLES,
  GRADIENT_TYPES,
  LOGO_MAX_SIZE,
  LOGO_MIN_SIZE,
  MARGIN_MAX,
  MARGIN_MIN,
  type Design,
  type DotStyle,
  type EyeDotStyle,
  type EyeFrameStyle,
  type FrameStyle,
} from '@qrforge/shared/design';
import { normalizeHex } from './color';
import type { Ecc } from './matrix';
import { cleanCaption } from './text';

export interface ResolvedGradient {
  type: 'linear' | 'radial';
  from: string;
  to: string;
  rotation: number;
}

export interface ResolvedLogo {
  /** Fraction of the code width (quiet zone excluded), 0.1–0.3. */
  size: number;
  excavate: boolean;
  /** Safe image href (http(s), data:image/…, blob:) or null when there is nothing to draw. */
  href: string | null;
}

export interface ResolvedDesign {
  fg: string;
  bg: string;
  transparentBg: boolean;
  gradient: ResolvedGradient | null;
  dotStyle: DotStyle;
  eyeFrameStyle: EyeFrameStyle;
  eyeDotStyle: EyeDotStyle;
  eyeColor: string | null;
  logo: ResolvedLogo | null;
  frame: { style: FrameStyle; text: string; color: string; textColor: string };
  /** ECC as stored in the design. */
  ecc: Ecc;
  /** ECC actually used for the matrix (always 'H' when a logo is present). */
  effectiveEcc: Ecc;
  margin: number;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Only these schemes are ever written into `<image href>` (the value is XML-escaped on output as well):
 * absolute http(s) URLs, raster/SVG image data URLs and `blob:` URLs (in-browser previews).
 */
export function safeImageHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const v = href.trim();
  // Control characters are invalid in XML (and never part of a legitimate URL).
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  if (!v || /[\u0000-\u001F\u007F￾￿]/.test(v)) return null;
  if (/^https?:\/\/\S+$/i.test(v)) return v;
  if (/^data:image\/(png|jpe?g|webp|gif|svg\+xml)[;,]/i.test(v)) return v;
  if (/^blob:\S+$/i.test(v)) return v;
  return null;
}

/** True when the design has a logo (an uploaded file key or a URL). */
export function designHasLogo(design: Pick<Design, 'logo'> | null | undefined): boolean {
  const logo = design?.logo;
  return !!logo && typeof logo === 'object' && (!!logo.key || !!logo.url);
}

/** ECC the renderer will use: the design's level, forced to 'H' when a logo is present. */
export function effectiveEcc(design: Pick<Design, 'ecc' | 'logo'>): Ecc {
  if (designHasLogo(design)) return 'H';
  return pick(design.ecc, ECC_LEVELS, DEFAULT_DESIGN.ecc);
}

export function resolveDesign(design: Partial<Design> | null | undefined, logoHref?: string): ResolvedDesign {
  const d = (design ?? {}) as Partial<Design>;
  const fg = normalizeHex(d.fg, DEFAULT_DESIGN.fg);
  const bg = normalizeHex(d.bg, DEFAULT_DESIGN.bg);

  let gradient: ResolvedGradient | null = null;
  if (d.gradient && typeof d.gradient === 'object') {
    const g = d.gradient;
    gradient = {
      type: pick(g.type, GRADIENT_TYPES, 'linear'),
      from: normalizeHex(g.from, fg),
      to: normalizeHex(g.to, fg),
      rotation: finite(g.rotation, 0),
    };
  }

  let logo: ResolvedLogo | null = null;
  if (designHasLogo(d) && d.logo) {
    logo = {
      size: Math.min(LOGO_MAX_SIZE, Math.max(LOGO_MIN_SIZE, finite(d.logo.size, 0.2))),
      excavate: d.logo.excavate !== false,
      href: safeImageHref(logoHref) ?? safeImageHref(d.logo.url),
    };
  }

  const frameIn = (d.frame && typeof d.frame === 'object' ? d.frame : {}) as Partial<Design['frame']>;
  const frame = {
    style: pick(frameIn.style, FRAME_STYLES, 'none'),
    text: cleanCaption(frameIn.text ?? DEFAULT_DESIGN.frame.text),
    color: normalizeHex(frameIn.color, DEFAULT_DESIGN.frame.color),
    textColor: normalizeHex(frameIn.textColor, DEFAULT_DESIGN.frame.textColor),
  };

  const ecc = pick(d.ecc, ECC_LEVELS, DEFAULT_DESIGN.ecc);
  return {
    fg,
    bg,
    transparentBg: d.transparentBg === true,
    gradient,
    dotStyle: pick(d.dotStyle, DOT_STYLES, 'square'),
    eyeFrameStyle: pick(d.eyeFrameStyle, EYE_FRAME_STYLES, 'square'),
    eyeDotStyle: pick(d.eyeDotStyle, EYE_DOT_STYLES, 'square'),
    eyeColor: d.eyeColor ? normalizeHex(d.eyeColor, fg) : null,
    logo,
    frame,
    ecc,
    effectiveEcc: logo ? 'H' : ecc,
    margin: Math.round(Math.min(MARGIN_MAX, Math.max(MARGIN_MIN, finite(d.margin, DEFAULT_DESIGN.margin)))),
  };
}
