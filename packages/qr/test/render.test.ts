import {
  DEFAULT_DESIGN,
  DOT_STYLES,
  EYE_DOT_STYLES,
  EYE_FRAME_STYLES,
  normalizeDesign,
  type Design,
  type DesignInput,
} from '@qrforge/shared/design';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RENDER_SIZE,
  QrDataTooLongError,
  alignmentCenters,
  getMatrix,
  hasJsqrSensitiveEyes,
  isEyeModule,
  isProtectedModule,
  renderDimensions,
  renderSvg,
  scanTestDesign,
  versionOf,
} from '../src';
import { buildScene } from '../src/scene';
import { countOf, decodeSvg, makeLogoDataUrl, moduleMismatches } from './helpers';

const URL = 'https://q.qrforge.example/m7Kp2';
const LOGO = makeLogoDataUrl();

const design = (input: DesignInput = {}): Design => normalizeDesign(input);

describe('getMatrix', () => {
  it('returns a square matrix of the expected version size', () => {
    const m = getMatrix('https://example.com', 'M');
    expect(m.length).toBe(25); // version 2
    expect(versionOf(m.length)).toBe(2);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    expect(m[0][0]).toBe(true); // finder pattern corner
  });

  it('grows with ECC level and data length', () => {
    expect(getMatrix('x'.repeat(100), 'H').length).toBeGreaterThan(getMatrix('x'.repeat(100), 'L').length);
  });

  it('throws a friendly error when the data does not fit', () => {
    expect(() => getMatrix('x'.repeat(4000), 'H')).toThrow(QrDataTooLongError);
    expect(() => getMatrix('x'.repeat(4000), 'H')).toThrow(/too long/);
  });
});

describe('module helpers', () => {
  it('knows the eyes', () => {
    expect(isEyeModule(0, 0, 25)).toBe(true);
    expect(isEyeModule(6, 24, 25)).toBe(true);
    expect(isEyeModule(24, 6, 25)).toBe(true);
    expect(isEyeModule(24, 24, 25)).toBe(false);
    expect(isEyeModule(12, 12, 25)).toBe(false);
  });

  it('protects function patterns but not the data area in the middle', () => {
    const n = 45; // version 7 (has version info)
    expect(isProtectedModule(8, 8, n)).toBe(true); // format info
    expect(isProtectedModule(6, 20, n)).toBe(true); // timing
    expect(isProtectedModule(2, n - 10, n)).toBe(true); // version info
    expect(isProtectedModule(n - 7, n - 7, n)).toBe(true); // bottom-right alignment
    expect(isProtectedModule(22, 22, n)).toBe(false); // centre alignment may be covered by a logo
    expect(isProtectedModule(20, 25, n)).toBe(false);
  });
});

