/**
 * Rule-based scannability checks for a design (no rendering). The designer combines these with a real decode test.
 */
import type { Design } from '@qrforge/shared/design';
import { contrastRatio, relativeLuminance } from './color';
import type { Ecc } from './matrix';
import { resolveDesign } from './resolve';
import { cardTextColor } from './scene';

/** Minimum fg/bg contrast we consider reliably scannable. */
export const MIN_CONTRAST = 4;
/** Minimum contrast for caption text on its frame. */
const MIN_CAPTION_CONTRAST = 3;
/** Largest logo (fraction of the code width) each error-correction level can comfortably absorb. */
export const MAX_LOGO_SIZE_FOR_ECC: Record<Ecc, number> = { L: 0.12, M: 0.16, Q: 0.22, H: 0.3 };
/** Above this size a logo gets an extra "test before printing" hint even at level H. */
const LARGE_LOGO = 0.25;

export type ScannabilityIssueId =
  | 'low-contrast'
  | 'gradient-contrast'
  | 'gradient-start-contrast'
  | 'gradient-end-contrast'
  | 'inverted'
  | 'eye-contrast'
  | 'logo-too-large'
  | 'logo-large'
  | 'logo-not-cleared'
  | 'small-margin'
  | 'caption-contrast'
  | 'transparent-background';

export interface ScannabilityIssue {
  id: ScannabilityIssueId;
  /** 'warning' = likely to hurt scanning; 'info' = worth knowing. */
  level: 'warning' | 'info';
  message: string;
}

const ratio = (r: number) => `${(Math.floor(r * 10) / 10).toFixed(1)}:1`;

/** Structured scannability issues for a design (empty = looks fine). Never throws. */
export function scannabilityIssues(design: Design): ScannabilityIssue[] {
  const d = resolveDesign(design);
  const issues: ScannabilityIssue[] = [];
  const add = (id: ScannabilityIssueId, level: ScannabilityIssue['level'], message: string) =>
    issues.push({ id, level, message });

  // Framed codes (caption/card) always sit on their own solid tile. Unframed transparent codes are assumed to be
  // printed on white.
  const framedTile = d.frame.style === 'caption' || d.frame.style === 'card';
  const bg = d.transparentBg && !framedTile ? '#FFFFFF' : d.bg;
  const bgLum = relativeLuminance(bg);

  // Contrast of the module colours.
  if (d.gradient) {
    const from = contrastRatio(d.gradient.from, bg);
    const to = contrastRatio(d.gradient.to, bg);
    const word = (c: string) => (relativeLuminance(c) <= bgLum ? 'darker' : 'lighter');
    if (from < MIN_CONTRAST && to < MIN_CONTRAST) {
      add(
        'gradient-contrast',
        'warning',
        `Both gradient colours are too close to the background (${ratio(Math.min(from, to))}). Pick ${word(d.gradient.from)} colours. Aim for 4:1 or more.`,
      );
    } else if (to < MIN_CONTRAST) {
      add(
        'gradient-end-contrast',
        'warning',
        `The gradient's end colour is too ${word(d.gradient.to) === 'darker' ? 'light' : 'dark'} for the background (${ratio(to)}). Pick a ${word(d.gradient.to)} end colour.`,
      );
    } else if (from < MIN_CONTRAST) {
      add(
        'gradient-start-contrast',
        'warning',
        `The gradient's start colour is too ${word(d.gradient.from) === 'darker' ? 'light' : 'dark'} for the background (${ratio(from)}). Pick a ${word(d.gradient.from)} start colour.`,
      );
    }
  } else {
    const c = contrastRatio(d.fg, bg);
    if (c < MIN_CONTRAST) {
      add(
        'low-contrast',
        'warning',
        `Low contrast (${ratio(c)}). Use a darker code colour or a lighter background. Aim for 4:1 or more.`,
      );
    }
  }

  // Inverted colours (light code on a darker background).
  const moduleColors = d.gradient ? [d.gradient.from, d.gradient.to] : [d.fg];
  if (d.eyeColor) moduleColors.push(d.eyeColor);
  if (moduleColors.some((c) => relativeLuminance(c) > bgLum)) {
    add(
      'inverted',
      'warning',
      "Light code on a dark background (inverted colours). Some scanner apps can't read these. Use a dark code on a light background.",
    );
  }

  if (d.eyeColor) {
    const c = contrastRatio(d.eyeColor, bg);
    if (c < MIN_CONTRAST) {
      add(
        'eye-contrast',
        'warning',
        `The corner squares have low contrast against the background (${ratio(c)}). Pick a darker corner colour.`,
      );
    }
  }

  // Logo size vs. error correction (the renderer forces H with a logo, but stored designs may say otherwise).
  if (d.logo) {
    const max = MAX_LOGO_SIZE_FOR_ECC[d.ecc];
    if (d.logo.size > max + 1e-9) {
      add(
        'logo-too-large',
        'warning',
        `This logo is too big for the error correction level (${d.ecc}). Set error correction to High (H) or make the logo smaller.`,
      );
    } else if (d.logo.size > LARGE_LOGO) {
      add('logo-large', 'info', 'Large logos can make codes harder to scan. Test it with a few phones before you print.');
    }
    if (!d.logo.excavate && d.logo.size > 0.2) {
      add(
        'logo-not-cleared',
        'info',
        'The logo covers part of the code. Clearing the space behind the logo makes it easier to scan.',
      );
    }
  }

  if (d.margin < 2) {
    add(
      'small-margin',
      'warning',
      'The quiet zone (the empty border around the code) is under 2 modules. Make the margin bigger so phones can find the code.',
    );
  }

  // Caption readability (not a scanning problem, but people need to read the call to action).
  if (d.frame.style !== 'none' && d.frame.text) {
    const textColor = d.frame.style === 'card' ? cardTextColor(d.frame) : d.frame.textColor;
    const behind = d.frame.style === 'card' ? '#FFFFFF' : d.frame.color;
    if (contrastRatio(textColor, behind) < MIN_CAPTION_CONTRAST) {
      add('caption-contrast', 'warning', 'The frame text is hard to read. Pick a text colour that stands out from the frame colour.');
    }
  }

  if (d.transparentBg && !framedTile) {
    add('transparent-background', 'info', 'Transparent background: print it on a light, plain surface.');
  }
  return issues;
}

/** Human-friendly scannability warnings for a design (empty = looks fine). Never throws. */
export function scannabilityWarnings(design: Design): string[] {
  return scannabilityIssues(design).map((i) => i.message);
}
