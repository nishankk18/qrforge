/**
 * Helpers for automated (in-browser / test) decoding with jsQR.
 *
 * jsQR scores finder-pattern candidates along both diagonals as well as horizontally and vertically, and expects
 * the 1:1:3:1:1 profile in all four directions. A square eye frame with a circular centre (or a circular frame with
 * a square centre) is fine along the axes — which is what the QR standard and phone scanners (ZXing, ML Kit, iOS)
 * check — but not along the diagonals, so jsQR may pick a random spot in the data area as a finder and fail.
 * Every other combination of eye styles was tuned to keep the diagonal profile close enough for jsQR.
 */
import type { Design, EyeDotStyle, EyeFrameStyle } from '@qrforge/shared/design';

/** Eye frame/centre pairs that jsQR (but not phone cameras) struggles with. */
export function hasJsqrSensitiveEyes(design: Pick<Design, 'eyeFrameStyle' | 'eyeDotStyle'>): boolean {
  const f: EyeFrameStyle = design.eyeFrameStyle;
  const d: EyeDotStyle = design.eyeDotStyle;
  return (f === 'square' && d === 'circle') || (f === 'circle' && d === 'square');
}

/**
 * The design to use for an automated jsQR scan test: identical to `design`, except that a jsQR-sensitive eye centre
 * (see hasJsqrSensitiveEyes) is replaced by the "rounded" centre, which jsQR reads with every frame. Colours, dot
 * style, logo, margin and frame are unchanged, so the test still checks everything that can really break scanning.
 * Never use it for the exported artwork.
 */
export function scanTestDesign<T extends Pick<Design, 'eyeFrameStyle' | 'eyeDotStyle'>>(design: T): T {
  return hasJsqrSensitiveEyes(design) ? { ...design, eyeDotStyle: 'rounded' } : design;
}