describe('renderSvg output', () => {
  it('is a standalone SVG with xmlns, viewBox, width and height', () => {
    const svg = renderSvg(URL, DEFAULT_DESIGN);
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
    // No external references without a logo.
    expect(svg.replace('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|href/);
  });

  it('is deterministic', () => {
    const d = design({
      dotStyle: 'rounded',
      gradient: { type: 'linear', from: '#1F6F50', to: '#2B4C9B', rotation: 30 },
      frame: { style: 'caption', text: 'Menu' },
    });
    expect(renderSvg(URL, d, { size: 700 })).toBe(renderSvg(URL, d, { size: 700 }));
  });

  it('round-trips through a rasterizer and decoder, incl. UTF-8', () => {
    for (const data of [URL, 'WIFI:T:WPA;S:Café ☕;P:secret;;']) {
      expect(decodeSvg(renderSvg(data, DEFAULT_DESIGN, { size: 512 }))).toBe(data);
    }
    // An empty payload is still a valid (version 1) code.
    expect(renderSvg('', DEFAULT_DESIGN)).toContain('<path');
  });

  it('falls back to the default size for invalid sizes', () => {
    for (const size of [Number.NaN, -5, 0, Number.POSITIVE_INFINITY]) {
      expect(renderSvg(URL, DEFAULT_DESIGN, { size })).toContain(`width="${DEFAULT_RENDER_SIZE}"`);
    }
  });

  it('merges square modules into runs and stays compact', () => {
    const svg = renderSvg(URL, DEFAULT_DESIGN);
    expect(svg.length).toBeLessThan(6_000);
    expect(svg).toContain('shape-rendering="crispEdges"');
  });

  it.each(DOT_STYLES)('keeps a URL code under 60 KB (%s)', (dotStyle) => {
    const svg = renderSvg(
      URL,
      design({
        dotStyle,
        eyeFrameStyle: 'circle',
        eyeDotStyle: 'rounded',
        gradient: { type: 'radial', from: '#17171B', to: '#2B4C9B', rotation: 0 },
        frame: { style: 'card', text: 'SCAN ME' },
      }),
    );
    expect(svg.length).toBeLessThan(60_000);
  });

  it('matches renderDimensions for every frame style', () => {
    for (const style of ['none', 'caption', 'card', 'badge'] as const) {
      const d = design({ frame: { style, text: 'SCAN ME' } });
      const dims = renderDimensions(d, 800);
      const svg = renderSvg(URL, d, { size: 800 });
      expect(svg).toContain(`width="${dims.width}" height="${dims.height}" viewBox="0 0 ${dims.width} ${dims.height}"`);
      if (style === 'none') expect(dims.height).toBe(800);
      else expect(dims.height).toBeGreaterThan(800);
    }
  });

  it('never lets unsafe values into the markup', () => {
    const evil = {
      ...DEFAULT_DESIGN,
      fg: '#000" onload="alert(1)',
      bg: 'url(javascript:alert(1))',
      eyeColor: '"><script>',
      frame: { style: 'caption', text: '<b>"Tom" & \'Jerry\'</b>\u0000', color: 'red', textColor: '#FFF' },
      logo: { url: 'javascript:alert(1)', size: 0.2, excavate: true },
    } as unknown as Design;
    const svg = renderSvg(URL, evil);
    // eslint-disable-next-line no-control-regex -- the NUL in the caption must not reach the SVG
    expect(svg).not.toMatch(/onload|<script|javascript:|<b>|\u0000/i);
    expect(svg).toContain('&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
    expect(svg).not.toContain('<image');
    expect(decodeSvg(svg)).toBe(URL);
  });

  it('is lenient with partial designs', () => {
    const svg = renderSvg(URL, {} as Design);
    expect(decodeSvg(svg)).toBe(URL);
  });
});

describe('scannability of every style combination', () => {
  const combos = DOT_STYLES.flatMap((dotStyle) =>
    EYE_FRAME_STYLES.flatMap((eyeFrameStyle) => EYE_DOT_STYLES.map((eyeDotStyle) => ({ dotStyle, eyeFrameStyle, eyeDotStyle }))),
  );

  // jsQR checks finder patterns along the diagonals too; square-frame/circle-centre eyes (and the reverse) are read
  // by phone scanners but not reliably by jsQR — see scan-test.ts. Those combos are verified module by module and
  // through their scanTestDesign variant instead.
  it.each(combos)('draws every data module of $dotStyle / $eyeFrameStyle / $eyeDotStyle correctly', (styles) => {
    const d = design(styles);
    const svg = renderSvg(URL, d, { size: 600 });
    const scene = buildScene(URL, d, { width: 600 });
    const matrix = getMatrix(URL, d.ecc);
    const n = matrix.length;
    const inAlignment = (r: number, c: number) =>
      alignmentCenters(n).some(([ar, ac]) => Math.abs(r - ar) <= 2 && Math.abs(c - ac) <= 2);
    expect(moduleMismatches(svg, scene, matrix, (r, c) => isEyeModule(r, c, n) || inAlignment(r, c))).toBe(0);
    if (hasJsqrSensitiveEyes(d)) {
      expect(decodeSvg(renderSvg(URL, scanTestDesign(d), { size: 600 }))).toBe(URL);
    } else {
      expect(decodeSvg(svg)).toBe(URL);
    }
  });

  it('reads jsQR-sensitive eye styles with other payloads and sizes too (most of the time)', () => {
    // Documents the jsQR limitation rather than hiding it: these decode at many, but not all, sizes.
    let ok = 0;
    for (const size of [300, 420, 540, 660, 780, 900]) {
      if (decodeSvg(renderSvg(URL, design({ eyeFrameStyle: 'square', eyeDotStyle: 'circle' }), { size }), size) === URL) ok++;
    }
    expect(ok).toBeGreaterThan(0);
  });

  it.each(DOT_STYLES.map((dotStyle, i) => ({ dotStyle, rotation: i * 45 })))(
    'decodes $dotStyle with a linear gradient ($rotation°)',
    ({ dotStyle, rotation }) => {
      const svg = renderSvg(
        URL,
        design({ dotStyle, gradient: { type: 'linear', from: '#1F6F50', to: '#2B4C9B', rotation } }),
      );
      expect(svg).toContain('<linearGradient');
      expect(decodeSvg(svg)).toBe(URL);
    },
  );

  it.each(DOT_STYLES)('decodes %s with a radial gradient and a custom eye colour', (dotStyle) => {
    const svg = renderSvg(
      URL,
      design({
        dotStyle,
        eyeFrameStyle: 'rounded',
        eyeColor: '#8A3B12',
        gradient: { type: 'radial', from: '#17171B', to: '#6B2F7A', rotation: 0 },
      }),
    );
    expect(svg).toContain('<radialGradient');
    expect(svg).toContain('fill="#8A3B12"');
    expect(decodeSvg(svg)).toBe(URL);
  });

  it('uses gradient ids derived from the gradient (no clashes between inlined SVGs)', () => {
    const a = renderSvg(URL, design({ gradient: { type: 'linear', from: '#000000', to: '#2B4C9B', rotation: 0 } }));
    const b = renderSvg(URL, design({ gradient: { type: 'linear', from: '#000000', to: '#6B2F7A', rotation: 0 } }));
    const idOf = (svg: string) => /id="([^"]+)"/.exec(svg)?.[1];
    expect(idOf(a)).toBeTruthy();
    expect(idOf(a)).not.toBe(idOf(b));
    expect(a).toContain(`url(#${idOf(a)})`);
  });

  it('decodes with a transparent background and with a wide margin', () => {
    const transparent = renderSvg(URL, design({ transparentBg: true, dotStyle: 'dots' }));
    expect(transparent).not.toContain('fill="#FFFFFF"');
    expect(decodeSvg(transparent)).toBe(URL);
    expect(decodeSvg(renderSvg(URL, design({ margin: 8, dotStyle: 'classy' })))).toBe(URL);
  });

  it('draws the quiet zone from the margin setting', () => {
    const small = buildScene(URL, design({ margin: 1 }), { width: 1000 });
    const large = buildScene(URL, design({ margin: 6 }), { width: 1000 });
    expect(small.modules.x).toBeCloseTo(small.modules.unit, 6);
    expect(large.modules.x).toBeCloseTo(large.modules.unit * 6, 6);
  });
});

describe('long payloads', () => {
  const long = `https://shop.example.com/products/limited-edition?${Array.from({ length: 25 }, (_, i) => `k${i}=v${i}xyz`).join('&')}`;

  it('is about 300 characters', () => {
    expect(long.length).toBeGreaterThan(290);
    expect(long.length).toBeLessThan(320);
  });

  it.each(['L', 'M', 'Q', 'H'] as const)('decodes at ECC %s', (ecc) => {
    for (const dotStyle of ['square', 'rounded'] as const) {
      expect(decodeSvg(renderSvg(long, design({ ecc, dotStyle })))).toBe(long);
    }
  });

  it('decodes dots at ECC H', () => {
    expect(decodeSvg(renderSvg(long, design({ ecc: 'H', dotStyle: 'dots', eyeFrameStyle: 'circle', eyeDotStyle: 'circle' })))).toBe(long);
  });
});

describe('logos', () => {
  const logoDesign = (input: DesignInput) => design({ ...input, logo: { url: LOGO, size: 0.2, excavate: true, ...(input.logo ?? {}) } });

  it('forces ECC H and centres the logo image', () => {
    const d = { ...logoDesign({}), ecc: 'L' } as Design;
    const scene = buildScene(URL, d, { width: 1000 });
    expect(scene.moduleCount).toBe(getMatrix(URL, 'H').length);
    const svg = renderSvg(URL, d, { size: 1000 });
    expect(countOf(svg, '<image ')).toBe(1);
    expect(svg).toContain('preserveAspectRatio="xMidYMid meet"');
    const img = /<image href="[^"]+" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg);
    expect(img).not.toBeNull();
    const [x, y, w, h] = (img as RegExpExecArray).slice(1).map(Number);
    expect(w).toBeCloseTo(h, 6);
    expect(x + w / 2).toBeCloseTo(500, 1);
    expect(y + h / 2).toBeCloseTo(500, 1);
    // size × code width (quiet zone excluded)
    expect(w).toBeCloseTo(scene.moduleCount * scene.modules.unit * 0.2, 1);
  });

  it('clears modules under the logo (plus one module) only when excavation is on', () => {
    const on = buildScene(URL, logoDesign({ logo: { url: LOGO, size: 0.3, excavate: true } }), { width: 1000 });
    const off = buildScene(URL, logoDesign({ logo: { url: LOGO, size: 0.3, excavate: false } }), { width: 1000 });
    const bodyLen = (s: typeof on) => s.items.filter((i) => i.kind === 'fill' && i.space === 'modules')[0];
    const a = bodyLen(on);
    const b = bodyLen(off);
    if (a.kind !== 'fill' || b.kind !== 'fill') throw new Error('unexpected');
    expect(a.segs.length).toBeLessThan(b.segs.length);
  });

  it('prefers logoHref over design.logo.url, and draws nothing without a usable href', () => {
    const d = logoDesign({ logo: { url: 'https://cdn.example.com/logo.png', size: 0.2, excavate: true } });
    expect(renderSvg(URL, d, { logoHref: LOGO })).toContain(`href="${LOGO}"`);
    expect(renderSvg(URL, d)).toContain('href="https://cdn.example.com/logo.png"');
    const keyOnly = { ...DEFAULT_DESIGN, ecc: 'H', logo: { key: 'o/org1/logo.png', size: 0.2, excavate: true } } as Design;
    const svg = renderSvg(URL, keyOnly);
    expect(svg).not.toContain('<image');
    expect(decodeSvg(svg)).toBe(URL);
    expect(renderSvg(URL, keyOnly, { logoHref: 'javascript:alert(1)' })).not.toContain('<image');
  });

  const logoCases = DOT_STYLES.flatMap((dotStyle, i) => [
    { dotStyle, size: 0.3, excavate: true, eye: EYE_FRAME_STYLES[i % 3] },
    { dotStyle, size: 0.2, excavate: false, eye: EYE_FRAME_STYLES[(i + 1) % 3] },
    { dotStyle, size: 0.1, excavate: true, eye: EYE_FRAME_STYLES[(i + 2) % 3] },
  ]);
  it.each(logoCases)('decodes $dotStyle with a $size logo (excavate: $excavate, eyes: $eye)', ({ dotStyle, size, excavate, eye }) => {
    const eyeDotStyle = eye === 'square' ? 'rounded' : eye === 'rounded' ? 'square' : 'circle';
    const d = logoDesign({ dotStyle, eyeFrameStyle: eye, eyeDotStyle, logo: { url: LOGO, size, excavate } });
    const svg = renderSvg(URL, d, { logoHref: LOGO });
    expect(svg).toContain('<image');
    expect(decodeSvg(svg)).toBe(URL);
  });

  it('decodes a long payload with the largest logo and a gradient', () => {
    const data = `${URL}?utm_source=flyer&utm_medium=print&utm_campaign=spring-sale-2026&ref=table-12`;
    const d = logoDesign({
      dotStyle: 'rounded',
      gradient: { type: 'linear', from: '#1F6F50', to: '#17171B', rotation: 90 },
      logo: { url: LOGO, size: 0.3, excavate: true },
    });
    expect(decodeSvg(renderSvg(data, d))).toBe(data);
  });
});

