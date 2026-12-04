/**
 * Build-time QR artwork for the marketing pages, rendered with the real `@qrforge/qr` renderer so the hero code
 * actually scans (it opens the site's home page).
 */
import { renderSvg } from '@qrforge/qr';
import { COLORS } from '@qrforge/shared/tokens';
import { normalizeDesign, type DesignInput } from '@qrforge/shared/design';
import { escapeHtml } from '@qrforge/shared/utils';

/** Hero design from the mockup: ink rounded dots, green rounded eyes, white ground. */
export const HERO_DESIGN: DesignInput = {
  fg: COLORS.ink,
  bg: COLORS.surface,
  dotStyle: 'rounded',
  eyeFrameStyle: 'rounded',
  eyeDotStyle: 'rounded',
  eyeColor: COLORS.accent,
  ecc: 'M',
  margin: 2,
};

/**
 * Makes a standalone SVG embeddable and accessible: drops any XML prolog, adds role/label and lets CSS size it
 * (the viewBox is kept, so `width:100%; height:auto` scales it).
 */
export function toInlineSvg(svg: string, label: string): string {
  const start = svg.indexOf('<svg');
  if (start < 0) throw new Error('Renderer did not return an <svg> element');
  const body = svg.slice(start);
  return body.replace(/^<svg\b([^>]*)>/, (_m, attrs: string) => {
    // drop attributes we set ourselves so they are never duplicated
    const kept = attrs.replace(
      /\s(?:role|aria-label|aria-hidden|focusable|preserveAspectRatio)="[^"]*"/g,
      '',
    );
    return `<svg${kept} role="img" aria-label="${escapeHtml(label)}" focusable="false" preserveAspectRatio="xMidYMid meet">`;
  });
}

/**
 * Inline SVG of a QR code for `data`. Falls back to null (the caller shows a placeholder) if the renderer throws,
 * so an in-progress renderer change can never break the whole site build.
 */
export function qrSvg(
  data: string,
  label: string,
  design: DesignInput = HERO_DESIGN,
  size = 384,
): string | null {
  try {
    return toInlineSvg(renderSvg(data, normalizeDesign(design), { size }), label);
  } catch (err) {
    console.warn('[qr-art] could not render the QR code:', err);
    return null;
  }
}
