/**
 * Small, dependency-free helpers shared by the browser app and the worker.
 * Everything here must run in browsers, Node and Cloudflare Workers (no DOM, no Node APIs).
 */

/** Alphabet for short-link slugs (base62, case-sensitive). */
export const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Length of server-generated slugs. */
export const DEFAULT_SLUG_LENGTH = 7;

/** Custom slugs (Professional): 3–32 chars of `[A-Za-z0-9_-]`. */
export const CUSTOM_SLUG_REGEX = /^[A-Za-z0-9_-]{3,32}$/;

/** `#RRGGBB` or `#RGB`. */
export const HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/** Maximum accepted URL length for destinations. */
export const MAX_URL_LENGTH = 2048;

function tryParseUrl(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

/**
 * True when `url` is an absolute http(s) URL with a hostname, no embedded credentials and no whitespace.
 * Rejects `javascript:`, `data:`, `file:`, protocol-relative and relative URLs.
 */
export function isSafeHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || /\s/.test(trimmed)) return false;
  const u = tryParseUrl(trimmed);
  if (!u) return false;
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (!u.hostname || u.hostname.length > 253) return false;
  if (u.username || u.password) return false;
  return true;
}

/** Links allowed on hosted landing pages: http(s), mailto: and tel:. */
export function isSafeLinkUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (isSafeHttpUrl(trimmed)) return true;
  return /^mailto:[^\s<>"]+$/i.test(trimmed) || /^tel:\+?[0-9()\-.\s]{3,32}$/i.test(trimmed);
}

/**
 * Normalises user-typed URLs: trims and prefixes `https://` when no scheme is present
 * (`example.com/menu` → `https://example.com/menu`). Does NOT validate; pair with `isSafeHttpUrl`.
 */
export function normalizeUrl(input: string): string {
  const s = input.trim();
  if (!s) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return `https://${s}`;
}

/**
 * Rewrites the host of an http(s) URL to the form browsers actually connect to (percent-escapes decoded, IDNA/punycode,
 * fullwidth letters and ideographic dots folded, lower case; a host that differs only in case is left as typed —
 * every host check lower-cases anyway — `https://%65vil.com`, `https://ｅｖｉｌ.com` and
 * `https://evil。com` all become `https://evil.com`) and keeps the rest of the URL exactly as typed. Stored
 * destinations are canonical, so the blocklist and its retroactive sweep see the real host. Other input: unchanged.
 */
export function canonicalizeUrlHost(input: string): string {
  const m = /^(https?:\/\/)([^/?#\\]*)([\s\S]*)$/i.exec(input);
  if (!m) return input;
  const u = tryParseUrl(input);
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:') || !u.host) return input;
  const at = m[2].lastIndexOf('@');
  const userinfo = at >= 0 ? m[2].slice(0, at + 1) : '';
  const hostPort = at >= 0 ? m[2].slice(at + 1) : m[2];
  if (hostPort.toLowerCase() === u.host) return input;
  return `${m[1]}${userinfo}${u.host}${m[3]}`;
}

/** Lower-cased hostname of an URL, or null. */
export function hostnameOf(url: string): string | null {
  const u = tryParseUrl(url);
  return u ? u.hostname.toLowerCase() : null;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
};

/** Escapes a value for safe interpolation into HTML text AND quoted attribute values. */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"'`]/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Formats an integer with thousands separators (`12,345`). */
export function formatNumber(n: number | null | undefined, locale = 'en-US'): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (!Number.isFinite(n)) return '∞';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(n);
}

/** Compact number (`1.2K`, `3.4M`) for stat tiles. */
export function formatCompact(n: number | null | undefined, locale = 'en-US'): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (!Number.isFinite(n)) return '∞';
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/** `$9.99` from cents. */
export function formatPrice(cents: number, currency = 'USD', locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(cents / 100);
}

/** Human file size (`1.4 MB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

/** `'YYYY-MM'` (UTC) — key of `usage_monthly`. */
export function monthKey(ts: number = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 7);
}

