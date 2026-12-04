/** Time helpers. All timestamps are integer ms since epoch (UTC). */
export { dayKey, monthKey } from '@qrforge/shared';

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Current time in ms. Wrapped so tests can reason about it; prefer passing `now` explicitly in pure code. */
export function now(): number {
  return Date.now();
}

export function addDays(ts: number, days: number): number {
  return ts + days * DAY;
}

/** Start of the UTC day containing `ts`. */
export function startOfDay(ts: number): number {
  return Math.floor(ts / DAY) * DAY;
}

/** Start of the UTC month containing `ts`. */
export function startOfMonth(ts: number): number {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}
