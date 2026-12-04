/**
 * Analytics date ranges. All days are UTC calendar days 'YYYY-MM-DD' (the API aggregates by UTC day), `to` inclusive.
 */
import { dayKey, parseDayKey } from '@qrforge/shared';

export type RangePreset = '7d' | '30d' | '90d' | '12m' | 'custom';

export interface RangePresetDef {
  id: Exclude<RangePreset, 'custom'>;
  label: string;
  days: number;
}

export const RANGE_PRESETS: readonly RangePresetDef[] = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '90 days', days: 90 },
  { id: '12m', label: '12 months', days: 365 },
];

export const DEFAULT_PRESET: Exclude<RangePreset, 'custom'> = '30d';

export interface DayRange {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;

export function isRangePreset(value: unknown): value is RangePreset {
  return value === 'custom' || RANGE_PRESETS.some((p) => p.id === value);
}

/** 'YYYY-MM-DD' shifted by n days. */
export function addDays(day: string, n: number): string {
  return dayKey(parseDayKey(day) + n * DAY_MS);
}

/** Inclusive number of days between two day keys (0 when invalid or reversed). */
export function rangeDays(from: string, to: string): number {
  const a = parseDayKey(from);
  const b = parseDayKey(to);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return 0;
  return Math.round((b - a) / DAY_MS) + 1;
}

/** Range ending today (inclusive) for a preset. */
export function presetRange(preset: Exclude<RangePreset, 'custom'>, today: string = dayKey()): DayRange {
  const def = RANGE_PRESETS.find((p) => p.id === preset) ?? RANGE_PRESETS[1];
  return { from: addDays(today, -(def.days - 1)), to: today };
}

/** Whether a preset fits in the plan's analytics window. */
export function presetAllowed(preset: Exclude<RangePreset, 'custom'>, maxDays: number): boolean {
  const def = RANGE_PRESETS.find((p) => p.id === preset);
  return !!def && def.days <= maxDays;
}

/**
 * Validates a custom range. Returns a friendly error or null.
 * `earliest` is the first day the plan can see (today − maxDays + 1).
 */
export function validateCustomRange(
  from: string,
  to: string,
  maxDays: number,
  today: string = dayKey(),
): string | null {
  if (!from || !to) return 'Pick a start and an end date.';
  if (Number.isNaN(parseDayKey(from)) || Number.isNaN(parseDayKey(to))) return 'Use real dates.';
  if (to < from) return 'The end date must be on or after the start date.';
  if (to > today) return 'The end date cannot be in the future.';
  const earliest = addDays(today, -(maxDays - 1));
  if (from < earliest) {
    return maxDays <= 31
      ? `Your plan shows the last ${maxDays} days.`
      : `You can look back up to ${maxDays} days.`;
  }
  return null;
}

/** Resolves the effective range from URL params, falling back to the default preset when invalid. */
export function resolveRange(
  params: { range?: string | null; from?: string | null; to?: string | null },
  maxDays: number,
  today: string = dayKey(),
): { preset: RangePreset; range: DayRange } {
  const preset = isRangePreset(params.range) ? params.range : DEFAULT_PRESET;
  if (preset === 'custom') {
    const from = params.from ?? '';
    const to = params.to ?? '';
    if (!validateCustomRange(from, to, maxDays, today)) return { preset, range: { from, to } };
    return { preset: DEFAULT_PRESET, range: presetRange(DEFAULT_PRESET, today) };
  }
  if (!presetAllowed(preset, maxDays)) {
    return { preset: DEFAULT_PRESET, range: presetRange(DEFAULT_PRESET, today) };
  }
  return { preset, range: presetRange(preset, today) };
}
