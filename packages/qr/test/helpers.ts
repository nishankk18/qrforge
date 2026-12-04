/**
 * Test helpers: rasterise SVG with resvg and decode with jsQR; build small PNG logos in memory.
 */
import { Resvg } from '@resvg/resvg-js';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';

/** Width used for decode tests (SPEC: 600 px). */
export const DECODE_WIDTH = 600;

/**
 * Rasterises an SVG (on white) and returns the decoded QR payload, or null.
 * `fonts: true` loads system fonts so captions are really drawn (slower; used for frame tests).
 */
export function decodeSvg(svg: string, width = DECODE_WIDTH, opts: { fonts?: boolean } = {}): string | null {
  const img = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    background: '#FFFFFF',
    font: { loadSystemFonts: opts.fonts === true },
  }).render();
  const data = new Uint8ClampedArray(img.pixels.buffer, img.pixels.byteOffset, img.pixels.byteLength);
  return jsQR(data, img.width, img.height)?.data ?? null;
}

/**
 * A small PNG "logo" as a data URL: a coloured square with a white inner ring and a dark centre — busy enough to
 * look like a real logo to the decoder (it is not a flat block the binariser can ignore).
 */
export function makeLogoDataUrl(size = 48, color: [number, number, number] = [31, 111, 80]): string {
  const png = new PNG({ width: size, height: size });
  const mid = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const d = Math.max(Math.abs(x - mid), Math.abs(y - mid)) / (size / 2);
      let rgb: [number, number, number] = color;
      if (d > 0.45 && d < 0.6) rgb = [255, 255, 255];
      else if (d <= 0.25) rgb = [23, 23, 27];
      png.data[i] = rgb[0];
      png.data[i + 1] = rgb[1];
      png.data[i + 2] = rgb[2];
      png.data[i + 3] = 255;
    }
  }
  return `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
}

/**
 * Independent check of the drawing itself: rasterises the SVG and reads the pixel at every data module's centre
 * (positions come from the scene, so no locator is involved). Returns the number of data modules whose colour does
 * not match the matrix. Eyes and alignment patterns (drawn as stylised shapes) are skipped; so are cells for which
 * `skip` returns true (e.g. a logo hole).
 */
export function moduleMismatches(
  svg: string,
  scene: { width: number; modules: { x: number; y: number; unit: number } },
  matrix: boolean[][],
  skip: (r: number, c: number) => boolean,
  width = DECODE_WIDTH,
): number {
  const img = new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: '#FFFFFF' }).render();
  const px = img.pixels;
  const s = width / scene.width;
  let bad = 0;
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (skip(r, c)) continue;
      const x = Math.floor((scene.modules.x + (c + 0.5) * scene.modules.unit) * s);
      const y = Math.floor((scene.modules.y + (r + 0.5) * scene.modules.unit) * s);
      const i = (y * img.width + x) * 4;
      const dark = (px[i] + px[i + 1] + px[i + 2]) / 3 < 128;
      if (dark !== matrix[r][c]) bad++;
    }
  }
  return bad;
}

/** Count of `needle` in `haystack`. */
export function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}