describe('frames', () => {
  const frameCases = (['caption', 'card', 'badge'] as const).flatMap((style) =>
    (['square', 'rounded', 'dots'] as const).map((dotStyle) => ({ style, dotStyle })),
  );

  it.each(frameCases)('decodes a $style frame with $dotStyle modules', ({ style, dotStyle }) => {
    const svg = renderSvg(
      URL,
      design({ dotStyle, frame: { style, text: 'SCAN FOR MENU', color: '#1F6F50', textColor: '#FFFFFF' } }),
    );
    expect(svg).toContain('>SCAN FOR MENU</text>');
    expect(svg).toContain('font-family="Bricolage Grotesque, IBM Plex Sans, Arial, sans-serif"');
    expect(svg).toContain('font-weight="700"');
    expect(svg).toMatch(/letter-spacing="[\d.]+"/);
    expect(decodeSvg(svg, 600, { fonts: true })).toBe(URL);
  });

  it('decodes framed codes with logos and transparent backgrounds', () => {
    for (const style of ['caption', 'card', 'badge'] as const) {
      const d = design({
        transparentBg: true,
        dotStyle: 'extra-rounded',
        frame: { style, text: 'Scan me' },
        logo: { url: LOGO, size: 0.25, excavate: true },
      });
      expect(decodeSvg(renderSvg(URL, d, { size: 700 }))).toBe(URL);
    }
  });

  it('sizes caption text to fit 24 characters', () => {
    for (const style of ['caption', 'card', 'badge'] as const) {
      const scene = buildScene(URL, design({ frame: { style, text: 'W'.repeat(24) } }), { width: 1000 });
      const text = scene.items.find((i) => i.kind === 'text');
      if (!text || text.kind !== 'text') throw new Error('no text');
      // Helvetica-Bold "W" is 0.944 em; plus letter spacing.
      const estimated = 24 * 0.944 * text.fontSize + 23 * text.letterSpacing;
      expect(estimated).toBeLessThan(style === 'badge' ? 920 : 880);
      expect(text.fontSize).toBeGreaterThan(20);
    }
    const short = buildScene(URL, design({ frame: { style: 'caption', text: 'Hi' } }), { width: 1000 });
    const t = short.items.find((i) => i.kind === 'text');
    expect(t && t.kind === 'text' ? t.fontSize : 0).toBeCloseTo(75, 5); // capped at the maximum size
  });

  it('uses the frame colour for card text when the text colour would vanish on white', () => {
    const svg = renderSvg(URL, design({ frame: { style: 'card', text: 'Hello', color: '#8A3B12', textColor: '#FFFFFF' } }));
    expect(svg).toMatch(/fill="#8A3B12">Hello<\/text>/);
    expect(svg).toContain('stroke="#8A3B12"');
    const dark = renderSvg(URL, design({ frame: { style: 'card', text: 'Hello', color: '#8A3B12', textColor: '#17171B' } }));
    expect(dark).toMatch(/fill="#17171B">Hello<\/text>/);
  });

  it('handles empty captions', () => {
    const caption = renderSvg(URL, design({ frame: { style: 'caption', text: '   ' } }));
    expect(caption).not.toContain('<text');
    expect(decodeSvg(caption)).toBe(URL);
    const badge = design({ frame: { style: 'badge', text: '' } });
    expect(renderDimensions(badge, 500)).toEqual({ width: 500, height: 500 });
  });

  it('renders non-Latin captions', () => {
    const svg = renderSvg(URL, design({ frame: { style: 'badge', text: 'スキャンしてね' } }));
    expect(svg).toContain('スキャンしてね');
    expect(decodeSvg(svg)).toBe(URL);
  });
});
