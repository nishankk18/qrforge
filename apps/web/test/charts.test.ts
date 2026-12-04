import { describe, expect, it } from 'vitest';
import {
  busiestWeekday,
  countryName,
  hourLabel,
  mondayFirst,
  topItem,
} from '../src/app/components/analytics/labels';
import {
  addDays,
  presetAllowed,
  presetRange,
  rangeDays,
  resolveRange,
  validateCustomRange,
} from '../src/app/components/analytics/range';
import { foldItems } from '../src/app/components/charts/HBarList';
import { formatDayLong, formatDayShort, formatTick } from '../src/app/components/charts/format';
import {
  BAR_GAP,
  MAX_BAR_WIDTH,
  areaPath,
  bandLayout,
  heatLevel,
  linePath,
  nearestIndex,
  nearestPointIndex,
  niceStep,
  niceTicks,
  pickLabelIndices,
  roundedTopBarPath,
  scaleLinear,
  sharePercents,
} from '../src/app/components/charts/scale';

describe('nice axis ticks', () => {
  it('picks 1-2-5 steps and never fractional counts', () => {
    expect(niceStep(0.3)).toBe(1);
    expect(niceStep(1.7)).toBe(2);
    expect(niceStep(2.5)).toBe(5);
    expect(niceStep(25)).toBe(25);
    expect(niceStep(42)).toBe(50);
    expect(niceStep(700)).toBe(1000);
  });

  it('covers the max with clean ticks from zero', () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(10)).toEqual([0, 5, 10]);
    expect(niceTicks(340)).toEqual([0, 100, 200, 300, 400]);
    expect(niceTicks(4812)).toEqual([0, 2000, 4000, 6000]);
    for (const max of [1, 7, 99, 101, 12345]) {
      const t = niceTicks(max);
      expect(t[0]).toBe(0);
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(max);
      expect(t.every(Number.isInteger)).toBe(true);
    }
  });

  it('maps linearly and handles an empty domain', () => {
    const y = scaleLinear([0, 400], [220, 20]);
    expect(y(0)).toBe(220);
    expect(y(400)).toBe(20);
    expect(y(200)).toBe(120);
    expect(scaleLinear([5, 5], [0, 100])(9)).toBe(0);
  });
});

describe('bar layout', () => {
  it('caps bar thickness and keeps a surface gap', () => {
    const wide = bandLayout(7, 700);
    expect(wide.step).toBe(100);
    expect(wide.barWidth).toBe(MAX_BAR_WIDTH);
    expect(wide.x(0)).toBe(38);
    expect(wide.center(1)).toBe(150);

    const dense = bandLayout(90, 700);
    expect(dense.step - dense.barWidth).toBeGreaterThanOrEqual(BAR_GAP);

    const tight = bandLayout(365, 500);
    expect(tight.barWidth).toBeCloseTo(500 / 365);
  });

  it('finds the slot or point under the pointer', () => {
    expect(nearestIndex(-5, 10, 5)).toBe(0);
    expect(nearestIndex(25, 10, 5)).toBe(2);
    expect(nearestIndex(999, 10, 5)).toBe(4);
    expect(nearestPointIndex(14, 10, 5)).toBe(1);
    expect(nearestPointIndex(16, 10, 5)).toBe(2);
    expect(nearestPointIndex(3, 0, 1)).toBe(0);
  });

  it('labels first, last and evenly spaced days', () => {
    expect(pickLabelIndices(0, 4)).toEqual([]);
    expect(pickLabelIndices(1, 4)).toEqual([0]);
    expect(pickLabelIndices(30, 4)).toEqual([0, 10, 19, 29]);
    expect(pickLabelIndices(3, 10)).toEqual([0, 1, 2]);
    expect(pickLabelIndices(365, 1)).toEqual([0, 364]);
  });

  it('draws a bar with a rounded top and a square base', () => {
    expect(roundedTopBarPath(0, 10, 20, 100)).toBe('M0 110V14Q0 10 4 10H16Q20 10 20 14V110Z');
    // radius shrinks for tiny bars so the shape never inverts
    expect(roundedTopBarPath(0, 99, 20, 1)).toBe('M0 100V100Q0 99 1 99H19Q20 99 20 100V100Z');
    expect(roundedTopBarPath(0, 0, 20, 0)).toBe('');
  });

  it('builds line and area paths', () => {
    const pts = [
      { x: 0, y: 10 },
      { x: 5, y: 2.345 },
    ];
    expect(linePath(pts)).toBe('M0 10L5 2.35');
    expect(areaPath(pts, 20)).toBe('M0 10L5 2.35L5 20L0 20Z');
    expect(linePath([])).toBe('');
  });
});

