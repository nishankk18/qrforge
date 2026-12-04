/**
 * Scannability checks for the designer.
 *
 * Pure helpers (unit-tested): contrast of a design, rating, formatting, payload comparison, rule-based issues and the
 * combined verdict.
 * Browser helper: `runScanTest` renders the real SVG (logo included), rasterises it on a canvas and decodes it with
 * jsQR — a much better signal than rules of thumb, because it exercises the actual dot/eye shapes, colours and logo.
 */
import { contrastRatio, scanTestDesign, scannabilityIssues } from '@qrforge/qr';
import type { Design } from '@qrforge/shared';
import jsQR from 'jsqr';
import { resolveLogoHref, safeRenderSvg, svgToCanvas } from './render';

// ───────────────────────── pure helpers ─────────────────────────

/** Ratio at or above which contrast is considered comfortable. */
export const GOOD_CONTRAST = 7;
/** Below this most scanners start to struggle. */
export const MIN_SCAN_CONTRAST = 4;

export type ContrastRating = 'good' | 'fair' | 'poor';

type BackgroundDesign = Pick<Design, 'bg' | 'transparentBg'> & { frame?: Pick<Design['frame'], 'style'> };

/**
 * Background a scanner will see. Transparent codes are assumed to be printed on white — except caption/card frames,
 * which always draw the code on its own solid tile in the background colour (same rule as the renderer).
 */
export function effectiveBackground(design: BackgroundDesign): string {
  const framedTile = design.frame?.style === 'caption' || design.frame?.style === 'card';
  return design.transparentBg && !framedTile ? '#FFFFFF' : design.bg;
}

/** Every colour used for dark modules (gradient stops or fg, plus a custom eye colour). */
export function foregroundColors(design: Pick<Design, 'fg' | 'gradient' | 'eyeColor'>): string[] {
  const colors = design.gradient ? [design.gradient.from, design.gradient.to] : [design.fg];
  if (design.eyeColor) colors.push(design.eyeColor);
  return colors;
}

/** The weakest contrast between any foreground colour and the background (1–21). */
export function worstContrast(
  design: BackgroundDesign & Pick<Design, 'fg' | 'gradient' | 'eyeColor'>,
): number {
  const bg = effectiveBackground(design);
  return Math.min(...foregroundColors(design).map((c) => contrastRatio(c, bg)));
}

export function contrastRating(ratio: number): ContrastRating {
  if (ratio >= GOOD_CONTRAST) return 'good';
  if (ratio >= MIN_SCAN_CONTRAST) return 'fair';
  return 'poor';
}

