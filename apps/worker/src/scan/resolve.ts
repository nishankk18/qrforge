/**
 * Pure scan-rule logic (SPEC §6): access gates (pause / expiry / scan limit) and smart-redirect resolution
 * (schedule → geo → device → lang → A/B). No I/O here so every branch is unit-testable.
 */
import { isSafeHttpUrl, isValidTimeZone, type PlanInfo, type Rules } from '@qrforge/shared';
import type { CodeRow } from '../lib/db';
import type { DeviceKind, OsName } from './ua';

// ───────────────────────── access gates ─────────────────────────

/**
 * Why a code does not show its content right now (null = it does). Password is handled separately.
 * `expired`/`plan`: the workspace's plan has ended (every dynamic code of it shows the expired page, never bypassed);
 * `paused`/`owner`: a member paused the code (it keeps the paused page, also once the plan has ended).
 */
export type Block = { kind: 'paused'; reason: 'owner' } | { kind: 'expired'; reason: 'plan' | 'date' | 'limit' };

/**
 * Pause / expiry checks in SPEC order: status paused → org plan none → expiresAt → scanLimit.
 * `scanCount` should be the freshest known count (the route re-reads it when a scan limit is set).
 * Blocked / trashed codes are handled before this (they never reach the content).
 */
export function evaluateBlock(
  code: Pick<CodeRow, 'status'>,
  plan: Pick<PlanInfo, 'plan'>,
  rules: Rules,
  scanCount: number,
  now: number,
): Block | null {
  if (code.status === 'paused') return { kind: 'paused', reason: 'owner' };
  if (plan.plan === 'none') return { kind: 'expired', reason: 'plan' };
  if (typeof rules.expiresAt === 'number' && now >= rules.expiresAt)
    return { kind: 'expired', reason: 'date' };
  if (typeof rules.scanLimit === 'number' && scanCount >= rules.scanLimit) {
    return { kind: 'expired', reason: 'limit' };
  }
  return null;
}

// ───────────────────────── visitor context ─────────────────────────

export interface VisitorInfo {
  now: number;
  /** ISO-2 from request.cf.country (upper case) or null. */
  country: string | null;
  os: OsName;
  device: DeviceKind;
  /** Primary language subtags in preference order (see parseAcceptLanguage). */
  langs: string[];
  /** [0, 1) — injectable for tests. */
  random: () => number;
}

/**
 * Accept-Language → primary subtags ordered by q (desc), de-duplicated, at most 8.
 * `de-CH,de;q=0.9,en;q=0.8,*;q=0.1` → ['de', 'en'].
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  const entries: { tag: string; q: number; i: number }[] = [];
  const parts = header.slice(0, 512).split(',');
  for (let i = 0; i < parts.length && entries.length < 16; i++) {
    const [rawTag, ...params] = parts[i].trim().split(';');
    const tag = rawTag.trim().toLowerCase().split('-')[0];
    if (!/^[a-z]{2,3}$/.test(tag)) continue;
    let q = 1;
    for (const p of params) {
      const m = p.trim().match(/^q=([0-9.]+)$/i);
      if (m) q = Number(m[1]);
    }
    if (!Number.isFinite(q) || q <= 0) continue;
    entries.push({ tag, q, i });
  }
  entries.sort((a, b) => b.q - a.q || a.i - b.i);
  const out: string[] = [];
  for (const e of entries) if (!out.includes(e.tag)) out.push(e.tag);
  return out.slice(0, 8);
}

// ───────────────────────── schedule (IANA time zones) ─────────────────────────

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
/** Intl formatters are relatively expensive to build; keep one per zone for the isolate's lifetime. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    if (formatters.size > 200) formatters.clear();
    formatters.set(tz, f);
  }
  return f;
}

/** Local weekday (0 = Sunday) and minutes since midnight of `ts` in `tz`. */
export function zonedDayMinutes(ts: number, tz: string): { day: number; minutes: number } {
  const parts = formatterFor(tz).formatToParts(new Date(ts));
  let day = 0;
  let hour = 0;
  let minute = 0;
  for (const p of parts) {
    if (p.type === 'weekday') day = WEEKDAYS[p.value] ?? 0;
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
  }
  return { day, minutes: hour * 60 + minute };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/**
 * Whether a schedule window is active. `end` is exclusive; `end < start` spans midnight (the part after
 * midnight belongs to the previous day's window); `start == end` means the whole day.
 */
export function windowMatches(
  w: { days: number[]; start: string; end: string },
  local: { day: number; minutes: number },
): boolean {
  const start = toMinutes(w.start);
  const end = toMinutes(w.end);
  const t = local.minutes;
  if (start === end) return w.days.includes(local.day);
  if (start < end) return w.days.includes(local.day) && t >= start && t < end;
  const prevDay = (local.day + 6) % 7;
  return (w.days.includes(local.day) && t >= start) || (w.days.includes(prevDay) && t < end);
}

// ───────────────────────── A/B ─────────────────────────

/** Weighted random pick; returns the variant index. */
export function pickWeighted(weights: number[], random: () => number): number {
  const total = weights.reduce((s, w) => s + (w > 0 ? w : 0), 0);
  if (total <= 0) return 0;
  let r = Math.min(Math.max(random(), 0), 0.999999999) * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i] > 0 ? weights[i] : 0;
    if (r < w) return i;
    r -= w;
  }
  return weights.length - 1;
}