/** `'YYYY-MM-DD'` (UTC). */
export function dayKey(ts: number = Date.now()): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/** Parses `'YYYY-MM-DD'` as UTC midnight (ms). Returns NaN on bad input. */
export function parseDayKey(day: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return Number.NaN;
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** Start (00:00:00.000 UTC) of the UTC calendar day containing `ms`. */
export function startOfUtcDay(ms: number): number {
  return Math.floor(ms / 86_400_000) * 86_400_000;
}

const utcDateFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The UTC calendar date of `ms`, whatever the viewer's time zone: `Oct 3, 2027` (default, `month: 'short'`) or
 * `October 3, 2027` (`month: 'long'`, used by emails). Every date that belongs to the plan-expiry / data-retention
 * rules (end of plan, last day the data is kept) is a UTC day — the daily cron works in UTC days — so the app and the
 * emails must both show it with this helper (emails add " (UTC)" after it).
 */
export function formatUtcDate(
  ms: number,
  locale = 'en-US',
  opts: { month?: 'long' | 'short' } = {},
): string {
  const month = opts.month ?? 'short';
  const key = `${locale}|${month}`;
  let f = utcDateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { year: 'numeric', month, day: 'numeric', timeZone: 'UTC' });
    if (utcDateFormatters.size >= 32) utcDateFormatters.clear();
    utcDateFormatters.set(key, f);
  }
  return f.format(ms);
}

/**
 * Whether a coupon's "Valid until <expiresOn>" day is over. `todayKey` is today's 'YYYY-MM-DD' where the visitor is
 * (the coupon has no zone of its own): the landing page passes the visitor's zone, the app preview the browser's.
 * A missing or malformed `expiresOn` never ends.
 */
export function couponEnded(expiresOn: unknown, todayKey: string): boolean {
  return typeof expiresOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expiresOn) && expiresOn < todayKey;
}

/** "2 hours ago" / "in 3 days" style relative time. */
export function formatRelativeTime(ts: number, now: number = Date.now(), locale = 'en-US'): string {
  const diff = ts - now;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const table: [number, Intl.RelativeTimeFormatUnit][] = [
    [60_000, 'second'],
    [3_600_000, 'minute'],
    [86_400_000, 'hour'],
    [7 * 86_400_000, 'day'],
    [30 * 86_400_000, 'week'],
    [365 * 86_400_000, 'month'],
  ];
  const divisors: Record<string, number> = {
    second: 1000,
    minute: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
    year: 365 * 86_400_000,
  };
  let unit: Intl.RelativeTimeFormatUnit = 'year';
  for (const [limit, u] of table) {
    if (abs < limit) {
      unit = u;
      break;
    }
  }
  if (abs < 45_000) return 'just now';
  return rtf.format(Math.round(diff / divisors[unit as string]), unit);
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, Math.max(0, max - 1))}…`;
}

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value);
}

/** `#abc` → `#AABBCC`; returns null for invalid input. */
export function normalizeHex(value: string): string | null {
  const v = value.trim();
  const withHash = v.startsWith('#') ? v : `#${v}`;
  if (!HEX_COLOR_REGEX.test(withHash)) return null;
  if (withHash.length === 4) {
    return `#${withHash[1]}${withHash[1]}${withHash[2]}${withHash[2]}${withHash[3]}${withHash[3]}`.toUpperCase();
  }
  return withHash.toUpperCase();
}

const SLASH = 0x2f; // '/'
const DASH = 0x2d; // '-'

/**
 * `value` without its trailing slashes: `https://q.example.com//` → `https://q.example.com`, `///` → ''. Slashes
 * anywhere else are kept. Use it instead of a `/+$` regex replace, which backtracks in quadratic time on a long run
 * of slashes that is not at the end of the string (polynomial ReDoS); this is one linear scan from the end.
 */
export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === SLASH) end--;
  return value.slice(0, end);
}

/** Filesystem-safe download name: `Spring menu · table cards` → `spring-menu-table-cards`. */
export function safeFileName(name: string, fallback = 'qr-code'): string {
  const dashed = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  // Trim leading/trailing dashes by index (linear), not with a `^-+|-+$` regex (quadratic on long runs).
  let start = 0;
  let end = dashed.length;
  while (start < end && dashed.charCodeAt(start) === DASH) start++;
  while (end > start && dashed.charCodeAt(end - 1) === DASH) end--;
  const s = dashed.slice(start, end).slice(0, 60);
  return s || fallback;
}

