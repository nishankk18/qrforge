import { Resvg } from '@resvg/resvg-js';
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { normalize, searchDocs, terms, type SearchDoc } from '../help-search';
import { HERO_DESIGN, qrSvg, toInlineSvg } from '../qr-art';
import { hostOf, isActivePath, signupUrlFor, trimOrigin, withTrailingSlash } from '../site';

describe('fallback help search', () => {
  const docs: SearchDoc[] = [
    {
      t: 'Change where a printed QR code points',
      d: 'Update the destination of a dynamic code.',
      u: '/a/',
      c: 'Dynamic codes',
    },
    {
      t: 'How small can I print a QR code?',
      d: 'Minimum sizes and scan distance.',
      u: '/b/',
      c: 'Printing & downloads',
    },
    { t: 'Cancel or change your plan', d: 'Downgrade, upgrade or cancel.', u: '/c/', c: 'Billing & plans' },
    {
      t: 'My code with a logo won’t scan',
      d: 'Contrast, logo size and error correction.',
      u: '/d/',
      c: 'Designing codes',
    },
  ];

  it('normalizes accents, case and punctuation', () => {
    expect(normalize('Café — QR-Codes!')).toBe('cafe qr codes');
    expect(terms('How do I cancel my plan?')).toEqual(['cancel', 'plan']);
    expect(terms('the')).toEqual(['the']);
  });

  it('ranks title matches first and needs every word', () => {
    expect(searchDocs(docs, 'cancel plan').map((d) => d.u)).toEqual(['/c/']);
    expect(searchDocs(docs, 'print size').map((d) => d.u)).toEqual(['/b/']);
    expect(searchDocs(docs, 'logo contrast').map((d) => d.u)).toEqual(['/d/']);
    expect(searchDocs(docs, 'qr code').map((d) => d.u)).toEqual(['/a/', '/b/']);
    expect(searchDocs(docs, 'nothing matches this')).toEqual([]);
    expect(searchDocs(docs, '   ')).toEqual([]);
  });

  it('matches word prefixes and topic names', () => {
    expect(searchDocs(docs, 'printing').map((d) => d.u)).toEqual(['/b/']);
    expect(searchDocs(docs, 'dynam').map((d) => d.u)).toEqual(['/a/']);
  });
});

describe('site helpers', () => {
  it('marks the active nav item', () => {
    expect(isActivePath('/pricing/', '/pricing/')).toBe(true);
    expect(isActivePath('/pricing', '/pricing/')).toBe(true);
    expect(isActivePath('/help/billing/cancel/', '/help/')).toBe(true);
    expect(isActivePath('/helpful/', '/help/')).toBe(false);
    expect(isActivePath('/pricing/', '/')).toBe(false);
  });

  it('normalizes paths and origins', () => {
    expect(withTrailingSlash('/features')).toBe('/features/');
    expect(withTrailingSlash('/robots.txt')).toBe('/robots.txt');
    expect(trimOrigin(' https://api.example.com// ')).toBe('https://api.example.com');
    expect(hostOf('https://q.qrforge.example')).toBe('q.qrforge.example');
    expect(hostOf('not a url')).toBe('not a url');
  });

  it('builds sign-up links', () => {
    expect(signupUrlFor()).toBe('/app/login?signup=1');
    expect(signupUrlFor('advanced')).toBe('/app/login?signup=1&plan=advanced');
  });
});

describe('hero QR artwork', () => {
  it('makes a rendered SVG accessible without duplicating attributes', () => {
    const out = toInlineSvg(
      '<?xml version="1.0"?>\n<svg role="presentation" width="10" viewBox="0 0 10 10"><rect/></svg>',
      'Scan "me" <now>',
    );
    expect(out.startsWith('<svg ')).toBe(true);
    expect(out.match(/role=/g)).toHaveLength(1);
    expect(out).toContain('role="img"');
    expect(out).toContain('aria-label="Scan &quot;me&quot; &lt;now&gt;"');
    expect(out).toContain('viewBox="0 0 10 10"');
    expect(() => toInlineSvg('<div/>', 'x')).toThrow();
  });

  it('renders a code that scans back to the site URL', () => {
    const url = 'https://qrforge.example/';
    const svg = qrSvg(url, 'Sample QR code', HERO_DESIGN, 384);
    expect(svg).not.toBeNull();
    const png = new Resvg(svg!, { fitTo: { mode: 'width', value: 600 }, background: '#FFFFFF' }).render();
    const decoded = jsQR(new Uint8ClampedArray(png.pixels), png.width, png.height);
    expect(decoded?.data).toBe(url);
  });
});