// ───────────────────────── smart redirects ─────────────────────────

export interface RuleTarget {
  url: string;
  /** Stored in scans.variant: `schedule:0`, `geo:1`, `device:ios`, `lang:0`, `ab:1`. */
  variant: string;
}

/** Only http(s) rule destinations are ever used (they were validated on write; this re-checks). */
function ok(url: string | undefined | null): url is string {
  return isSafeHttpUrl(url);
}

/**
 * First matching smart-redirect rule, in SPEC order: schedule → geo → device → lang → A/B.
 * Returns null when nothing matches (→ the code's default destination).
 */
export function resolveRuleTarget(rules: Rules, v: VisitorInfo): RuleTarget | null {
  const schedule = rules.schedule;
  if (schedule && isValidTimeZone(schedule.tz) && schedule.windows.length) {
    const local = zonedDayMinutes(v.now, schedule.tz);
    const i = schedule.windows.findIndex((w) => windowMatches(w, local));
    if (i >= 0 && ok(schedule.windows[i].url))
      return { url: schedule.windows[i].url, variant: `schedule:${i}` };
  }

  if (v.country && rules.geo?.length) {
    const country = v.country.toUpperCase();
    const i = rules.geo.findIndex((g) => g.countries.includes(country));
    if (i >= 0 && ok(rules.geo[i].url)) return { url: rules.geo[i].url, variant: `geo:${i}` };
  }

  const device = rules.device;
  if (device) {
    if (v.os === 'iOS' && ok(device.ios)) return { url: device.ios, variant: 'device:ios' };
    if (v.os === 'Android' && ok(device.android)) return { url: device.android, variant: 'device:android' };
    if (v.device === 'desktop' && ok(device.desktop))
      return { url: device.desktop, variant: 'device:desktop' };
  }

  if (rules.lang?.length && v.langs.length) {
    // Visitor preference order wins: a German-first visitor gets the German rule even if an English rule is listed first.
    for (const lang of v.langs) {
      const i = rules.lang.findIndex((l) => l.langs.includes(lang));
      if (i >= 0 && ok(rules.lang[i].url)) return { url: rules.lang[i].url, variant: `lang:${i}` };
    }
  }

  const variants = rules.ab?.variants ?? [];
  if (variants.length >= 2) {
    const i = pickWeighted(
      variants.map((x) => x.weight),
      v.random,
    );
    if (ok(variants[i]?.url)) return { url: variants[i].url, variant: `ab:${i}` };
  }
  return null;
}

/** Names of the smart rules a code has (for the preview card). */
export function smartRuleNames(rules: Rules): string[] {
  const out: string[] = [];
  if (rules.schedule?.windows.length) out.push('time schedule');
  if (rules.geo?.length) out.push('country');
  if (rules.device && Object.values(rules.device).some(Boolean)) out.push('device');
  if (rules.lang?.length) out.push('language');
  if (rules.ab?.variants.length) out.push('A/B split');
  return out;
}
