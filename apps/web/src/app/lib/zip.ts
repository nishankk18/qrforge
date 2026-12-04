/**
 * "Download all as ZIP" for bulk results: one PNG or SVG per code (named after the code) plus `codes.csv` with
 * the short links. Rendering uses @qrforge/qr in the browser; jszip is loaded on demand (only when a ZIP is built).
 *
 * Logos: an SVG drawn into a canvas cannot load external images, so logos are fetched once per key (the /f/*
 * route sends CORS *) and inlined as data URLs. A logo that fails to load is left out (the code still scans).
 */
import { renderSvg } from '@qrforge/qr';
import { QR_TYPES, safeFileName, type Design } from '@qrforge/shared';
import type { Code } from '@qrforge/shared/api';
import { fileUrl } from '../api/client';
import { toCsv } from './csv';

export type ZipImageFormat = 'png' | 'svg';

export const ZIP_PNG_SIZES = [512, 1024, 2048] as const;

export interface CodesZipOptions {
  format: ZipImageFormat;
  /** PNG width in px (default 1024). */
  size?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

/**
 * Unique, filesystem-safe names: ['Menu', 'Menu', ''] → ['menu.png', 'menu-2.png', 'qr-code.png'].
 * Every emitted name is checked against all names emitted so far, so a generated `menu-2` never collides with a
 * code whose own name is "Menu 2" (JSZip would silently overwrite the earlier file).
 */
export function uniqueFileNames(names: readonly string[], ext: string): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const base = safeFileName(name);
    let file = `${base}.${ext}`;
    for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${base}-${n}.${ext}`;
    taken.add(file.toLowerCase());
    return file;
  });
}

/** Manifest listing every code in the ZIP (formula-safe via toCsv). */
export function codesManifestCsv(codes: readonly Code[], files: readonly string[]): string {
  return toCsv([
    ['file', 'name', 'type', 'mode', 'short_link', 'encoded_content', 'tags'],
    ...codes.map((c, i) => [
      files[i],
      c.name,
      QR_TYPES[c.type]?.label ?? c.type,
      c.mode,
      c.shortUrl ?? '',
      c.qrPayload,
      c.tags.join('; '),
    ]),
  ]);
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'));
    reader.readAsDataURL(blob);
  });
}

/** Data URL of a design's logo (cached per key/url); undefined when there is none or it can't be loaded. */
async function logoHref(
  design: Design,
  cache: Map<string, Promise<string | undefined>>,
): Promise<string | undefined> {
  const src = design.logo?.url || (design.logo?.key ? fileUrl(design.logo.key) : '');
  if (!src) return undefined;
  if (src.startsWith('data:')) return src;
  let pending = cache.get(src);
  if (!pending) {
    pending = fetch(src, { mode: 'cors', credentials: 'omit' })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then(blobToDataUrl)
      .catch(() => undefined);
    cache.set(src, pending);
  }
  return pending;
}

/** Pixel size declared by a rendered SVG (width/height attributes, else viewBox). */
export function svgSize(svg: string): { width: number; height: number } {
  const w = /<svg[^>]*\swidth="([\d.]+)"/.exec(svg);
  const h = /<svg[^>]*\sheight="([\d.]+)"/.exec(svg);
  if (w && h) return { width: Number(w[1]), height: Number(h[1]) };
  const vb = /viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  if (vb) return { width: Number(vb[1]), height: Number(vb[2]) };
  return { width: 1024, height: 1024 };
}

/** Rasterises an SVG string to a PNG blob at its own pixel size. */
export async function svgToPngBlob(svg: string): Promise<Blob> {
  const { width, height } = svgSize(svg);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not draw the QR code'));
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width);
    canvas.height = Math.round(height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Your browser cannot create images');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not create the PNG'))), 'image/png'),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Builds the ZIP: `<code-name>.png|svg` for every code + `codes.csv`. Renders one code at a time so large
 * batches don't hold hundreds of canvases in memory; progress is reported after each file.
 */
export async function buildCodesZip(codes: readonly Code[], opts: CodesZipOptions): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const size = opts.size ?? 1024;
  const files = uniqueFileNames(
    codes.map((c) => c.name),
    opts.format,
  );
  const logos = new Map<string, Promise<string | undefined>>();

  for (let i = 0; i < codes.length; i++) {
    throwIfAborted(opts.signal);
    const code = codes[i];
    const svg = renderSvg(code.qrPayload, code.design, {
      size,
      logoHref: await logoHref(code.design, logos),
    });
    zip.file(files[i], opts.format === 'svg' ? svg : await svgToPngBlob(svg));
    opts.onProgress?.(i + 1, codes.length);
    // yield so the progress bar can paint between codes
    await new Promise((r) => setTimeout(r, 0));
  }

  zip.file('codes.csv', `\uFEFF${codesManifestCsv(codes, files)}`);
  throwIfAborted(opts.signal);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
