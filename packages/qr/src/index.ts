/**
 * @qrforge/qr — QR matrix + styled SVG/EPS renderer (pure TS; runs in browsers, Node and Workers).
 *
 * Public API (see README.md):
 * - getMatrix(data, ecc) / isEyeModule(row, col, size)
 * - renderSvg(data, design, { size?, logoHref? }) → standalone SVG string
 * - renderEps(data, design, { sizePt? }) → EPS string
 * - renderDimensions(design, width) → output size (frames add height)
 * - contrastRatio / relativeLuminance / MIN_CONTRAST
 * - scannabilityWarnings(design) → string[]; scannabilityIssues(design) → structured issues
 * - scanTestDesign(design) → variant for automated jsQR scan tests (see scan-test.ts)
 */
export { contrastRatio, relativeLuminance } from './color';
export { DEFAULT_EPS_SIZE, renderEps, type RenderEpsOptions } from './eps';
export {
  QrDataTooLongError,
  alignmentCenters,
  getMatrix,
  isEyeModule,
  isProtectedModule,
  versionOf,
  type Ecc,
  type QrMatrix,
} from './matrix';
export { designHasLogo, effectiveEcc } from './resolve';
export { hasJsqrSensitiveEyes, scanTestDesign } from './scan-test';
export { renderDimensions, type Dimensions } from './scene';
export { DEFAULT_RENDER_SIZE, renderSvg, type RenderSvgOptions } from './svg';
export {
  MAX_LOGO_SIZE_FOR_ECC,
  MIN_CONTRAST,
  scannabilityIssues,
  scannabilityWarnings,
  type ScannabilityIssue,
  type ScannabilityIssueId,
} from './warnings';
