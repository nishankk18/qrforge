/**
 * End-to-end check of the scan-test pipeline minus the browser canvas: preview payload → safeRenderSvg (with the
 * jsQR-safe test design) → raster (resvg, standing in for <canvas>) → jsQR → payloadsMatch.
 * Uses @resvg/resvg-js from the QR package's dev dependencies; skipped if the native module is unavailable.
 */
import { DEFAULT_DESIGN, QR_TYPES, QR_TYPE_IDS, QR_TYPE_SAMPLES, normalizeDesign, type DesignInput } from '@qrforge/shared';
import { scanTestDesign } from '@qrforge/qr';
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { previewPayload, safeRenderSvg } from '../src/app/lib/render';
import { TEST_SIZE, payloadsMatch } from '../src/app/lib/scannability';

type ResvgCtor = typeof import('@resvg/resvg-js').Resvg;
let Resvg: ResvgCtor | null = null;
try {
  ({ Resvg } = await import('@resvg/resvg-js'));
} catch {
  Resvg = null;
}

function decode(svg: string, width = TEST_SIZE): string | null {
  const img = new Resvg!(svg, { fitTo: { mode: 'width', value: width }, background: '#FFFFFF' }).render();
  const data = new Uint8ClampedArray(img.pixels.buffer, img.pixels.byteOffset, img.pixels.byteLength);
  return jsQR(data, img.width, img.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
}

const STATIC_TYPES = QR_TYPE_IDS.filter((t) => QR_TYPES[t].modes.includes('static'));

describe.runIf(!!Resvg)('scan pipeline round-trip', () => {
  it.each(STATIC_TYPES)('%s: static sample payload decodes exactly', (type) => {
    const p = previewPayload(type, 'static', QR_TYPE_SAMPLES[type] as Record<string, unknown>, null, 'https://q.example');
    expect(p.placeholder).toBe(false);
    const r = safeRenderSvg(p.payload, JSON.parse(JSON.stringify(DEFAULT_DESIGN)), { size: TEST_SIZE });
    expect(r.ok).toBe(true);
    if (r.ok) expect(payloadsMatch(decode(r.svg), p.payload)).toBe(true);
  });

  const designs: [string, DesignInput][] = [
    ['rounded dots + circle eyes', { dotStyle: 'rounded', eyeFrameStyle: 'circle', eyeDotStyle: 'circle' }],
    ['classy dots + square frame / circle centre (jsQR-sensitive)', { dotStyle: 'classy', eyeFrameStyle: 'square', eyeDotStyle: 'circle' }],
    ['gradient + eye colour', { gradient: { type: 'linear', from: '#17171B', to: '#1F6F50', rotation: 45 }, eyeColor: '#2B4C9B' }],
    ['caption frame', { frame: { style: 'caption', text: 'SCAN ME', color: '#17171B', textColor: '#FFFFFF' } }],
    ['transparent background', { transparentBg: true }],
  ];

  it.each(designs)('dynamic placeholder decodes with %s', (_label, input) => {
    const p = previewPayload('url', 'dynamic', {}, null, 'https://q.example');
    const r = safeRenderSvg(p.payload, scanTestDesign(normalizeDesign(input)), { size: TEST_SIZE });
    expect(r.ok).toBe(true);
    if (r.ok) expect(payloadsMatch(decode(r.svg), p.payload)).toBe(true);
  });

  it('reports a mismatch for a different payload', () => {
    const r = safeRenderSvg('https://q.example/aaaaaaa', JSON.parse(JSON.stringify(DEFAULT_DESIGN)), { size: TEST_SIZE });
    expect(r.ok).toBe(true);
    if (r.ok) expect(payloadsMatch(decode(r.svg), 'https://q.example/bbbbbbb')).toBe(false);
  });
});
