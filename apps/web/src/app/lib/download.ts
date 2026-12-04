/**
 * QR downloads: PNG (canvas), SVG, PDF (jsPDF + svg2pdf.js, loaded on demand) and EPS (vector, from @qrforge/qr).
 *
 * Pure helpers (unit-tested): file names, paper sizes, the print-size guide (min size ≈ scan distance ÷ 10) and
 * page placement. Browser helpers build the files and trigger the download.
 */
import { renderEps } from '@qrforge/qr';
import { safeFileName, type Design } from '@qrforge/shared';
import { saveBlob } from '../api/client';
import { resolveLogoHref, safeRenderSvg, svgDimensions, svgToCanvas } from './render';

// ───────────────────────── file names ─────────────────────────

export const PNG_SIZES = [512, 1024, 2048, 4096] as const;
export type PngSize = (typeof PNG_SIZES)[number];
export const DEFAULT_PNG_SIZE: PngSize = 1024;

export const DOWNLOAD_FORMATS = ['png', 'svg', 'pdf', 'eps'] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

/** `Spring menu · table cards` → `spring-menu-table-cards` (accents removed, max 60 chars, never empty). */
export function slugifyFileName(name: string, fallback = 'qr-code'): string {
  return safeFileName(name ?? '', fallback);
}

/** `spring-menu-1024.png`, `spring-menu-a4.pdf`, `spring-menu.svg`. */
export function downloadFileName(name: string, ext: DownloadFormat | string, variant?: string | number): string {
  const base = slugifyFileName(name);
  const v = variant === undefined ? '' : slugifyFileName(String(variant), '');
  return `${base}${v ? `-${v}` : ''}.${ext.replace(/^\./, '')}`;
}

// ───────────────────────── paper & print size ─────────────────────────

export type PaperId = 'a4' | 'letter' | 'custom';
export type Orientation = 'portrait' | 'landscape';

export const PAPER_SIZES: Record<Exclude<PaperId, 'custom'>, { label: string; widthMm: number; heightMm: number }> = {
  a4: { label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297 },
  letter: { label: 'US Letter (8.5 × 11 in)', widthMm: 215.9, heightMm: 279.4 },
};

/** Custom page limits (mm). */
export const CUSTOM_PAGE_MIN_MM = 20;
export const CUSTOM_PAGE_MAX_MM = 1200;
/** Smallest QR size we ever recommend (2 cm) — below that phones struggle regardless of distance. */
export const MIN_PRINT_SIZE_MM = 20;
/** Default white margin kept around the code on PDF pages. */
export const PAGE_MARGIN_MM = 10;

export interface PageSize {
  widthMm: number;
  heightMm: number;
}

/** Page size in mm for a paper choice (custom sizes are clamped to sane limits). */
export function pageSizeMm(
  paper: PaperId,
  orientation: Orientation = 'portrait',
  custom?: { widthMm: number; heightMm: number },
): PageSize {
  if (paper === 'custom') {
    const clampMm = (v: number) =>
      Number.isFinite(v) ? Math.min(CUSTOM_PAGE_MAX_MM, Math.max(CUSTOM_PAGE_MIN_MM, v)) : 100;
    return { widthMm: clampMm(custom?.widthMm ?? 100), heightMm: clampMm(custom?.heightMm ?? 100) };
  }
  const p = PAPER_SIZES[paper];
  const [short, long] = [Math.min(p.widthMm, p.heightMm), Math.max(p.widthMm, p.heightMm)];
  return orientation === 'landscape' ? { widthMm: long, heightMm: short } : { widthMm: short, heightMm: long };
}

export interface ScanDistance {
  id: string;
  label: string;
  /** Typical scanning distance in metres. */
  meters: number;
  example: string;
}

/** Presets for the print-size helper. */
export const SCAN_DISTANCES: ScanDistance[] = [
  { id: 'hand', label: 'In your hand', meters: 0.25, example: 'Business cards, labels, packaging' },
  { id: 'table', label: 'On a table', meters: 0.5, example: 'Menus, flyers, table tents' },
  { id: 'wall', label: 'On a wall nearby', meters: 1, example: 'Posters, shop windows' },
  { id: 'room', label: 'Across a room', meters: 2.5, example: 'Large posters, signs' },
  { id: 'street', label: 'From the street', meters: 5, example: 'Banners, vehicles' },
];

/** Module count at which the "distance ÷ 10" rule of thumb holds (about a version-4 code). */
export const REFERENCE_MODULES = 33;

/**
 * Recommended minimum printed width (mm) for a scanning distance: ≈ distance ÷ 10 (SPEC §12).
 * Denser codes (more modules than a typical short link) need proportionally more space. Rounded up to 5 mm,
 * never below 2 cm.
 */
export function recommendedPrintSizeMm(distanceMeters: number, modules?: number): number {
  const d = Number.isFinite(distanceMeters) && distanceMeters > 0 ? distanceMeters : 0.5;
  let mm = (d * 1000) / 10;
  if (modules && modules > REFERENCE_MODULES) mm *= modules / REFERENCE_MODULES;
  return Math.max(MIN_PRINT_SIZE_MM, Math.ceil(mm / 5) * 5);
}

/** Largest code width (mm) that fits on a page with margins, given the code's height/width ratio. */
export function maxQrWidthMm(page: PageSize, aspect = 1, marginMm = PAGE_MARGIN_MM): number {
  const w = page.widthMm - marginMm * 2;
  const h = (page.heightMm - marginMm * 2) / (aspect > 0 ? aspect : 1);
  return Math.max(1, Math.floor(Math.min(w, h) * 10) / 10);
}

