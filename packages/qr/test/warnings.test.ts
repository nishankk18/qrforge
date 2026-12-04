import { DEFAULT_DESIGN, normalizeDesign, type Design, type DesignInput } from '@qrforge/shared/design';
import { describe, expect, it } from 'vitest';
import {
  MIN_CONTRAST,
  contrastRatio,
  effectiveEcc,
  hasJsqrSensitiveEyes,
  relativeLuminance,
  scanTestDesign,
  scannabilityIssues,
  scannabilityWarnings,
} from '../src';

const design = (input: DesignInput = {}): Design => normalizeDesign(input);
const ids = (d: Design) => scannabilityIssues(d).map((i) => i.id);
const LOGO_URL = 'https://cdn.example.com/logo.png';

describe('contrast helpers', () => {
  it('computes WCAG luminance and contrast', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    expect(contrastRatio('#17171B', '#FFFFFF')).toBeGreaterThan(15);
    expect(contrastRatio('#FFF', '#000')).toBeCloseTo(21, 5); // short hex
    expect(relativeLuminance('#FFFFFF')).toBeCloseTo(1, 5);
    expect(relativeLuminance('not a colour')).toBe(0);
    expect(MIN_CONTRAST).toBe(4);
  });
});

describe('scannabilityWarnings', () => {
  it('is empty for the default design and friendly presets', () => {
    expect(scannabilityWarnings(DEFAULT_DESIGN)).toEqual([]);
    expect(
      scannabilityWarnings(
        design({
          fg: '#1F6F50',
          dotStyle: 'rounded',
          frame: { style: 'caption', text: 'SCAN ME', color: '#1F6F50', textColor: '#FFFFFF' },
          logo: { url: LOGO_URL, size: 0.2, excavate: true },
        }),
      ),
    ).toEqual([]);
  });

  it('warns about low contrast', () => {
    const w = scannabilityWarnings(design({ fg: '#DDDDDD', bg: '#FFFFFF' }));
    expect(w.some((x) => /low contrast \(1\.\d:1\)/i.test(x))).toBe(true);
  });

  it('warns about inverted colours', () => {
    expect(ids(design({ fg: '#FFFFFF', bg: '#111111' }))).toContain('inverted');
    expect(ids(design({ eyeColor: '#FFFFFF', bg: '#DDDDDD', fg: '#000000' }))).toContain('inverted');
    expect(scannabilityWarnings(design({ fg: '#FFFFFF', bg: '#111111' })).join(' ')).toMatch(/inverted/i);
  });

  it('points at the gradient end (or start) that is too light', () => {
    const end = scannabilityIssues(design({ gradient: { type: 'linear', from: '#17171B', to: '#E0E0E0', rotation: 0 } }));
    expect(end.map((i) => i.id)).toEqual(['gradient-end-contrast']);
    expect(end[0].message).toMatch(/end colour is too light/);
    expect(ids(design({ gradient: { type: 'radial', from: '#EEEEEE', to: '#17171B', rotation: 0 } }))).toEqual([
      'gradient-start-contrast',
    ]);
    expect(ids(design({ gradient: { type: 'linear', from: '#EEEEEE', to: '#F5F5F5', rotation: 0 } }))).toContain(
      'gradient-contrast',
    );
    // fg is not used when a gradient is set
    expect(ids(design({ fg: '#FFFFFF', gradient: { type: 'linear', from: '#000000', to: '#17171B', rotation: 0 } }))).toEqual(
      [],
    );
  });

  it('warns about low-contrast eyes', () => {
    expect(ids(design({ eyeColor: '#F2B544' }))).toContain('eye-contrast');
    expect(ids(design({ eyeColor: '#1F6F50' }))).not.toContain('eye-contrast');
  });

  it('checks logo size against the error correction level', () => {
    // Stored designs can carry a lower level; the renderer forces H but the warning explains why.
    const raw = { ...DEFAULT_DESIGN, ecc: 'M', logo: { url: LOGO_URL, size: 0.25, excavate: true } } as Design;
    expect(ids(raw)).toContain('logo-too-large');
    expect(effectiveEcc(raw)).toBe('H');
    const big = design({ logo: { url: LOGO_URL, size: 0.3, excavate: true } });
    expect(big.ecc).toBe('H');
    const issues = scannabilityIssues(big);
    expect(issues.map((i) => i.id)).toEqual(['logo-large']);
    expect(issues[0].level).toBe('info');
    expect(ids(design({ logo: { url: LOGO_URL, size: 0.25, excavate: false } }))).toContain('logo-not-cleared');
  });

  it('warns about a small quiet zone', () => {
    expect(scannabilityWarnings(design({ margin: 1 })).some((x) => /quiet zone/i.test(x))).toBe(true);
    expect(ids(design({ margin: 2 }))).not.toContain('small-margin');
  });

  it('checks caption readability', () => {
    expect(ids(design({ frame: { style: 'caption', text: 'Hi', color: '#1F6F50', textColor: '#2B4C9B' } }))).toContain(
      'caption-contrast',
    );
    // Card text falls back to the frame colour on white, so a white text colour is fine.
    expect(ids(design({ frame: { style: 'card', text: 'Hi', color: '#1F6F50', textColor: '#FFFFFF' } }))).toEqual([]);
    expect(ids(design({ frame: { style: 'card', text: 'Hi', color: '#F2F2F2', textColor: '#FFFFFF' } }))).toContain(
      'caption-contrast',
    );
    // No text, no check.
    expect(ids(design({ frame: { style: 'badge', text: '', color: '#1F6F50', textColor: '#1F6F50' } }))).toEqual([]);
  });

  it('notes transparent backgrounds only for unframed codes', () => {
    const t = scannabilityIssues(design({ transparentBg: true }));
    expect(t.map((i) => [i.id, i.level])).toEqual([['transparent-background', 'info']]);
    expect(ids(design({ transparentBg: true, frame: { style: 'caption', text: 'Hi' } }))).toEqual([]);
  });

  it('never throws on odd input', () => {
    expect(() => scannabilityWarnings({} as Design)).not.toThrow();
    expect(() => scannabilityWarnings({ ...DEFAULT_DESIGN, fg: 'nope', frame: null } as unknown as Design)).not.toThrow();
  });

  it('uses plain sentences without exclamation marks', () => {
    const all = scannabilityWarnings({
      ...DEFAULT_DESIGN,
      fg: '#FFFFFF',
      bg: '#EEEEEE',
      eyeColor: '#F0F0F0',
      margin: 0,
      ecc: 'L',
      transparentBg: true,
      logo: { url: LOGO_URL, size: 0.3, excavate: false },
      frame: { style: 'badge', text: 'x', color: '#FFFFFF', textColor: '#FFFFFF' },
    } as Design);
    expect(all.length).toBeGreaterThan(5);
    for (const msg of all) {
      expect(msg).not.toContain('!');
      expect(msg.endsWith('.')).toBe(true);
    }
  });
});

describe('scanTestDesign', () => {
  it('only changes jsQR-sensitive eye centres', () => {
    const sq = design({ eyeFrameStyle: 'square', eyeDotStyle: 'circle' });
    expect(hasJsqrSensitiveEyes(sq)).toBe(true);
    expect(scanTestDesign(sq)).toEqual({ ...sq, eyeDotStyle: 'rounded' });
    expect(scanTestDesign(design({ eyeFrameStyle: 'circle', eyeDotStyle: 'square' })).eyeDotStyle).toBe('rounded');
    const fine = design({ eyeFrameStyle: 'rounded', eyeDotStyle: 'circle' });
    expect(scanTestDesign(fine)).toBe(fine);
  });
});
