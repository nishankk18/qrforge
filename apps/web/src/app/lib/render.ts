/**
 * QR rendering helpers for the web app (thin layer over `@qrforge/qr`).
 *
 * Pure helpers (safe in Node/tests): safeRenderSvg, uniquifySvgIds, svgDimensions, svgToDataUrl, logoSource,
 * previewPayload, PREVIEW_SLUG.
 * Browser helpers (DOM/canvas): loadImage, fetchAsDataUrl, imageToPngDataUrl, resolveLogoHref, svgToCanvas.
 *
 * Why logos are inlined as data URLs before rasterising: an SVG drawn into a <canvas> through an <img> cannot load
 * external resources, and a cross-origin bitmap would taint the canvas (no toBlob/getImageData). Fetching the logo
 * with CORS (the worker serves /f/* with `Access-Control-Allow-Origin: *`) and embedding it avoids both problems.
 */
import { QrDataTooLongError, renderSvg } from '@qrforge/qr';
import {
  QR_TYPE_SAMPLES,
  encodeStaticPayload,
  isModeAllowed,
  joinShortUrl,
  safeParseContent,
  type Design,
  type QrMode,
  type QrTypeId,
} from '@qrforge/shared';
import { SHORT_URL, fileUrl } from '../api/client';

// ───────────────────────── pure helpers ─────────────────────────

/** Default render width (px) for on-screen previews. The SVG scales, so this only affects precision. */
export const PREVIEW_RENDER_SIZE = 512;

/** 7-char placeholder slug so unsaved dynamic previews have the same density as the real short link. */
export const PREVIEW_SLUG = 'preview';

export type SvgRenderResult = { ok: true; svg: string } | { ok: false; error: string };

/** Message shown when the payload does not fit into a QR code (version 40). */
export const TOO_LONG_MESSAGE =
  'This is too much content for one QR code. Shorten it, or use a dynamic code so only a short link is encoded.';

/**
 * renderSvg that never throws. The QR library throws when data does not fit; anything else (bad design) is
 * reported as a generic error so previews can show a friendly message instead of crashing the page.
 */
export function safeRenderSvg(
  payload: string,
  design: Design,
  opts: { size?: number; logoHref?: string } = {},
): SvgRenderResult {
  if (!payload) return { ok: false, error: 'Nothing to encode yet.' };
  try {
    return { ok: true, svg: renderSvg(payload, design, opts) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err instanceof QrDataTooLongError || /overflow|too long|code length/i.test(msg)) {
      return { ok: false, error: TOO_LONG_MESSAGE };
    }
    return { ok: false, error: 'This design could not be drawn. Try resetting it.' };
  }
}

/**
 * Prefixes every `id` in an SVG string (and all references to it) so several inline SVGs on one page cannot
 * collide — e.g. two codes with different gradients both using `id="qf-grad"` would otherwise share the first one.
 */
export function uniquifySvgIds(svg: string, prefix: string): string {
  const ids = new Set<string>();
  for (const m of svg.matchAll(/\sid="([^"]+)"/g)) ids.add(m[1]);
  if (ids.size === 0) return svg;
  let out = svg;
  for (const id of ids) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = `${prefix}-${id}`;
    out = out
      .replace(new RegExp(`(\\sid=")${esc}(")`, 'g'), `$1${next}$2`)
      .replace(new RegExp(`url\\(#${esc}\\)`, 'g'), `url(#${next})`)
      .replace(new RegExp(`((?:xlink:)?href=")#${esc}(")`, 'g'), `$1#${next}$2`);
  }
  return out;
}

/** Width/height of the root <svg> (from width/height attributes, falling back to the viewBox). */
export function svgDimensions(svg: string): { width: number; height: number } {
  const root = svg.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  const attr = (name: string) => {
    const m = root.match(new RegExp(`\\s${name}="([0-9.]+)(?:px)?"`, 'i'));
    return m ? Number.parseFloat(m[1]) : Number.NaN;
  };
  let width = attr('width');
  let height = attr('height');
  if (!(width > 0) || !(height > 0)) {
    const vb = root.match(/viewBox="([^"]+)"/i)?.[1].trim().split(/[\s,]+/).map(Number);
    if (vb && vb.length === 4) {
      width = vb[2];
      height = vb[3];
    }
  }
  return { width: width > 0 ? width : 1024, height: height > 0 ? height : 1024 };
}

/** `data:image/svg+xml` URL for an SVG string (percent-encoded, works for <img src> and canvas drawing). */
export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Where the design's logo lives (absolute URL / data URL), or null when there is no logo. */
export function logoSource(design: Pick<Design, 'logo'>): string | null {
  const logo = design.logo;
  if (!logo) return null;
  if (logo.key) return fileUrl(logo.key);
  if (logo.url) return logo.url;
  return null;
}

export interface PreviewPayload {
  /** The string to encode in the preview. */
  payload: string;
  /** True when the payload is a stand-in (unsaved dynamic code or incomplete static content). */
  placeholder: boolean;
}