/** UTM parameters appended to http(s) destinations of dynamic codes. */
export interface UtmParams {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
  term?: string | null;
  content?: string | null;
}

/**
 * Adds `utm_*` query params to an http(s) URL (existing utm params in the URL win).
 * Non-http URLs (mailto:, tel:, …) and empty utm objects are returned unchanged.
 */
export function appendUtm(url: string, utm?: UtmParams | null): string {
  if (!utm || !isSafeHttpUrl(url)) return url;
  const entries = (['source', 'medium', 'campaign', 'term', 'content'] as const)
    .map((k) => [k, utm[k]?.trim()] as const)
    .filter((e): e is readonly [(typeof e)[0], string] => !!e[1]);
  if (entries.length === 0) return url;
  const u = new URL(url);
  for (const [k, v] of entries) {
    const key = `utm_${k}`;
    if (!u.searchParams.has(key)) u.searchParams.set(key, v);
  }
  return u.toString();
}

export interface VideoEmbed {
  provider: 'youtube' | 'vimeo';
  id: string;
  /** Privacy-friendly embed URL (youtube-nocookie / player.vimeo.com). */
  embedUrl: string;
}

/** Parses YouTube / Vimeo watch URLs into embed info (null for anything else). */
export function parseVideoEmbed(url: string): VideoEmbed | null {
  const u = isSafeHttpUrl(url) ? new URL(url) : null;
  if (!u) return null;
  const host = u.hostname.replace(/^www\.|^m\./, '').toLowerCase();
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0] || null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com' || host === 'music.youtube.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/?#]+)/);
      id = m ? m[1] : null;
    }
  }
  if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) {
    return { provider: 'youtube', id, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/(?:^|\/)(\d{5,12})(?:$|\/)/);
    if (m) return { provider: 'vimeo', id: m[1], embedUrl: `https://player.vimeo.com/video/${m[1]}` };
  }
  return null;
}

/** Builds a short URL from a base (`https://q.example.com`) and slug. */
export function joinShortUrl(base: string, slug: string): string {
  return `${trimTrailingSlashes(base)}/${slug}`;
}

/** Keeps only digits (and a leading `+` when `keepPlus`). */
export function digitsOnly(value: string, keepPlus = false): string {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D+/g, '');
  return keepPlus && trimmed.startsWith('+') ? `+${digits}` : digits;
}

/**
 * Intl.DateTimeFormat objects are expensive to build (~35 µs each, on a 10 ms CPU budget per request): the helpers
 * below memoise them per zone. Bounded: cleared when it grows past a few hundred zones.
 */
const MEMO_MAX = 256;
const zoneValidity = new Map<string, boolean>();
const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** True for IANA time zones the runtime knows (Workers, browsers and Node ship full ICU data). */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  const known = zoneValidity.get(tz);
  if (known !== undefined) return known;
  let ok: boolean;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    ok = true;
  } catch {
    ok = false;
  }
  if (zoneValidity.size >= MEMO_MAX) zoneValidity.clear();
  zoneValidity.set(tz, ok);
  return ok;
}

function offsetFormatter(tz: string): Intl.DateTimeFormat {
  let f = offsetFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    if (offsetFormatters.size >= MEMO_MAX) offsetFormatters.clear();
    offsetFormatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at instant `ts`, in ms (e.g. +7_200_000 for Europe/Berlin in summer). */
export function timeZoneOffsetMs(ts: number, tz: string): number {
  const parts = offsetFormatter(tz).formatToParts(new Date(ts));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/**
 * Converts a wall-clock time in `tz` to a UTC epoch (ms). DST gaps and overlaps resolve to a nearby valid instant.
 */
export function zonedTimeToUtc(
  parts: { year: number; month: number; day: number; hour?: number; minute?: number; second?: number },
  tz: string,
): number {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  const first = timeZoneOffsetMs(guess - timeZoneOffsetMs(guess, tz), tz);
  const utc = guess - first;
  const check = timeZoneOffsetMs(utc, tz);
  return check === first ? utc : guess - check;
}

/** Safe relative redirect path check (must start with a single `/`). Used for `?redirect=` params. */
export function isSafeRedirectPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !path.includes('\\') &&
    // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
    !/[\u0000-\u001f]/.test(path)
  );
}
