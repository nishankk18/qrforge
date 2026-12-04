import {
  DEFAULT_DESIGN,
  DOT_STYLES,
  normalizeDesign,
  type DesignInput,
  type DotStyle,
  type EyeDotStyle,
  type EyeFrameStyle,
  type FrameStyle,
} from '@qrforge/shared/design';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EPS_SIZE, renderDimensions, renderEps } from '../src';
import { countOf, decodeSvg, makeLogoDataUrl } from './helpers';
import { epsToSvg } from './ps';

const URL = 'https://q.qrforge.example/m7Kp2';
const design = (input: DesignInput = {}) => normalizeDesign(input);

describe('renderEps structure', () => {
  it('writes a valid EPS 3.0 header, prolog and trailer', () => {
    const eps = renderEps(URL, DEFAULT_DESIGN);
    const lines = eps.split('\n');
    expect(lines[0]).toBe('%!PS-Adobe-3.0 EPSF-3.0');
    expect(lines[1]).toBe(`%%BoundingBox: 0 0 ${DEFAULT_EPS_SIZE} ${DEFAULT_EPS_SIZE}`);
    expect(eps).toContain(`%%HiResBoundingBox: 0 0 ${DEFAULT_EPS_SIZE} ${DEFAULT_EPS_SIZE}`);
    expect(eps).toContain('%%Creator: QRForge');
    expect(eps).toContain('%%LanguageLevel: 2');
    expect(eps).toContain('%%EndComments');
    expect(eps).toContain('%%BeginProlog');
    expect(eps).toContain('%%EndProlog');
    expect(eps).toContain('/rgb {setrgbcolor} bind def');
    expect(eps.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(eps).toContain('%%Trailer');
    // 7-bit clean and balanced graphics state
    // eslint-disable-next-line no-control-regex -- tab, LF and CR are the allowed control characters
    expect(/^[\x09\x0A\x0D\x20-\x7E]*$/.test(eps)).toBe(true);
    expect(countOf(eps, 'gsave')).toBe(countOf(eps, 'grestore'));
    // No font when there is no caption
    expect(eps).not.toContain('Helvetica');
  });

  it('uses the requested size and frame height in the bounding box', () => {
    const d = design({ frame: { style: 'caption', text: 'SCAN ME' } });
    const dims = renderDimensions(d, 200);
    const eps = renderEps(URL, d, { sizePt: 200 });
    expect(eps).toContain(`%%BoundingBox: 0 0 200 ${Math.ceil(dims.height)}`);
    expect(renderEps(URL, DEFAULT_DESIGN, { sizePt: Number.NaN })).toContain(`%%BoundingBox: 0 0 ${DEFAULT_EPS_SIZE}`);
  });

  it('draws the background and module colours with setrgbcolor', () => {
    const eps = renderEps(URL, design({ fg: '#1F6F50', bg: '#FFFFFF' }));
    expect(eps).toContain('1 1 1 rgb'); // background
    expect(eps).toContain('0.1216 0.4353 0.3137 rgb'); // #1F6F50
    const transparent = renderEps(URL, design({ transparentBg: true }));
    expect(transparent).not.toContain('1 1 1 rgb');
  });

  it('uses vector arcs for round shapes and lines for square ones', () => {
    const square = renderEps(URL, DEFAULT_DESIGN);
    expect(square).not.toMatch(/ an?\n| an? /);
    const dots = renderEps(URL, design({ dotStyle: 'dots', eyeFrameStyle: 'circle', eyeDotStyle: 'circle' }));
    expect(dots).toMatch(/ 0 180 a/);
    expect(dots.split('\n').filter((l) => l === 'ef').length).toBeGreaterThanOrEqual(1); // eyes use even-odd fills
  });

  it('approximates gradients with the solid foreground colour and omits the logo with a note', () => {
    const eps = renderEps(
      URL,
      design({
        fg: '#2B4C9B',
        gradient: { type: 'linear', from: '#FF0000', to: '#00FF00', rotation: 0 },
        logo: { url: makeLogoDataUrl(), size: 0.2, excavate: true },
      }),
    );
    expect(eps).toContain('% Note: the gradient is approximated by the solid foreground colour.');
    expect(eps).toContain('% Note: the logo is not included in EPS exports');
    expect(eps).toContain('0.1686 0.298 0.6078 rgb'); // #2B4C9B
    expect(eps).not.toContain('1 0 0 rgb');
    expect(eps).not.toMatch(/image|data:/);
  });

  it('writes captions with Helvetica-Bold, letter spacing and escaped text', () => {
    const eps = renderEps(URL, design({ frame: { style: 'badge', text: 'Café (menu) \\ 日本' } }));
    expect(eps).toContain('%%DocumentNeededResources: font Helvetica-Bold');
    expect(eps).toContain('/Encoding ISOLatin1Encoding def');
    expect(eps).toContain('(Caf\\351 \\(menu\\) \\\\ ??)');
    expect(eps).toMatch(/ashow/);
  });

  it('keeps big codes in batches of whole subpaths', () => {
    const eps = renderEps('x'.repeat(1200), design({ ecc: 'L' }));
    const fills = eps.split('\n').filter((l) => l === 'f').length;
    expect(fills).toBeGreaterThan(5);
    expect(() => epsToSvg(eps)).not.toThrow();
  });

  it('is deterministic', () => {
    const d = design({ dotStyle: 'classy', frame: { style: 'card', text: 'Hi' } });
    expect(renderEps(URL, d)).toBe(renderEps(URL, d));
  });
});

describe('renderEps geometry (interpreted back into an image)', () => {
  interface Case {
    dotStyle: DotStyle;
    eyeFrameStyle: EyeFrameStyle;
    eyeDotStyle: EyeDotStyle;
    frame: FrameStyle;
  }
  const cases: Case[] = [
    ...DOT_STYLES.map((dotStyle): Case => ({ dotStyle, eyeFrameStyle: 'rounded', eyeDotStyle: 'rounded', frame: 'none' })),
    { dotStyle: 'dots', eyeFrameStyle: 'circle', eyeDotStyle: 'circle', frame: 'caption' },
    { dotStyle: 'rounded', eyeFrameStyle: 'square', eyeDotStyle: 'square', frame: 'card' },
    { dotStyle: 'classy', eyeFrameStyle: 'rounded', eyeDotStyle: 'square', frame: 'badge' },
  ];

  it.each(cases)('decodes $dotStyle / $eyeFrameStyle / $eyeDotStyle with frame $frame', (c) => {
    const d = design({
      dotStyle: c.dotStyle,
      eyeFrameStyle: c.eyeFrameStyle,
      eyeDotStyle: c.eyeDotStyle,
      frame: { style: c.frame, text: 'SCAN ME', color: '#1F6F50' },
    });
    const eps = renderEps(URL, d, { sizePt: 300 });
    const { svg, paints, height } = epsToSvg(eps);
    expect(paints).toBeGreaterThan(2);
    expect(height).toBeCloseTo(renderDimensions(d, 300).height, 3);
    expect(decodeSvg(svg)).toBe(URL);
  });

  it('decodes a long payload at ECC H', () => {
    const long = `https://shop.example.com/products/limited-edition?${Array.from({ length: 25 }, (_, i) => `k${i}=v${i}xyz`).join('&')}`;
    const { svg } = epsToSvg(renderEps(long, design({ ecc: 'H', dotStyle: 'extra-rounded' })));
    expect(decodeSvg(svg)).toBe(long);
  });
});
