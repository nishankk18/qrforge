/**
 * Human labels for analytics keys (country codes, languages, devices, hours, weekdays) and small derived stats.
 */
import type { CountItem, SeriesPoint } from '@qrforge/shared/api';
import { parseDayKey } from '@qrforge/shared';

function displayNames(type: 'region' | 'language'): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames(['en'], { type, fallback: 'code' });
  } catch {
    return null;
  }
}

const REGIONS = displayNames('region');
const LANGUAGES = displayNames('language');

/** 'PT' → 'Portugal'; 'XX' / '' → 'Unknown'. */
export function countryName(code: string): string {
  const c = (code || '').trim().toUpperCase();
  if (!c || c === 'XX' || c === 'T1') return c === 'T1' ? 'Tor network' : 'Unknown';
  try {
    return REGIONS?.of(c) ?? c;
  } catch {
    return c;
  }
}

/** 'pt-br' → 'Brazilian Portuguese'; unknown → the tag itself. */
export function languageName(tag: string): string {
  const t = (tag || '').trim();
  if (!t || t === 'xx' || t === '*') return 'Unknown';
  try {
    return LANGUAGES?.of(t) ?? t;
  } catch {
    return t;
  }
}

const DEVICE_LABELS: Record<string, string> = {
  mobile: 'Phone',
  tablet: 'Tablet',
  desktop: 'Computer',
  other: 'Other',
};

export function deviceLabel(key: string): string {
  return DEVICE_LABELS[key] ?? (key ? key.charAt(0).toUpperCase() + key.slice(1) : 'Unknown');
}

/** Generic label for OS / browser keys ('' → 'Unknown'). */
export function plainLabel(key: string): string {
  return key && key !== 'other' ? key : key === 'other' ? 'Other' : 'Unknown';
}

/** 'Lisbon, PT' → 'Lisbon, Portugal' (keeps the raw key when it has no country part). */
export function cityLabel(key: string): string {
  const m = /^(.*),\s*([A-Za-z]{2})$/.exec(key || '');
  if (!m) return key || 'Unknown';
  return `${m[1]}, ${countryName(m[2])}`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 14 → '14:00–15:00' */
export function hourLabel(hour: number): string {
  return `${pad(hour)}:00–${pad((hour + 1) % 24)}:00`;
}

/** Axis ticks for a 24-hour strip: every 6 hours. */
export const HOUR_TICKS: (string | null)[] = Array.from({ length: 24 }, (_, h) =>
  h % 6 === 0 ? pad(h) : null,
);
export const HOUR_LABELS: string[] = Array.from({ length: 24 }, (_, h) => hourLabel(h));

/** API weekdays are 0 = Sunday; the strip shows Monday first. */
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const WEEKDAY_LABELS_MON_FIRST = WEEKDAY_ORDER.map((d) => WEEKDAY_NAMES[d]);
export const WEEKDAY_TICKS_MON_FIRST = WEEKDAY_ORDER.map((d) => WEEKDAY_NAMES[d].slice(0, 3));

/** Reorders a Sunday-first 7-bucket array to Monday first. */
export function mondayFirst(values: readonly number[]): number[] {
  return WEEKDAY_ORDER.map((d) => values[d] ?? 0);
}

/**
 * Busiest weekday computed from the daily series (works on the basic plan too, where `weekdays` is empty).
 * Returns null when there are no scans.
 */
export function busiestWeekday(
  series: readonly SeriesPoint[],
): { weekday: number; name: string; total: number } | null {
  const totals = new Array(7).fill(0) as number[];
  for (const p of series) {
    const ms = parseDayKey(p.day);
    if (!Number.isNaN(ms)) totals[new Date(ms).getUTCDay()] += p.total;
  }
  const max = Math.max(...totals);
  if (max <= 0) return null;
  const weekday = totals.indexOf(max);
  return { weekday, name: WEEKDAY_NAMES[weekday], total: max };
}

/** First item with the highest count (API lists are sorted, but don't rely on it). */
export function topItem(items: readonly CountItem[]): CountItem | null {
  let best: CountItem | null = null;
  for (const i of items) if (i.count > 0 && (!best || i.count > best.count)) best = i;
  return best;
}
