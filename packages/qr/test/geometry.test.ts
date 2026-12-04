import { describe, expect, it } from 'vitest';
import { alignmentCenters } from '../src';
import { CLASSY_CUT, circlePath, modulePath, rectPath, roundedRectPath } from '../src/geometry';
import { num, toPsPath, toSvgPath, type Seg } from '../src/path';
import { charWidthEm, cleanCaption, escapeXml, textWidthEm, toPsString } from '../src/text';

/** Builds an isDark function from rows like ['##.', '#..']. */
function grid(rows: string[]) {
  const size = Math.max(rows.length, ...rows.map((r) => r.length));
  const isDark = (r: number, c: number) => r >= 0 && c >= 0 && rows[r]?.[c] === '#';
  return { size, isDark };
}
const arcs = (segs: Seg[]) => segs.filter((s): s is Extract<Seg, { t: 'A' }> => s.t === 'A');
const subpaths = (segs: Seg[]) => segs.filter((s) => s.t === 'M').length;

describe('path serialisation', () => {
  it('formats numbers compactly and deterministically', () => {
    expect(num(0.5)).toBe('.5');
    expect(num(-0.25)).toBe('-.25');
    expect(num(3)).toBe('3');
    expect(num(1e-7)).toBe('0');
    expect(num(-0)).toBe('0');
    expect(num(1.23456)).toBe('1.235');
    expect(num(12.1)).toBe('12.1');
  });

  it('writes relative, drift-free SVG paths', () => {
    expect(toSvgPath(rectPath(0, 0, 2, 1))).toBe('M0 0h2v1h-2z');
    expect(toSvgPath(rectPath(0.1, 0.2, 0.3, 0.3))).toBe('M.1 .2h.3v.3h-.3z');
    expect(toSvgPath(circlePath(1, 1, 0.5))).toBe('M.5 1a.5 .5 0 0 1 1 0a.5 .5 0 0 1-1 0z');
  });

  it('writes PostScript with the prolog procedures', () => {
    expect(toPsPath(rectPath(0, 0, 2, 1))).toBe('0 0 m 2 0 l 2 1 l 0 1 l z');
    expect(toPsPath(roundedRectPath(0, 0, 2, 2, 0.5))).toContain('1.5 .5 .5 -90 0 a');
  });
});

describe('module shapes', () => {
  it('merges horizontal runs for the square style', () => {
    const { size, isDark } = grid(['###.#', '.....', '##...']);
    const segs = modulePath(size, isDark, 'square');
    expect(subpaths(segs)).toBe(3);
    expect(toSvgPath(segs)).toBe('M0 0h3v1h-3zM4 0h1v1h-1zM0 2h2v1h-2z');
  });

  it('rounds only free corners for the rounded style (isolated module → circle)', () => {
    const lone = grid(['#']);
    expect(arcs(modulePath(1, lone.isDark, 'rounded')).map((a) => a.r)).toEqual([0.5, 0.5, 0.5, 0.5]);
    // A 2×2 block: every module has two neighbours, only the outer corners round.
    const block = grid(['##', '##']);
    const segs = modulePath(2, block.isDark, 'rounded');
    expect(subpaths(segs)).toBe(2);
    expect(arcs(segs)).toHaveLength(4);
    // A vertical pair: the top module rounds its top corners, the bottom one its bottom corners.
    const pair = grid(['#', '#']);
    const p = arcs(modulePath(2, pair.isDark, 'rounded'));
    expect(p.map((a) => [a.a0, a.a1])).toEqual([
      [-90, 0],
      [180, 270],
      [0, 90],
      [90, 180],
    ]);
  });

  it('uses a quarter disc (radius 1) for L-corners in the extra-rounded style', () => {
    const { size, isDark } = grid(['##', '#.']);
    const radii = arcs(modulePath(size, isDark, 'extra-rounded')).map((a) => a.r);
    expect(radii).toContain(1);
    expect(radii.filter((r) => r === 0.5)).toHaveLength(4);
  });

  it('cuts the top-left and bottom-right corners diagonally for the classy style', () => {
    const lone = grid(['#']);
    const segs = modulePath(1, lone.isDark, 'classy');
    expect(arcs(segs)).toHaveLength(0);
    expect(toSvgPath(segs)).toBe(`M${num(CLASSY_CUT)} 0h.5v.5l-.5 .5h-.5v-.5z`);
  });

  it('draws one circle per module for the dots style', () => {
    const { size, isDark } = grid(['##', '.#']);
    const segs = modulePath(size, isDark, 'dots');
    expect(subpaths(segs)).toBe(3);
    expect(arcs(segs).every((a) => a.r === 0.45)).toBe(true);
  });
});

describe('alignment patterns', () => {
  it('lists centres per version, skipping the finder corners', () => {
    expect(alignmentCenters(21)).toEqual([]);
    expect(alignmentCenters(25)).toEqual([[18, 18]]);
    const v7 = alignmentCenters(45);
    expect(v7).toHaveLength(6);
    expect(v7).toContainEqual([22, 22]);
    expect(v7).toContainEqual([38, 38]);
    expect(v7).not.toContainEqual([6, 6]);
    expect(alignmentCenters(177)).toHaveLength(46); // version 40: 7×7 − 3
  });
});

describe('caption text', () => {
  it('cleans control characters and whitespace', () => {
    expect(cleanCaption('  Scan\tme\n\u0000now\u0007 ')).toBe('Scan me now');
    expect(cleanCaption('a\uD800b')).toBe('ab'); // lone surrogate
    expect(cleanCaption('😀 ok')).toBe('😀 ok');
    expect(cleanCaption(42)).toBe('');
  });

  it('escapes XML and PostScript strings', () => {
    expect(escapeXml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
    expect(toPsString('a(b)\\c')).toEqual({ literal: '(a\\(b\\)\\\\c)', length: 6 });
    expect(toPsString('Ü€')).toEqual({ literal: '(\\334?)', length: 2 });
  });

  it('estimates widths with Helvetica-Bold metrics', () => {
    expect(charWidthEm('W')).toBeCloseTo(0.944, 5);
    expect(charWidthEm('é')).toBeCloseTo(0.556, 5);
    expect(charWidthEm('日')).toBe(1);
    expect(textWidthEm('SCAN ME')).toBeCloseTo(0.667 + 0.722 + 0.722 + 0.722 + 0.278 + 0.833 + 0.667, 5);
  });
});
