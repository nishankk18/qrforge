import { DEFAULT_DESIGN, type Design } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  GOOD_CONTRAST,
  MIN_SCAN_CONTRAST,
  contrastRating,
  designIssues,
  designWarnings,
  effectiveBackground,
  foregroundColors,
  formatRatio,
  payloadsMatch,
  scanVerdict,
  worstContrast,
} from '../src/app/lib/scannability';

const base: Design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));

describe('contrast helpers', () => {
  it('uses white behind transparent codes, except on caption/card tiles', () => {
    expect(effectiveBackground({ bg: '#000000', transparentBg: true })).toBe('#FFFFFF');
    expect(effectiveBackground({ bg: '#FAFAFA' })).toBe('#FAFAFA');
    expect(effectiveBackground({ bg: '#EEEEEE', transparentBg: true, frame: { style: 'caption' } })).toBe('#EEEEEE');
    expect(effectiveBackground({ bg: '#EEEEEE', transparentBg: true, frame: { style: 'badge' } })).toBe('#FFFFFF');
  });

  it('collects every dark colour', () => {
    expect(foregroundColors(base)).toEqual(['#17171B']);
    expect(
      foregroundColors({ ...base, gradient: { type: 'linear', from: '#111111', to: '#222222', rotation: 0 }, eyeColor: '#333333' }),
    ).toEqual(['#111111', '#222222', '#333333']);
  });

  it('reports the weakest contrast', () => {
    expect(worstContrast(base)).toBeGreaterThan(15);
    const lightStop = worstContrast({ ...base, gradient: { type: 'linear', from: '#17171B', to: '#CCCCCC', rotation: 0 } });
    expect(lightStop).toBeLessThan(2);
    const paleEyes = worstContrast({ ...base, eyeColor: '#EEEEEE' });
    expect(paleEyes).toBeLessThan(1.2);
    expect(worstContrast({ ...base, fg: '#000000', bg: '#FFFFFF' })).toBeCloseTo(21, 5);
  });

  it('rates and formats ratios', () => {
    expect(contrastRating(GOOD_CONTRAST)).toBe('good');
    expect(contrastRating(MIN_SCAN_CONTRAST)).toBe('fair');
    expect(contrastRating(5.5)).toBe('fair');
    expect(contrastRating(2)).toBe('poor');
    expect(formatRatio(15.83)).toBe('15.8 : 1');
    expect(formatRatio(21)).toBe('21 : 1');
    expect(formatRatio(3.96)).toBe('4 : 1');
  });
});

describe('decode comparison', () => {
  it('matches payloads, normalising line endings', () => {
    expect(payloadsMatch('https://a.example/x', 'https://a.example/x')).toBe(true);
    expect(payloadsMatch('BEGIN:VCARD\nEND:VCARD', 'BEGIN:VCARD\r\nEND:VCARD')).toBe(true);
    expect(payloadsMatch('https://a.example/y', 'https://a.example/x')).toBe(false);
    expect(payloadsMatch(null, 'x')).toBe(false);
    expect(payloadsMatch(undefined, 'x')).toBe(false);
  });
});

describe('scanVerdict', () => {
  it('success when the decode passes without warnings', () => {
    const v = scanVerdict({ status: 'pass', contrast: 15.8, warnings: [], smallOk: true });
    expect(v.tone).toBe('success');
    expect(v.title).toBe('Scannability check passed · contrast 15.8 : 1');
    expect(v.details).toEqual([]);
  });

  it('warning when it passes with warnings or only at normal sizes', () => {
    expect(scanVerdict({ status: 'pass', contrast: 5, warnings: ['Low contrast'] }).tone).toBe('warning');
    const small = scanVerdict({ status: 'pass', contrast: 12, warnings: [], smallOk: false });
    expect(small.tone).toBe('warning');
    expect(small.details[0]).toMatch(/printed very small/);
  });

  it('danger when the decode fails, with advice when there are no warnings', () => {
    const v = scanVerdict({ status: 'fail', contrast: 12, warnings: [] });
    expect(v.tone).toBe('danger');
    expect(v.details[0]).toMatch(/contrast|logo|error correction/i);
    expect(scanVerdict({ status: 'fail', contrast: 2, warnings: ['Low contrast'] }).details).toEqual(['Low contrast']);
  });

  it('info while checking and warning when the test cannot run', () => {
    expect(scanVerdict({ status: 'checking', contrast: 10, warnings: [] }).tone).toBe('info');
    const err = scanVerdict({ status: 'error', contrast: 10, warnings: ['w'], message: 'No canvas' });
    expect(err.tone).toBe('warning');
    expect(err.details).toEqual(['No canvas', 'w']);
  });

  it('mentions a logo that could not be loaded', () => {
    const v = scanVerdict({ status: 'pass', contrast: 10, warnings: [], logoFailed: true });
    expect(v.details.join(' ')).toMatch(/logo/i);
  });
});

describe('designIssues / designWarnings', () => {
  it('separates notes from warnings', () => {
    const transparent = designIssues({ ...base, transparentBg: true });
    expect(transparent.warnings).toEqual([]);
    expect(transparent.notes.join(' ')).toMatch(/transparent/i);
    const lowContrast = designIssues({ ...base, fg: '#DDDDDD' });
    expect(lowContrast.warnings.length).toBeGreaterThan(0);
  });

  it('notes alone keep a passing verdict green', () => {
    const v = scanVerdict({ status: 'pass', contrast: 17, warnings: [], notes: ['Print it on a light surface.'] });
    expect(v.tone).toBe('success');
    expect(v.details).toEqual(['Print it on a light surface.']);
  });

  it('never throws and flags obvious problems', () => {
    expect(Array.isArray(designWarnings(base))).toBe(true);
    const bad = designWarnings({ ...base, fg: '#DDDDDD', bg: '#FFFFFF', margin: 0 });
    expect(bad.length).toBeGreaterThanOrEqual(2);
    expect(designWarnings({} as Design)).toEqual(expect.any(Array));
  });
});
