import { DEFAULT_DESIGN, type Design } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import { API_URL } from '../src/app/api/client';
import {
  PREVIEW_SLUG,
  logoSource,
  previewPayload,
  safeRenderSvg,
  svgDimensions,
  svgToDataUrl,
  uniquifySvgIds,
} from '../src/app/lib/render';

const design: Design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));

describe('uniquifySvgIds', () => {
  it('prefixes ids and every reference to them', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="qf-grad"/><clipPath id="c.1"/></defs>' +
      '<path fill="url(#qf-grad)" clip-path="url(#c.1)"/><use href="#qf-grad"/><use xlink:href="#c.1"/></svg>';
    const out = uniquifySvgIds(svg, 'p1');
    expect(out).toContain('id="p1-qf-grad"');
    expect(out).toContain('id="p1-c.1"');
    expect(out).toContain('url(#p1-qf-grad)');
    expect(out).toContain('url(#p1-c.1)');
    expect(out).toContain('href="#p1-qf-grad"');
    expect(out).toContain('xlink:href="#p1-c.1"');
    expect(out).not.toContain('url(#qf-grad)');
    expect(out).not.toContain('id="qf-grad"');
  });

  it('leaves SVGs without ids untouched', () => {
    const svg = '<svg><rect width="1" height="1"/></svg>';
    expect(uniquifySvgIds(svg, 'x')).toBe(svg);
  });
});

describe('svg helpers', () => {
  it('reads dimensions from attributes or the viewBox', () => {
    expect(svgDimensions('<svg xmlns="x" width="512" height="594" viewBox="0 0 1 1">')).toEqual({ width: 512, height: 594 });
    expect(svgDimensions('<svg viewBox="0 0 300 360"></svg>')).toEqual({ width: 300, height: 360 });
    expect(svgDimensions('<svg></svg>')).toEqual({ width: 1024, height: 1024 });
  });

  it('builds data URLs that decode back to the SVG', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>a & b #1</text></svg>';
    const url = svgToDataUrl(svg);
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(decodeURIComponent(url.split(',').slice(1).join(','))).toBe(svg);
  });
});

describe('logoSource', () => {
  it('resolves keys to the file host and passes URLs through', () => {
    expect(logoSource(design)).toBeNull();
    expect(logoSource({ logo: { key: 'o/org1/logo.png', size: 0.2, excavate: true } })).toBe(`${API_URL}/f/o/org1/logo.png`);
    expect(logoSource({ logo: { url: 'https://cdn.example/l.png', size: 0.2, excavate: true } })).toBe('https://cdn.example/l.png');
  });
});

describe('safeRenderSvg', () => {
  it('renders a normal payload', () => {
    const r = safeRenderSvg('https://example.com', design, { size: 256 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.svg.startsWith('<svg')).toBe(true);
  });

  it('reports the real output size (frames add height)', () => {
    const framed = { ...design, frame: { style: 'caption' as const, text: 'SCAN ME', color: '#17171B', textColor: '#FFFFFF' } };
    const r = safeRenderSvg('https://example.com', framed, { size: 400 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const d = svgDimensions(r.svg);
      expect(d.width).toBe(400);
      expect(d.height).toBeGreaterThan(400);
    }
  });

  it('never throws for empty or oversized payloads', () => {
    expect(safeRenderSvg('', design).ok).toBe(false);
    const huge = safeRenderSvg('x'.repeat(8000), { ...design, ecc: 'H' });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.error.length).toBeGreaterThan(0);
  });
});

describe('previewPayload', () => {
  const base = 'https://q.example';

  it('uses the saved payload when there is one', () => {
    expect(previewPayload('url', 'dynamic', {}, 'https://q.example/Ab3dE9x', base)).toEqual({
      payload: 'https://q.example/Ab3dE9x',
      placeholder: false,
    });
  });

  it('uses a same-length placeholder short link for unsaved dynamic codes', () => {
    const r = previewPayload('menu', 'dynamic', {}, null, base);
    expect(r).toEqual({ payload: `${base}/${PREVIEW_SLUG}`, placeholder: true });
    expect(PREVIEW_SLUG).toHaveLength(7);
    // dynamic-only types are always dynamic, whatever mode is passed
    expect(previewPayload('pdf', 'static', {}, null, base).payload).toBe(`${base}/${PREVIEW_SLUG}`);
  });

  it('encodes valid static content and falls back to the sample while incomplete', () => {
    expect(previewPayload('text', 'static', { text: 'Hello there' }, null, base)).toEqual({
      payload: 'Hello there',
      placeholder: false,
    });
    expect(previewPayload('wifi', 'static', { ssid: 'Guest', encryption: 'nopass' }, null, base).payload).toBe(
      'WIFI:T:nopass;S:Guest;;',
    );
    const incomplete = previewPayload('vcard', 'static', { firstName: '' }, null, base);
    expect(incomplete.placeholder).toBe(true);
    expect(incomplete.payload).toMatch(/^BEGIN:VCARD/);
  });

  it('previews link types as short links even when static is asked for (they are dynamic-only)', () => {
    for (const type of ['url', 'email', 'sms', 'phone', 'location', 'whatsapp'] as const) {
      expect(previewPayload(type, 'static', {}, null, base)).toEqual({
        payload: `${base}/${PREVIEW_SLUG}`,
        placeholder: true,
      });
    }
    // a saved static code of those types (made before the rule) still shows its own printed payload
    expect(previewPayload('url', 'static', {}, 'https://example.com', base)).toEqual({
      payload: 'https://example.com',
      placeholder: false,
    });
  });
});
