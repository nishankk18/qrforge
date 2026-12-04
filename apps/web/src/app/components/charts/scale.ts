/**
 * Pure geometry helpers shared by the hand-built SVG charts (no DOM, unit-tested in apps/web/test/charts.test.ts).
 *
 * Mark specs follow the dataviz rules used across the app: bars ≤ 24 px thick with a 4 px rounded data end,
 * a 2 px surface gap between neighbouring bars, 2 px lines and a ~10 % area wash.
 */

/** Largest bar thickness in px. */
export const MAX_BAR_WIDTH = 24;
/** Surface gap between touching bars in px. */
export const BAR_GAP = 2;
/** Radius of the rounded data end of a bar. */
export const BAR_RADIUS = 4;

/** A "nice" step (1, 2, 2.5, 5 × 10^k) at or above `rough`. */
export function niceStep(rough: number): number {
  if (!Number.isFinite(rough) || rough <= 0) return 1;
  const exp = Math.floor(Math.log10(rough));
  const base = 10 ** exp;
  const f = rough / base;
  let nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  // counts are integers: 2.5 is only nice from 25 upwards, and never step by less than 1
  if (nice === 2.5 && base < 10) nice = 5;
  return Math.max(1, nice * base);
}

/**
 * Clean y-axis ticks from 0 up to a rounded maximum that is ≥ `max`, with at most `count` intervals.
 * `niceTicks(0)` → [0, 1] so an empty chart still has a sensible axis.
 */
export function niceTicks(max: number, count = 4): number[] {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 0;
  if (safeMax === 0) return [0, 1];
  const step = niceStep(safeMax / Math.max(1, count));
  const top = Math.ceil(safeMax / step) * step;
  const ticks: number[] = [];
  // round to avoid float drift (2.5 steps)
  for (let v = 0; v <= top + step / 1000; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

/** Linear scale mapping `domain` → `range` (no clamping). A zero-width domain maps everything to range[0]. */
export function scaleLinear(domain: [number, number], range: [number, number]): (value: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0;
  if (span === 0) return () => r0;
  return (value: number) => r0 + ((value - d0) / span) * (r1 - r0);
}

export interface BandLayout {
  /** Width of one slot. */
  step: number;
  /** Painted bar thickness (≤ MAX_BAR_WIDTH, leaves ≥ BAR_GAP of air when the slot allows). */
  barWidth: number;
  /** Left x of bar `i`. */
  x: (i: number) => number;
  /** Centre x of slot `i`. */
  center: (i: number) => number;
}

/** Evenly spaced slots for `n` bars across `width` px, bars centred in their slot. */
export function bandLayout(n: number, width: number, maxBar = MAX_BAR_WIDTH, gap = BAR_GAP): BandLayout {
  const count = Math.max(1, n);
  const step = Math.max(0, width) / count;
  // Too narrow for a gap: bars touch (callers switch to an area chart long before this).
  const tight = step < gap + 1;
  // 72 % of the slot, but always leave at least the surface gap, never thicker than maxBar
  const barWidth = tight ? Math.max(0.5, step) : Math.max(1, Math.min(maxBar, step * 0.72, step - gap));
  const inset = (step - barWidth) / 2;
  return {
    step,
    barWidth,
    x: (i) => i * step + inset,
    center: (i) => i * step + step / 2,
  };
}

/** Index of the slot under `x` (clamped to 0…n-1). */
export function nearestIndex(x: number, step: number, n: number): number {
  if (n <= 0 || step <= 0) return 0;
  return Math.min(n - 1, Math.max(0, Math.floor(x / step)));
}

/** Nearest point index for evenly spaced points at 0, step, 2·step… (line/area charts). */
export function nearestPointIndex(x: number, step: number, n: number): number {
  if (n <= 1 || step <= 0) return 0;
  return Math.min(n - 1, Math.max(0, Math.round(x / step)));
}

/**
 * Indices that get an axis label: first and last always, the rest evenly spaced, at most `maxLabels` in total.
 */
export function pickLabelIndices(n: number, maxLabels: number): number[] {
  if (n <= 0) return [];
  if (n === 1) return [0];
  const k = Math.max(2, Math.min(n, Math.floor(maxLabels)));
  const out = new Set<number>();
  for (let j = 0; j < k; j++) out.add(Math.round((j * (n - 1)) / (k - 1)));
  return [...out].sort((a, b) => a - b);
}

/**
 * Whole-number percentages of the total that add up to exactly 100 (largest remainder), or all zeros when the
 * total is 0. Used for share bars so rows never read "101 %".
 */
export function sharePercents(values: readonly number[], total?: number): number[] {
  const sum = total ?? values.reduce((a, b) => a + Math.max(0, b), 0);
  if (!sum || sum <= 0) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(0, v) / sum) * 100);
  const floors = raw.map(Math.floor);
  // only distribute the remainder when the values cover the whole total
  const covered = values.reduce((a, b) => a + Math.max(0, b), 0);
  if (Math.abs(covered - sum) > 1e-9) return raw.map((r) => Math.round(r));
  let remaining = 100 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i] += 1;
    remaining -= 1;
  }
  return floors;
}

/** Number of intensity steps in heat strips (plus the "zero" step). */
export const HEAT_STEPS = 5;

/** 0 for no scans, else 1…HEAT_STEPS (linear buckets relative to the max). */
export function heatLevel(value: number, max: number, steps = HEAT_STEPS): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(steps, Math.max(1, Math.ceil((value / max) * steps)));
}

/**
 * SVG path of a bar growing up from the baseline with a rounded data end (top) and square base.
 * Heights smaller than the radius shrink the radius so the shape never inverts.
 */
export function roundedTopBarPath(
  x: number,
  y: number,
  width: number,
  height: number,
  radius = BAR_RADIUS,
): string {
  if (height <= 0 || width <= 0) return '';
  const r = Math.max(0, Math.min(radius, width / 2, height));
  const f = (n: number) => (Math.round(n * 100) / 100).toString();
  const bottom = y + height;
  const right = x + width;
  return [
    `M${f(x)} ${f(bottom)}`,
    `V${f(y + r)}`,
    `Q${f(x)} ${f(y)} ${f(x + r)} ${f(y)}`,
    `H${f(right - r)}`,
    `Q${f(right)} ${f(y)} ${f(right)} ${f(y + r)}`,
    `V${f(bottom)}`,
    'Z',
  ].join('');
}

export interface Point {
  x: number;
  y: number;
}

/** Polyline path through points (`M x y L …`). */
export function linePath(points: readonly Point[]): string {
  if (points.length === 0) return '';
  const f = (n: number) => (Math.round(n * 100) / 100).toString();
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${f(p.x)} ${f(p.y)}`).join('');
}

/** Closed area path from the line down to `baseline`. */
export function areaPath(points: readonly Point[], baseline: number): string {
  if (points.length === 0) return '';
  const f = (n: number) => (Math.round(n * 100) / 100).toString();
  const first = points[0];
  const last = points[points.length - 1];
  return `${linePath(points)}L${f(last.x)} ${f(baseline)}L${f(first.x)} ${f(baseline)}Z`;
}

/** Rough label width in px for the IBM Plex Mono 12 px axis font (≈ 7.2 px per character). */
export function estimateLabelWidth(text: string, charWidth = 7.2): number {
  return Math.ceil(text.length * charWidth);
}
