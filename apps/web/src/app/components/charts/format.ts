/**
 * Formatting for chart labels. Analytics days are UTC calendar days ('YYYY-MM-DD'), so every formatter
 * pins the time zone to UTC — otherwise users west of Greenwich would see every label one day early.
 */
import { formatCompact, formatNumber, parseDayKey } from '@qrforge/shared';

const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const LONG = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 'Sep 6' */
export function formatDayShort(day: string): string {
  const ms = parseDayKey(day);
  return Number.isNaN(ms) ? day : SHORT.format(ms);
}

/** 'Sat, Sep 6, 2026' */
export function formatDayLong(day: string): string {
  const ms = parseDayKey(day);
  return Number.isNaN(ms) ? day : LONG.format(ms);
}

/** 'Sep 2026' */
export function formatMonth(day: string): string {
  const ms = parseDayKey(day);
  return Number.isNaN(ms) ? day : MONTH.format(ms);
}

/** Axis tick: full number below 10,000, compact above ('12K'). */
export function formatTick(value: number): string {
  return Math.abs(value) >= 10_000 ? formatCompact(value) : formatNumber(value);
}

/** '1 scan' / '1,234 scans' */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
}