/** `15.8 : 1` (one decimal, whole numbers without ".0"). */
export function formatRatio(ratio: number): string {
  const r = Math.round(ratio * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)} : 1`;
}

/** Decoded text equals the expected payload (line endings normalised — some decoders rewrite CRLF). */
export function payloadsMatch(decoded: string | null | undefined, expected: string): boolean {
  if (decoded === null || decoded === undefined) return false;
  const norm = (s: string) => s.replace(/\r\n?/g, '\n');
  return norm(decoded) === norm(expected);
}

export interface DesignIssues {
  /** Likely to hurt scanning. */
  warnings: string[];
  /** Worth knowing (e.g. transparent background), does not change the verdict. */
  notes: string[];
}

/** Rule-based issues from the renderer package, split by severity (never throws). */
export function designIssues(design: Design): DesignIssues {
  try {
    const issues = scannabilityIssues(design);
    return {
      warnings: issues.filter((i) => i.level === 'warning').map((i) => i.message),
      notes: issues.filter((i) => i.level !== 'warning').map((i) => i.message),
    };
  } catch {
    return { warnings: [], notes: [] };
  }
}

/** All rule-based messages (warnings first). */
export function designWarnings(design: Design): string[] {
  const { warnings, notes } = designIssues(design);
  return [...warnings, ...notes];
}

export type ScanTestStatus = 'idle' | 'checking' | 'pass' | 'fail' | 'error';

export interface ScanTestResult {
  status: Exclude<ScanTestStatus, 'idle' | 'checking'>;
  /** Also decoded at a small size (roughly a tiny print seen by a phone). */
  smallOk?: boolean;
  /** The logo could not be loaded; a grey placeholder was used instead. */
  logoFailed?: boolean;
  /** For status 'error'. */
  message?: string;
}

export type VerdictTone = 'success' | 'warning' | 'danger' | 'info';

export interface ScanVerdict {
  tone: VerdictTone;
  title: string;
  /** Short supporting details (warnings first, then notes). */
  details: string[];
}

/**
 * Combines the decode test, contrast and rule-based issues into one message for the panel.
 * The decode test wins: a failed decode is always "danger"; a pass with warnings is "warning"; notes never change
 * the tone.
 */
export function scanVerdict(input: {
  status: ScanTestStatus;
  contrast: number;
  warnings: string[];
  notes?: string[];
  smallOk?: boolean;
  logoFailed?: boolean;
  message?: string;
}): ScanVerdict {
  const contrastText = `contrast ${formatRatio(input.contrast)}`;
  const extra: string[] = [];
  if (input.logoFailed) extra.push('We could not load your logo, so we tested with a grey box in its place.');
  if (input.status === 'pass' && input.smallOk === false) {
    extra.push('Scans well at normal sizes, but may be hard to read when printed very small.');
  }
  const details = [...input.warnings, ...extra, ...(input.notes ?? [])];
  const concerns = input.warnings.length + extra.length;
  switch (input.status) {
    case 'idle':
    case 'checking':
      return { tone: 'info', title: `Checking scannability · ${contrastText}`, details };
    case 'error':
      return {
        tone: 'warning',
        title: `Could not run the scan test · ${contrastText}`,
        details: input.message ? [input.message, ...details] : details,
      };
    case 'fail':
      return {
        tone: 'danger',
        title: 'This code did not scan in our test',
        details: concerns
          ? details
          : ['Try more contrast, a smaller logo, simpler shapes or a higher error correction level.', ...details],
      };
    case 'pass':
    default:
      return {
        tone: concerns ? 'warning' : 'success',
        title: `Scannability check passed · ${contrastText}`,
        details,
      };
  }
}

// ───────────────────────── browser: real decode test ─────────────────────────

/** Width in px used for the main decode (about what a phone camera resolves for a normal print). */
export const TEST_SIZE = 480;
/** Small-size decode (tiny prints / far away). */
export const SMALL_TEST_SIZE = 180;

function decodeCanvas(canvas: HTMLCanvasElement): string | null {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // attemptBoth: inverted (light-on-dark) codes can still be read by jsQR; we flag them separately as a warning.
  return jsQR(data, width, height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

/**
 * Renders the code as it will be exported, rasterises it and decodes it with jsQR.
 * - Transparent codes are drawn on white (they are assumed to be printed on a light surface).
 * - `scanTestDesign` swaps the few eye-shape combinations that jsQR (but not phone cameras) misreads for a close
 *   equivalent, so the test doesn't cry wolf; colours, dots, logo, margin and frame stay exactly as designed.
 */
export async function runScanTest(payload: string, design: Design): Promise<ScanTestResult> {
  try {
    const logo = await resolveLogoHref(design, 'png', 512);
    const rendered = safeRenderSvg(payload, scanTestDesign(design), { size: TEST_SIZE, logoHref: logo.href });
    if (!rendered.ok) return { status: 'error', message: rendered.error, logoFailed: logo.failed };
    const canvas = await svgToCanvas(rendered.svg, TEST_SIZE, '#FFFFFF');
    const ok = payloadsMatch(decodeCanvas(canvas), payload);
    if (!ok) return { status: 'fail', logoFailed: logo.failed };
    const small = await svgToCanvas(rendered.svg, SMALL_TEST_SIZE, '#FFFFFF');
    return { status: 'pass', smallOk: payloadsMatch(decodeCanvas(small), payload), logoFailed: logo.failed };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'The scan test could not run in this browser.',
    };
  }
}