export interface Placement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** True when the requested width had to be reduced to fit the page. */
  shrunk: boolean;
}

/** Centres a code of `widthMm` (height = width × aspect) on the page, shrinking it when it does not fit. */
export function placeOnPage(page: PageSize, widthMm: number, aspect = 1, marginMm = PAGE_MARGIN_MM): Placement {
  const max = maxQrWidthMm(page, aspect, marginMm);
  const requested = Number.isFinite(widthMm) && widthMm > 0 ? widthMm : max;
  const width = Math.min(requested, max);
  const height = width * aspect;
  return {
    x: (page.widthMm - width) / 2,
    y: (page.heightMm - height) / 2,
    width,
    height,
    shrunk: requested > max + 1e-9,
  };
}

/** `30 mm (3 cm · 1.2 in)` */
export function formatPrintSize(mm: number): string {
  const cm = Math.round(mm) / 10;
  const inches = Math.round((mm / 25.4) * 10) / 10;
  return `${Math.round(mm)} mm (${cm} cm · ${inches} in)`;
}

// ───────────────────────── browser: build & save files ─────────────────────────

/** Standalone SVG with the logo embedded (original file, so vector logos stay vector). */
export async function buildSvgFile(payload: string, design: Design, size = 1024): Promise<string> {
  const logo = await resolveLogoHref(design, 'original');
  const r = safeRenderSvg(payload, design, { size, logoHref: logo.failed ? undefined : logo.href });
  if (!r.ok) throw new Error(r.error);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${r.svg}`;
}

/** PNG blob `size` px wide (taller when the frame adds a caption). Transparent backgrounds stay transparent. */
export async function renderPngBlob(payload: string, design: Design, size: number): Promise<Blob> {
  const logo = await resolveLogoHref(design, 'png', Math.min(2048, Math.ceil(size * 0.4)));
  const r = safeRenderSvg(payload, design, { size, logoHref: logo.failed ? undefined : logo.href });
  if (!r.ok) throw new Error(r.error);
  const canvas = await svgToCanvas(r.svg, size);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  // Browsers return null when the canvas is larger than they allow (e.g. iOS Safari above ~16 megapixels).
  if (!blob) throw new Error('This size is too large for your browser. Try a smaller size.');
  return blob;
}

export async function downloadPng(payload: string, design: Design, name: string, size: number): Promise<void> {
  saveBlob(await renderPngBlob(payload, design, size), downloadFileName(name, 'png', size));
}

export async function downloadSvg(payload: string, design: Design, name: string): Promise<void> {
  const svg = await buildSvgFile(payload, design);
  saveBlob(new Blob([svg], { type: 'image/svg+xml' }), downloadFileName(name, 'svg'));
}

/** EPS text (vector; logos are omitted and gradients approximated by the renderer). */
export function buildEpsFile(payload: string, design: Design, sizePt = 288): string {
  return renderEps(payload, design, { sizePt });
}

export function downloadEps(payload: string, design: Design, name: string): void {
  const eps = buildEpsFile(payload, design);
  saveBlob(new Blob([eps], { type: 'application/postscript' }), downloadFileName(name, 'eps'));
}

export interface PdfOptions {
  paper: PaperId;
  orientation: Orientation;
  /** Used when paper = custom. */
  custom?: { widthMm: number; heightMm: number };
  /** Printed width of the code in mm (shrunk to fit the page when needed). */
  qrWidthMm: number;
}

/** Vector PDF with the code centred on the page. jsPDF and svg2pdf.js are loaded on demand. */
export async function renderPdfBlob(payload: string, design: Design, opts: PdfOptions): Promise<Blob> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')]);
  // jsPDF cannot embed SVG images, so the logo goes in as a PNG.
  const logo = await resolveLogoHref(design, 'png', 1024);
  const r = safeRenderSvg(payload, design, { size: 1024, logoHref: logo.failed ? undefined : logo.href });
  if (!r.ok) throw new Error(r.error);
  const dims = svgDimensions(r.svg);
  const page = pageSizeMm(opts.paper, opts.orientation, opts.custom);
  const place = placeOnPage(page, opts.qrWidthMm, dims.height / dims.width);

  const doc = new jsPDF({
    unit: 'mm',
    format: [page.widthMm, page.heightMm],
    orientation: page.widthMm > page.heightMm ? 'landscape' : 'portrait',
    compress: true,
  });
  doc.setProperties({ title: 'QR code', creator: 'QRForge' });

  // svg2pdf needs a real element; attach it off-screen so text metrics (frame caption) can be measured.
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:0;height:0;overflow:hidden;';
  const parsed = new DOMParser().parseFromString(r.svg, 'image/svg+xml');
  const svgEl = document.importNode(parsed.documentElement, true);
  host.appendChild(svgEl);
  document.body.appendChild(host);
  try {
    await svg2pdf(svgEl, doc, { x: place.x, y: place.y, width: place.width, height: place.height });
  } finally {
    host.remove();
  }
  return doc.output('blob');
}

export async function downloadPdf(payload: string, design: Design, name: string, opts: PdfOptions): Promise<void> {
  const blob = await renderPdfBlob(payload, design, opts);
  saveBlob(blob, downloadFileName(name, 'pdf', opts.paper === 'custom' ? 'print' : opts.paper));
}
