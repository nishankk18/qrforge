import { describe, expect, it } from 'vitest';
import {
  CUSTOM_PAGE_MAX_MM,
  CUSTOM_PAGE_MIN_MM,
  MIN_PRINT_SIZE_MM,
  PNG_SIZES,
  SCAN_DISTANCES,
  downloadFileName,
  formatPrintSize,
  maxQrWidthMm,
  pageSizeMm,
  placeOnPage,
  recommendedPrintSizeMm,
  slugifyFileName,
} from '../src/app/lib/download';

describe('file names', () => {
  it('slugifies names', () => {
    expect(slugifyFileName('Spring menu · table cards')).toBe('spring-menu-table-cards');
    expect(slugifyFileName('Café Crème – Été')).toBe('cafe-creme-ete');
    expect(slugifyFileName('  ../../etc/passwd ')).toBe('etc-passwd');
    expect(slugifyFileName('')).toBe('qr-code');
    expect(slugifyFileName('!!!')).toBe('qr-code');
    expect(slugifyFileName('x'.repeat(200)).length).toBeLessThanOrEqual(60);
  });

  it('builds download names with variants', () => {
    expect(downloadFileName('Spring menu', 'png', 1024)).toBe('spring-menu-1024.png');
    expect(downloadFileName('Spring menu', 'pdf', 'a4')).toBe('spring-menu-a4.pdf');
    expect(downloadFileName('Spring menu', 'svg')).toBe('spring-menu.svg');
    expect(downloadFileName('', '.eps')).toBe('qr-code.eps');
    expect(downloadFileName('Menu', 'png', '')).toBe('menu.png');
  });

  it('offers the four PNG sizes', () => {
    expect([...PNG_SIZES]).toEqual([512, 1024, 2048, 4096]);
  });
});

describe('print-size helper', () => {
  it('recommends about distance ÷ 10, rounded up to 5 mm, never below 2 cm', () => {
    expect(recommendedPrintSizeMm(0.25)).toBe(25);
    expect(recommendedPrintSizeMm(0.5)).toBe(50);
    expect(recommendedPrintSizeMm(1)).toBe(100);
    expect(recommendedPrintSizeMm(2.5)).toBe(250);
    expect(recommendedPrintSizeMm(0.33)).toBe(35);
    expect(recommendedPrintSizeMm(0.1)).toBe(MIN_PRINT_SIZE_MM);
  });

  it('scales up for dense codes and handles bad input', () => {
    expect(recommendedPrintSizeMm(1, 66)).toBe(200);
    expect(recommendedPrintSizeMm(1, 25)).toBe(100); // small codes never go below the rule of thumb
    expect(recommendedPrintSizeMm(Number.NaN)).toBe(50);
    expect(recommendedPrintSizeMm(-3)).toBe(50);
  });

  it('distance presets are sorted and each gives a sensible size', () => {
    const meters = SCAN_DISTANCES.map((d) => d.meters);
    expect([...meters].sort((a, b) => a - b)).toEqual(meters);
    for (const d of SCAN_DISTANCES) {
      expect(d.label.length).toBeGreaterThan(0);
      expect(recommendedPrintSizeMm(d.meters)).toBeGreaterThanOrEqual(MIN_PRINT_SIZE_MM);
    }
  });

  it('formats sizes in mm, cm and inches', () => {
    expect(formatPrintSize(30)).toBe('30 mm (3 cm · 1.2 in)');
    expect(formatPrintSize(100)).toBe('100 mm (10 cm · 3.9 in)');
  });
});

describe('pages & placement', () => {
  it('knows A4 and Letter in both orientations', () => {
    expect(pageSizeMm('a4')).toEqual({ widthMm: 210, heightMm: 297 });
    expect(pageSizeMm('a4', 'landscape')).toEqual({ widthMm: 297, heightMm: 210 });
    expect(pageSizeMm('letter')).toEqual({ widthMm: 215.9, heightMm: 279.4 });
  });

  it('clamps custom sizes', () => {
    expect(pageSizeMm('custom', 'portrait', { widthMm: 5, heightMm: 5000 })).toEqual({
      widthMm: CUSTOM_PAGE_MIN_MM,
      heightMm: CUSTOM_PAGE_MAX_MM,
    });
    expect(pageSizeMm('custom', 'portrait', { widthMm: Number.NaN, heightMm: 80 })).toEqual({ widthMm: 100, heightMm: 80 });
  });

  it('computes the largest code that fits with margins', () => {
    const a4 = pageSizeMm('a4');
    expect(maxQrWidthMm(a4)).toBe(190);
    // a tall code (caption frame) is limited by the height on a landscape page
    expect(maxQrWidthMm(pageSizeMm('a4', 'landscape'), 1.2)).toBeCloseTo(158.3, 1);
    expect(maxQrWidthMm(pageSizeMm('letter'))).toBe(195.9);
  });

  it('centres the code and shrinks it when needed', () => {
    const a4 = pageSizeMm('a4');
    expect(placeOnPage(a4, 50)).toEqual({ x: 80, y: 123.5, width: 50, height: 50, shrunk: false });
    const big = placeOnPage(a4, 500);
    expect(big.width).toBe(190);
    expect(big.shrunk).toBe(true);
    expect(big.x).toBe(10);
    const tall = placeOnPage(a4, 100, 1.2);
    expect(tall.height).toBe(120);
    expect(tall.y).toBeCloseTo((297 - 120) / 2);
    expect(placeOnPage(a4, 0).width).toBe(190);
  });
});