/**
 * The string a preview should encode:
 * - a saved code → its real `qrPayload`;
 * - dynamic → `<shortBase>/<slug>`: the chosen custom domain and ending when there are some, otherwise
 *   `<SHORT_URL>/preview` (same length as a real 7-char slug, so the density matches);
 * - static → the encoded content, or the type's sample content while the form is still incomplete.
 */
export function previewPayload(
  type: QrTypeId,
  mode: QrMode,
  content: Record<string, unknown>,
  saved?: string | null,
  shortBase: string = SHORT_URL,
  slug: string = PREVIEW_SLUG,
): PreviewPayload {
  if (saved) return { payload: saved, placeholder: false };
  if (mode === 'dynamic' || !isModeAllowed(type, 'static')) {
    return { payload: joinShortUrl(shortBase, slug.trim() || PREVIEW_SLUG), placeholder: true };
  }
  const parsed = safeParseContent(type, content);
  if (parsed.success) {
    try {
      return { payload: encodeStaticPayload(type, parsed.data), placeholder: false };
    } catch {
      /* fall through to the sample */
    }
  }
  const sample = safeParseContent(type, QR_TYPE_SAMPLES[type]);
  if (sample.success) {
    try {
      return { payload: encodeStaticPayload(type, sample.data), placeholder: true };
    } catch {
      /* ignore */
    }
  }
  return { payload: joinShortUrl(shortBase, PREVIEW_SLUG), placeholder: true };
}

// ───────────────────────── browser helpers ─────────────────────────

/** Loads an image element (CORS-enabled so it can be drawn onto a canvas without tainting it). */
export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load the image.'));
    img.src = src;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(blob);
  });
}

const dataUrlCache = new Map<string, Promise<string>>();

/** Fetches a URL (CORS) and returns it as a data URL. Cached per URL; failures are not cached. */
export function fetchAsDataUrl(url: string): Promise<string> {
  if (url.startsWith('data:')) return Promise.resolve(url);
  const cached = dataUrlCache.get(url);
  if (cached) return cached;
  const p = fetch(url, { mode: 'cors', credentials: 'omit' })
    .then((res) => {
      if (!res.ok) throw new Error(`Could not load the logo (${res.status}).`);
      return res.blob();
    })
    .then(blobToDataUrl);
  dataUrlCache.set(url, p);
  p.catch(() => dataUrlCache.delete(url));
  return p;
}

/**
 * Rasterises any image (PNG/JPEG/WebP/SVG) into a square-bounded PNG data URL of at most `maxPx` pixels.
 * Used for canvas exports and PDFs (jsPDF cannot embed SVG images).
 */
export async function imageToPngDataUrl(src: string, maxPx = 1024): Promise<string> {
  const dataUrl = await fetchAsDataUrl(src);
  const img = await loadImage(dataUrl);
  const isVector = /^data:image\/svg/i.test(dataUrl);
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  let cw = maxPx;
  let ch = maxPx;
  if (natW > 0 && natH > 0) {
    // Vector logos are drawn as large as allowed; bitmaps are only ever scaled down.
    const scale = isVector ? maxPx / Math.max(natW, natH) : Math.min(1, maxPx / Math.max(natW, natH));
    cw = Math.max(1, Math.round(natW * scale));
    ch = Math.max(1, Math.round(natH * scale));
  }
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  ctx.drawImage(img, 0, 0, cw, ch);
  return canvas.toDataURL('image/png');
}

/** Neutral grey square used when the real logo cannot be loaded (keeps the scan test pessimistic). */
export const LOGO_PLACEHOLDER =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="8" fill="#8A877F"/></svg>',
  );

export interface ResolvedLogo {
  /** href for renderSvg (data URL), undefined when the design has no logo. */
  href?: string;
  /** True when the logo could not be loaded and the placeholder is used instead. */
  failed: boolean;
}

/**
 * Logo href safe for canvas/PDF use.
 * - `original`: the file itself as a data URL (keeps SVG logos vector — for SVG downloads);
 * - `png`: rasterised PNG data URL (canvas, PDF).
 */
export async function resolveLogoHref(
  design: Pick<Design, 'logo'>,
  format: 'original' | 'png' = 'png',
  maxPx = 1024,
): Promise<ResolvedLogo> {
  const src = logoSource(design);
  if (!src) return { failed: false };
  try {
    const href = format === 'png' ? await imageToPngDataUrl(src, maxPx) : await fetchAsDataUrl(src);
    return { href, failed: false };
  } catch {
    return { href: LOGO_PLACEHOLDER, failed: true };
  }
}

/**
 * Draws an SVG string onto a new canvas `width` px wide (height keeps the SVG's aspect ratio).
 * `background` fills the canvas first (use white for decoding; omit to keep transparency).
 */
export async function svgToCanvas(
  svg: string,
  width: number,
  background?: string,
): Promise<HTMLCanvasElement> {
  const dims = svgDimensions(svg);
  const height = Math.round((width * dims.height) / dims.width);
  const img = await loadImage(svgToDataUrl(svg));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.drawImage(img, 0, 0, width, height);
  return canvas;
}
