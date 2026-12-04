/**
 * QR design schema (SPEC §5). Consumed by the renderer (`@qrforge/qr`), the designer UI and the API.
 */
import * as z from 'zod';
import { HEX_COLOR_REGEX } from './utils';

export const hexColor = z
  .string()
  .trim()
  .regex(HEX_COLOR_REGEX, 'Use a hex colour like #17171B')
  .transform((v) =>
    v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`.toUpperCase() : v.toUpperCase(),
  );

export const DOT_STYLES = ['square', 'rounded', 'dots', 'classy', 'extra-rounded'] as const;
export const EYE_FRAME_STYLES = ['square', 'rounded', 'circle'] as const;
export const EYE_DOT_STYLES = ['square', 'rounded', 'circle'] as const;
export const FRAME_STYLES = ['none', 'caption', 'card', 'badge'] as const;
export const ECC_LEVELS = ['L', 'M', 'Q', 'H'] as const;
export const GRADIENT_TYPES = ['linear', 'radial'] as const;

export type DotStyle = (typeof DOT_STYLES)[number];
export type EyeFrameStyle = (typeof EYE_FRAME_STYLES)[number];
export type EyeDotStyle = (typeof EYE_DOT_STYLES)[number];
export type FrameStyle = (typeof FRAME_STYLES)[number];
export type Ecc = (typeof ECC_LEVELS)[number];

/** UI labels. */
export const DOT_STYLE_LABELS: Record<DotStyle, string> = {
  square: 'Square',
  rounded: 'Rounded',
  dots: 'Dots',
  classy: 'Classy',
  'extra-rounded': 'Extra rounded',
};
export const EYE_STYLE_LABELS: Record<EyeFrameStyle, string> = {
  square: 'Square',
  rounded: 'Rounded',
  circle: 'Circle',
};
export const FRAME_STYLE_LABELS: Record<FrameStyle, string> = {
  none: 'No frame',
  caption: 'Caption',
  card: 'Card',
  badge: 'Badge',
};
export const ECC_LABELS: Record<Ecc, string> = {
  L: 'Low (7 %)',
  M: 'Medium (15 %)',
  Q: 'Quartile (25 %)',
  H: 'High (30 %)',
};

export const LOGO_MIN_SIZE = 0.1;
export const LOGO_MAX_SIZE = 0.3;
export const FRAME_TEXT_MAX = 24;
export const MARGIN_MIN = 0;
export const MARGIN_MAX = 8;

export const GradientSchema = z.object({
  type: z.enum(GRADIENT_TYPES),
  from: hexColor,
  to: hexColor,
  /** Degrees (linear only). */
  rotation: z.number().min(-360).max(360).default(0),
});
export type Gradient = z.infer<typeof GradientSchema>;

export const LogoSchema = z
  .object({
    /** R2 key (uploaded via /api/uploads purpose=logo), e.g. `o/<orgId>/<id>.png`. */
    key: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .regex(/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/, 'Invalid file reference')
      .refine((k) => !k.includes('..'), 'Invalid file reference')
      .optional(),
    /**
     * Absolute http(s) URL or a raster/SVG image data URL (designer preview / templates). `blob:` is accepted for
     * in-browser previews only — never persist it. Anything else (javascript:, text/html data URLs, …) is rejected.
     */
    url: z
      .string()
      .trim()
      .min(1)
      .max(200_000)
      .refine(
        (u) => /^https?:\/\/[^\s]+$/i.test(u) || /^data:image\/(png|jpe?g|webp|gif|svg\+xml)[;,]/i.test(u) || /^blob:/i.test(u),
        'Logo must be an uploaded image, an http(s) URL or an image data URL',
      )
      .optional(),
    /** Fraction of the QR width, 0.1–0.3. */
    size: z.number().min(LOGO_MIN_SIZE).max(LOGO_MAX_SIZE).default(0.2),
    /** Clear the modules behind the logo. */
    excavate: z.boolean().default(true),
  })
  .refine((l) => !!l.key || !!l.url, { message: 'Logo needs an uploaded file or URL' });
export type Logo = z.infer<typeof LogoSchema>;

export const FrameSchema = z.object({
  style: z.enum(FRAME_STYLES).default('none'),
  text: z
    .string()
    .max(FRAME_TEXT_MAX, `Frame text is limited to ${FRAME_TEXT_MAX} characters`)
    .default('SCAN ME'),
  color: hexColor.default('#17171B'),
  textColor: hexColor.default('#FFFFFF'),
});
export type Frame = z.infer<typeof FrameSchema>;

export const DesignSchema = z.object({
  fg: hexColor.default('#17171B'),
  bg: hexColor.default('#FFFFFF'),
  transparentBg: z.boolean().optional(),
  gradient: GradientSchema.nullable().optional(),
  dotStyle: z.enum(DOT_STYLES).default('square'),
  eyeFrameStyle: z.enum(EYE_FRAME_STYLES).default('square'),
  eyeDotStyle: z.enum(EYE_DOT_STYLES).default('square'),
  /** null/undefined = use fg. */
  eyeColor: hexColor.nullable().optional(),
  logo: LogoSchema.nullable().optional(),
  frame: FrameSchema.default({ style: 'none', text: 'SCAN ME', color: '#17171B', textColor: '#FFFFFF' }),
  /** Auto-bumped to 'H' when a logo is present (see normalizeDesign). */
  ecc: z.enum(ECC_LEVELS).default('M'),
  /** Quiet zone in modules. */
  margin: z.number().int().min(MARGIN_MIN).max(MARGIN_MAX).default(4),
});

export type Design = z.infer<typeof DesignSchema>;
/** What clients may send (every field optional; defaults are filled in). */
export type DesignInput = z.input<typeof DesignSchema>;

export const DEFAULT_DESIGN: Design = {
  fg: '#17171B',
  bg: '#FFFFFF',
  dotStyle: 'square',
  eyeFrameStyle: 'square',
  eyeDotStyle: 'square',
  frame: { style: 'none', text: 'SCAN ME', color: '#17171B', textColor: '#FFFFFF' },
  ecc: 'M',
  margin: 4,
};

function hasLogo(d: Pick<Design, 'logo'>): boolean {
  return !!d.logo && (!!d.logo.key || !!d.logo.url);
}

/**
 * Validates a (partial) design, fills defaults (deep-merging `frame`) and bumps `ecc` to 'H' when a logo is set.
 * Throws a ZodError on invalid input — use in API handlers (maps to 400 validation).
 */
export function normalizeDesign(input?: DesignInput | Partial<Design> | null): Design {
  const src = (input ?? {}) as Record<string, unknown>;
  const frameIn = (src.frame && typeof src.frame === 'object' ? src.frame : {}) as Record<string, unknown>;
  const merged = { ...DEFAULT_DESIGN, ...src, frame: { ...DEFAULT_DESIGN.frame, ...frameIn } };
  const design = DesignSchema.parse(merged);
  if (hasLogo(design)) design.ecc = 'H';
  if (!design.logo) delete design.logo;
  if (!design.gradient) delete design.gradient;
  return design;
}

/**
 * Never-throwing variant for data read back from the DB or localStorage: invalid input → DEFAULT_DESIGN
 * (or the parsed JSON when it is valid). Accepts a JSON string too.
 */
export function coerceDesign(input: unknown): Design {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return structuredCloneDesign(DEFAULT_DESIGN);
    }
  }
  if (!value || typeof value !== 'object') return structuredCloneDesign(DEFAULT_DESIGN);
  try {
    return normalizeDesign(value as DesignInput);
  } catch {
    return structuredCloneDesign(DEFAULT_DESIGN);
  }
}

function structuredCloneDesign(d: Design): Design {
  return JSON.parse(JSON.stringify(d)) as Design;
}

/** The effective eye colour (falls back to fg). */
export function eyeColorOf(design: Design): string {
  return design.eyeColor ?? design.fg;
}