describe('shares and heat levels', () => {
  it('rounds shares so they add up to 100', () => {
    expect(sharePercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(sharePercents([62, 14, 9, 7, 8]).reduce((a, b) => a + b)).toBe(100);
    expect(sharePercents([0, 0])).toEqual([0, 0]);
    // partial lists (top codes of a larger total) are plain rounded percentages
    expect(sharePercents([50, 25], 200)).toEqual([25, 13]);
  });

  it('folds the long tail into Other', () => {
    const items = ['a', 'b', 'c', 'd'].map((k, i) => ({ key: k, label: k, count: 10 - i }));
    const folded = foldItems(items, 3);
    expect(folded.map((i) => i.key)).toEqual(['a', 'b', '__other']);
    expect(folded[2].count).toBe(8 + 7);
    expect(foldItems([{ key: 'z', label: 'z', count: 0 }], 3)).toEqual([]);
  });

  it('buckets heat values into 5 sequential steps', () => {
    expect(heatLevel(0, 10)).toBe(0);
    expect(heatLevel(1, 10)).toBe(1);
    expect(heatLevel(5, 10)).toBe(3);
    expect(heatLevel(10, 10)).toBe(5);
    expect(heatLevel(3, 0)).toBe(0);
  });
});

describe('labels and formatting', () => {
  it('formats UTC days without shifting them', () => {
    expect(formatDayShort('2026-09-06')).toBe('Sep 6');
    expect(formatDayLong('2026-09-26')).toBe('Sat, Sep 26, 2026');
    expect(formatDayShort('nope')).toBe('nope');
    expect(formatTick(1200)).toBe('1,200');
    expect(formatTick(12000)).toBe('12K');
  });

  it('names countries, hours and weekdays', () => {
    expect(countryName('PT')).toBe('Portugal');
    expect(countryName('XX')).toBe('Unknown');
    expect(hourLabel(23)).toBe('23:00–00:00');
    expect(mondayFirst([7, 1, 2, 3, 4, 5, 6])).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(
      topItem([
        { key: 'a', count: 1 },
        { key: 'b', count: 3 },
      ])?.key,
    ).toBe('b');
  });

  it('finds the busiest weekday from the daily series', () => {
    const series = [
      { day: '2026-09-19', total: 10, unique: 5 }, // Saturday
      { day: '2026-09-20', total: 4, unique: 4 }, // Sunday
      { day: '2026-09-26', total: 12, unique: 9 }, // Saturday
    ];
    expect(busiestWeekday(series)).toEqual({ weekday: 6, name: 'Saturday', total: 22 });
    expect(busiestWeekday([{ day: '2026-09-19', total: 0, unique: 0 }])).toBeNull();
  });
});

describe('date ranges', () => {
  const today = '2026-09-26';

  it('builds inclusive preset ranges ending today', () => {
    expect(presetRange('7d', today)).toEqual({ from: '2026-09-20', to: today });
    expect(rangeDays(presetRange('30d', today).from, today)).toBe(30);
    expect(rangeDays(presetRange('12m', today).from, today)).toBe(365);
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(rangeDays('2026-09-26', '2026-09-25')).toBe(0);
  });

  it('locks long presets on the basic plan', () => {
    expect(presetAllowed('30d', 30)).toBe(true);
    expect(presetAllowed('90d', 30)).toBe(false);
    expect(presetAllowed('12m', 366)).toBe(true);
  });

  it('validates custom ranges with friendly messages', () => {
    expect(validateCustomRange('2026-09-01', '2026-09-10', 366, today)).toBeNull();
    expect(validateCustomRange('', '2026-09-10', 366, today)).toMatch(/start and an end/);
    expect(validateCustomRange('2026-09-10', '2026-09-01', 366, today)).toMatch(/on or after/);
    expect(validateCustomRange('2026-09-01', '2026-10-01', 366, today)).toMatch(/future/);
    expect(validateCustomRange('2026-07-01', '2026-09-01', 30, today)).toBe(
      'Your plan shows the last 30 days.',
    );
  });

  it('resolves URL params and falls back to 30 days when invalid or locked', () => {
    expect(resolveRange({ range: '7d' }, 366, today)).toEqual({
      preset: '7d',
      range: presetRange('7d', today),
    });
    expect(resolveRange({ range: '12m' }, 30, today).preset).toBe('30d');
    expect(resolveRange({ range: 'bogus' }, 366, today).preset).toBe('30d');
    expect(resolveRange({ range: 'custom', from: '2026-09-01', to: '2026-09-05' }, 366, today)).toEqual({
      preset: 'custom',
      range: { from: '2026-09-01', to: '2026-09-05' },
    });
    expect(resolveRange({ range: 'custom', from: '2026-09-05', to: '2026-09-01' }, 366, today).preset).toBe(
      '30d',
    );
  });
});
