/**
 * Scan analytics (SPEC §7). Mounted at `/api/analytics`. Viewer+.
 *
 * - GET /            ?codeId&from&to → AnalyticsResponse
 * - GET /export.csv  ?codeId&from&to → text/csv of raw scans (csvExport feature)
 *
 * Ranges are inclusive UTC days. Default = last 30 days. Basic analytics (Starter, or no plan) is clamped to the
 * last `limits.analyticsDays` days and only fills total/unique/series/countries/devices (`limited: true`); full
 * analytics allows any range up to `limits.analyticsDays` (366) days.
 *
 * Cost (D1 bills rows read; on Workers Free an exhausted daily quota fails EVERY query, redirects included):
 * - finished days come from the daily rollups (lib/rollup.ts, one row per code and day) — a 12-month view reads about
 *   active codes × days rows instead of ~8 rows per scan;
 * - only scans the cron has not rolled up yet (today) are read raw: at most 4 passes (hour buckets; country×city;
 *   device×os×browser×lang; top codes);
 * - per-code queries are forced onto the (code_id, ts) index (`+s.org_id`), never the org-wide one;
 * - responses for ranges that ended before today are cached 10 minutes per colo; cache misses are rate-limited per
 *   workspace (RL_PUBLIC).
 */
import {
  clamp,
  dayKey,
  parseDayKey,
  safeFileName,
  type PlanInfo,
} from '@qrforge/shared';
import {
  ANALYTICS_CSV_COLUMNS,
  ANALYTICS_EXPORT_NEXT_HEADER,
  AnalyticsQuerySchema,
  DEFAULT_ANALYTICS_DAYS,
  MAX_ANALYTICS_DAYS,
  type AnalyticsResponse,
  type CountItem,
  type SeriesPoint,
} from '@qrforge/shared/api';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import { getOrgContext, requireFeature, requireOrg } from '../lib/context';
import { all, batch, first, stmt, type SqlValue } from '../lib/db';
import { HttpError, notFound, readQuery } from '../lib/http';
import { enforceRateLimit } from '../lib/ratelimit';
import { RAW_MARGIN_MS, ROLLUP_SEP, readRollupState } from '../lib/rollup';
import { DAY, HOUR } from '../lib/time';
import { cacheGetJson, cachePutJson } from '../scan/cache';

export const analyticsRoutes = new Hono<AppEnv>();

// ───────────────────────── range & filter ─────────────────────────

export interface AnalyticsRange {
  /** Inclusive first day 'YYYY-MM-DD'. */
  from: string;
  /** Inclusive last day 'YYYY-MM-DD'. */
  to: string;
  /** ms, inclusive. */
  startMs: number;
  /** ms, exclusive (start of the day after `to`). */
  endMs: number;
  days: number;
}

/**
 * Resolves the requested range against the plan:
 * - `to` defaults to today and never goes past today; `from` defaults to 30 days ending at `to`;
 * - basic analytics: nothing older than the last `analyticsDays` days (range moved inside that window);
 * - full analytics: at most `analyticsDays` (≤ 366) days long, trimmed from the start.
 */
export function resolveRange(
  query: { from?: string; to?: string },
  plan: Pick<PlanInfo, 'features' | 'limits'>,
  now: number = Date.now(),
): AnalyticsRange {
  const today = parseDayKey(dayKey(now));
  const maxDays = clamp(plan.limits.analyticsDays || DEFAULT_ANALYTICS_DAYS, 1, MAX_ANALYTICS_DAYS);

  const parse = (value: string | undefined, field: 'from' | 'to'): number | null => {
    if (!value) return null;
    const ms = parseDayKey(value);
    // parseDayKey accepts 2026-02-31 (Date rolls over); require a round trip.
    if (Number.isNaN(ms) || dayKey(ms) !== value) {
      throw new HttpError('validation', 'Use a real date in the format YYYY-MM-DD.', {
        fields: { [field]: 'Use a real date in the format YYYY-MM-DD.' },
      });
    }
    return ms;
  };

  let to = parse(query.to, 'to') ?? today;
  let from = parse(query.from, 'from') ?? to - (DEFAULT_ANALYTICS_DAYS - 1) * DAY;
  if (from > to) {
    throw new HttpError('validation', 'The start date must be on or before the end date.', {
      fields: { from: 'The start date must be on or before the end date.' },
    });
  }
  to = Math.min(to, today);
  from = Math.min(from, to);

  if (plan.features.analytics !== 'full') {
    const earliest = today - (maxDays - 1) * DAY;
    from = Math.max(from, earliest);
    to = Math.max(to, from);
  }
  if ((to - from) / DAY + 1 > maxDays) from = to - (maxDays - 1) * DAY;

  return {
    from: dayKey(from),
    to: dayKey(to),
    startMs: from,
    endMs: to + DAY,
    days: Math.round((to - from) / DAY) + 1,
  };
}

/**
 * `WHERE` clause shared by every raw-scan query (always org-scoped; code filter optional). Alias `s` = scans.
 * Per code, `+s.org_id` keeps the org check as a plain filter so SQLite walks idx_scans_code_ts (this code's scans
 * only) instead of idx_scans_org_ts (every scan of the workspace) — D1 never runs ANALYZE on its own.
 */
export function scanFilter(
  orgId: string,
  range: Pick<AnalyticsRange, 'startMs' | 'endMs'>,
  codeId: string | null,
): { sql: string; params: SqlValue[] } {
  return codeId
    ? {
        sql: 's.code_id = ? AND +s.org_id = ? AND s.ts >= ? AND s.ts < ?',
        params: [codeId, orgId, range.startMs, range.endMs],
      }
    : { sql: 's.org_id = ? AND s.ts >= ? AND s.ts < ?', params: [orgId, range.startMs, range.endMs] };
}

/** Same for the rollup table (alias `d` = scan_daily), days [firstDay, endDay). */
function rollupFilter(
  orgId: string,
  firstDay: number,
  endDay: number,
  codeId: string | null,
): { sql: string; params: SqlValue[] } {
  return codeId
    ? { sql: 'd.code_id = ? AND +d.org_id = ? AND d.day >= ? AND d.day < ?', params: [codeId, orgId, firstDay, endDay] }
    : { sql: 'd.org_id = ? AND d.day >= ? AND d.day < ?', params: [orgId, firstDay, endDay] };
}

/** 404 unless the code belongs to the active org (trashed codes stay readable). */
async function assertOrgCode(env: Env, orgId: string, codeId: string | undefined) {
  if (!codeId) return null;
  const code = await first<{ id: string; name: string; slug: string | null }>(
    env.DB,
    'SELECT id, name, slug FROM qr_codes WHERE id = ? AND org_id = ?',
    codeId,
    orgId,
  );
  if (!code) throw notFound('QR code not found.');
  return code;
}

// ───────────────────────── aggregation ─────────────────────────

const LIST_LIMIT = 100;
const TOP_CODES_LIMIT = 10;
/** Candidates per part (rolled / raw) before the top 10 are picked from their sum. */
const TOP_MERGE_LIMIT = 100;

/** Map of counts → sorted CountItem[] (count desc, key asc), capped. */
function toCountItems(map: Map<string, number>, limit = LIST_LIMIT): CountItem[] {
  return [...map.entries()]
    .filter(([, n]) => n > 0)
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

function bump(map: Map<string, number>, key: string, n: number) {
  map.set(key, (map.get(key) ?? 0) + n);
}

interface HourRow {
  h: number;
  total: number;
  uniq: number;
}
interface GeoRow {
  country: string | null;
  city: string | null;
  n: number;
}
interface TechRow {
  device: string | null;
  os: string | null;
  browser: string | null;
  lang: string | null;
  n: number;
}
interface KeyCountRow {
  key: string;
  n: number;
}
interface DayRow {
  day: number;
  total: number;
  uniq: number;
}
interface TopIdRow {
  id: string;
  n: number;
}

export async function computeAnalytics(
  env: Env,
  orgId: string,
  range: AnalyticsRange,
  codeId: string | null,
  full: boolean,
): Promise<AnalyticsResponse> {
  const db = env.DB;
  const rollup = await readRollupState(db);
  const firstDay = Math.floor(range.startMs / DAY);
  const endDay = Math.floor(range.endMs / DAY);

  // Rolled-up part: scans with id <= rollup.id, one row per code and day.
  const useRolled = rollup.id > 0;
  const d = rollupFilter(orgId, firstDay, endDay, codeId);
  // Raw part: scans with id > rollup.id (not rolled up yet — normally just today).
  const rawStart = Math.max(range.startMs, rollup.ts > 0 ? rollup.ts - RAW_MARGIN_MS : range.startMs);
  const useRaw = rawStart < range.endMs;
  const f = scanFilter(orgId, { startMs: rawStart, endMs: range.endMs }, codeId);
  const rawWhere = `${f.sql} AND s.id > ?`;
  const rawParams: SqlValue[] = [...f.params, rollup.id];

  const statements: D1PreparedStatement[] = [];
  const slot = (st: D1PreparedStatement | null): number => {
    if (!st) return -1;
    statements.push(st);
    return statements.length - 1;
  };
  const mapSql = (col: 'hours' | 'geo' | 'tech') =>
    `SELECT j.key AS key, SUM(j.value) AS n FROM scan_daily d, json_each(d.${col}) j WHERE ${d.sql} GROUP BY j.key`;

  const rolledDays = slot(
    useRolled
      ? stmt(
          db,
          `SELECT d.day, SUM(d.total) AS total, SUM(d.uniq) AS uniq FROM scan_daily d WHERE ${d.sql} GROUP BY d.day`,
          ...d.params,
        )
      : null,
  );
  const rolledHours = slot(useRolled && full ? stmt(db, mapSql('hours'), ...d.params) : null);
  const rolledGeo = slot(useRolled ? stmt(db, mapSql('geo'), ...d.params) : null);
  const rolledTech = slot(useRolled ? stmt(db, mapSql('tech'), ...d.params) : null);
  const rolledTop = slot(
    useRolled && full
      ? stmt(
          db,
          `SELECT d.code_id AS id, SUM(d.total) AS n FROM scan_daily d WHERE ${d.sql}
            GROUP BY d.code_id ORDER BY n DESC, d.code_id ASC LIMIT ${TOP_MERGE_LIMIT}`,
          ...d.params,
        )
      : null,
  );
  // Raw 1) hour buckets → total, unique, series, hours, weekdays
  const rawHours = slot(
    useRaw
      ? stmt(
          db,
          `SELECT s.ts / ${HOUR} AS h, COUNT(*) AS total, COALESCE(SUM(s.is_unique), 0) AS uniq
             FROM scans s WHERE ${rawWhere} GROUP BY h`,
          ...rawParams,
        )
      : null,
  );
  // Raw 2) geography (cities only needed for full analytics)
  const rawGeo = slot(
    useRaw
      ? stmt(
          db,
          full
            ? `SELECT s.country, s.city, COUNT(*) AS n FROM scans s WHERE ${rawWhere} GROUP BY s.country, s.city`
            : `SELECT s.country, NULL AS city, COUNT(*) AS n FROM scans s WHERE ${rawWhere} GROUP BY s.country`,
          ...rawParams,
        )
      : null,
  );
  // Raw 3) technology (os/browser/lang only needed for full analytics)
  const rawTech = slot(
    useRaw
      ? stmt(
          db,
          full
            ? `SELECT s.device, s.os, s.browser, s.lang, COUNT(*) AS n FROM scans s WHERE ${rawWhere}
                GROUP BY s.device, s.os, s.browser, s.lang`
            : `SELECT s.device, NULL AS os, NULL AS browser, NULL AS lang, COUNT(*) AS n FROM scans s WHERE ${rawWhere}
                GROUP BY s.device`,
          ...rawParams,
        )
      : null,
  );
  // Raw 4) top codes
  const rawTop = slot(
    useRaw && full
      ? stmt(
          db,
          `SELECT s.code_id AS id, COUNT(*) AS n FROM scans s WHERE ${rawWhere}
            GROUP BY s.code_id ORDER BY n DESC, s.code_id ASC LIMIT ${TOP_MERGE_LIMIT}`,
          ...rawParams,
        )
      : null,
  );

  const results = await batch(db, statements);
  const rows = <T>(i: number): T[] => (i >= 0 ? ((results[i]?.results ?? []) as T[]) : []);

  // Series (zero-filled per day), hours and weekdays.
  const perDay = new Map<number, { total: number; unique: number }>();
  const hours = new Array<number>(24).fill(0);
  let total = 0;
  let unique = 0;
  const addDay = (day: number, n: number, u: number) => {
    total += n;
    unique += u;
    const slotDay = perDay.get(day) ?? { total: 0, unique: 0 };
    slotDay.total += n;
    slotDay.unique += u;
    perDay.set(day, slotDay);
  };
  for (const r of rows<DayRow>(rolledDays)) addDay(Number(r.day), Number(r.total), Number(r.uniq));
  for (const r of rows<KeyCountRow>(rolledHours)) {
    const h = Number(r.key);
    if (Number.isInteger(h) && h >= 0 && h < 24) hours[h] += Number(r.n);
  }
  for (const r of rows<HourRow>(rawHours)) {
    const hourIndex = Number(r.h);
    const n = Number(r.total);
    addDay(Math.floor(hourIndex / 24), n, Number(r.uniq));
    hours[hourIndex % 24] += n;
  }
  const weekdays = new Array<number>(7).fill(0);
  const series: SeriesPoint[] = [];
  for (let i = 0; i < range.days; i++) {
    const day = firstDay + i;
    const slotDay = perDay.get(day);
    series.push({ day: dayKey(day * DAY), total: slotDay?.total ?? 0, unique: slotDay?.unique ?? 0 });
    // 1970-01-01 (epoch day 0) was a Thursday → +4 makes 0 = Sunday.
    weekdays[(day + 4) % 7] += slotDay?.total ?? 0;
  }

  const countries = new Map<string, number>();
  const cities = new Map<string, number>();
  const addGeo = (country: string | null, city: string | null, n: number) => {
    const cc = (country || 'XX').toUpperCase();
    bump(countries, cc, n);
    if (full && city) bump(cities, `${city}, ${cc}`, n);
  };
  for (const r of rows<KeyCountRow>(rolledGeo)) {
    const [country, city] = String(r.key).split(ROLLUP_SEP);
    addGeo(country || null, city || null, Number(r.n));
  }
  for (const r of rows<GeoRow>(rawGeo)) addGeo(r.country, r.city, Number(r.n));

  const devices = new Map<string, number>();
  const os = new Map<string, number>();
  const browsers = new Map<string, number>();
  const languages = new Map<string, number>();
  const addTech = (r: Omit<TechRow, 'n'>, n: number) => {
    bump(devices, r.device || 'other', n);
    if (full) {
      bump(os, r.os || 'Other', n);
      bump(browsers, r.browser || 'Other', n);
      bump(languages, r.lang ? r.lang.toLowerCase() : 'unknown', n);
    }
  };
  for (const r of rows<KeyCountRow>(rolledTech)) {
    const [device, osName, browser, lang] = String(r.key).split(ROLLUP_SEP);
    addTech({ device: device || null, os: osName || null, browser: browser || null, lang: lang || null }, Number(r.n));
  }
  for (const r of rows<TechRow>(rawTech)) addTech(r, Number(r.n));

  // Top codes: merge both parts, then name the winners (scoped to the org; purged codes show as deleted).
  const topCounts = new Map<string, number>();
  for (const r of [...rows<TopIdRow>(rolledTop), ...rows<TopIdRow>(rawTop)]) bump(topCounts, r.id, Number(r.n));
  const top = [...topCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_CODES_LIMIT);
  const names = new Map<string, string>();
  if (top.length) {
    const named = await all<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM qr_codes WHERE org_id = ? AND id IN (${top.map(() => '?').join(',')})`,
      orgId,
      ...top.map(([id]) => id),
    );
    for (const r of named) names.set(r.id, r.name);
  }

  return {
    from: range.from,
    to: range.to,
    total,
    unique,
    series,
    countries: toCountItems(countries),
    cities: full ? toCountItems(cities) : [],
    devices: toCountItems(devices),
    os: full ? toCountItems(os) : [],
    browsers: full ? toCountItems(browsers) : [],
    languages: full ? toCountItems(languages) : [],
    hours: full ? hours : [],
    weekdays: full ? weekdays : [],
    topCodes: top.map(([id, count]) => ({ id, name: names.get(id) ?? 'Deleted code', count })),
    limited: !full,
  };
}

/** Seconds a response for a range that ended before today stays cached (per colo). */
export const ANALYTICS_CACHE_TTL_SECONDS = 600;

/** GET /api/analytics */
analyticsRoutes.get('/', requireOrg('viewer'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const q = readQuery(c, AnalyticsQuerySchema);
  const code = await assertOrgCode(c.env, org.id, q.codeId);
  const range = resolveRange(q, plan);
  const full = plan.features.analytics === 'full';
  // Past ranges no longer change (the nightly rollup only moves their scans into scan_daily — same numbers).
  const pastOnly = range.endMs <= Math.floor(Date.now() / DAY) * DAY;
  const cacheKey = pastOnly
    ? `https://cache.internal/analytics/${encodeURIComponent(org.id)}/${encodeURIComponent(code?.id ?? 'all')}/${range.from}/${range.to}/${full ? 'full' : 'basic'}`
    : null;
  if (cacheKey) {
    const hit = await cacheGetJson<AnalyticsResponse>(cacheKey);
    if (hit && Array.isArray(hit.series)) return c.json(hit);
  }
  // Every computation reads D1: bounded per workspace (RL_PUBLIC, 30 per minute and location).
  await enforceRateLimit(c, 'public', `analytics:${org.id}`);
  const body = await computeAnalytics(c.env, org.id, range, code?.id ?? null, full);
  if (cacheKey) await cachePutJson(cacheKey, body, ANALYTICS_CACHE_TTL_SECONDS);
  return c.json(body);
});

// ───────────────────────── CSV export ─────────────────────────

/** Columns: the shared ANALYTICS_CSV_COLUMNS (includes `code_slug` right after `code_name`). */
export const CSV_COLUMNS: readonly string[] = ANALYTICS_CSV_COLUMNS;

/**
 * Rows per export REQUEST (default). Serialising a row costs ~1.5–2 µs of CPU, and Workers Free allows 10 ms per
 * request, so one response carries a few thousand rows; longer exports continue with X-Next-Cursor (see the shared
 * contract). EXPORT_ROWS_PER_REQUEST raises it on Workers Paid (30 s CPU).
 */
export const DEFAULT_EXPORT_ROWS_PER_REQUEST = 2_500;
/** Upper bound for EXPORT_ROWS_PER_REQUEST. */
export const MAX_EXPORT_ROWS = 100_000;
const EXPORT_PAGE_SIZE = 1_000;

export function exportRowsPerRequest(env: Pick<Env, 'EXPORT_ROWS_PER_REQUEST'>): number {
  const n = Number(env.EXPORT_ROWS_PER_REQUEST);
  return Number.isFinite(n) && n >= 100 ? Math.min(Math.floor(n), MAX_EXPORT_ROWS) : DEFAULT_EXPORT_ROWS_PER_REQUEST;
}

interface ExportCursor {
  ts: number;
  id: number;
}

/** "<ts>:<id>" (validated by the query schema) → cursor. */
function parseExportCursor(raw: string | undefined): ExportCursor | null {
  if (!raw) return null;
  const [ts, id] = raw.split(':').map(Number);
  return Number.isSafeInteger(ts) && Number.isSafeInteger(id) ? { ts, id } : null;
}

/**
 * One CSV cell: formula-injection guard (cells starting with = + - @ tab or CR get a leading apostrophe, OWASP),
 * then RFC 4180 quoting when the cell contains a comma, quote or line break.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function csvLine(values: readonly unknown[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

interface ExportRow {
  id: number;
  ts: number;
  code_id: string;
  name: string | null;
  slug: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  lang: string | null;
  is_unique: number;
  variant: string | null;
}

function exportRowValues(r: ExportRow): unknown[] {
  // Order must match CSV_COLUMNS. The visitor hash is never exported.
  return [
    new Date(r.ts).toISOString(),
    r.code_id,
    r.name ?? '',
    r.slug ?? '',
    r.country ?? '',
    r.region ?? '',
    r.city ?? '',
    r.device ?? '',
    r.os ?? '',
    r.browser ?? '',
    r.lang ?? '',
    r.is_unique ? 1 : 0,
    r.variant ?? '',
  ];
}

/** GET /api/analytics/export.csv */
analyticsRoutes.get('/export.csv', requireOrg('viewer'), requireFeature('csvExport'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const q = readQuery(c, AnalyticsQuerySchema);
  const code = await assertOrgCode(c.env, org.id, q.codeId);
  const range = resolveRange(q, plan);
  const f = scanFilter(org.id, range, code?.id ?? null);
  const limit = exportRowsPerRequest(c.env);
  const cursor = parseExportCursor(q.cursor);

  // Keyset pagination on (ts, id) follows the (org_id, ts) / (code_id, ts) indexes: no big sort, no OFFSET.
  const db = c.env.DB;
  const orgId = org.id;
  const fetchPage = (after: ExportCursor | null, n: number) =>
    all<ExportRow>(
      db,
      `SELECT s.id, s.ts, s.code_id, q.name, q.slug, s.country, s.region, s.city, s.device, s.os, s.browser, s.lang,
              s.is_unique, s.variant
         FROM scans s LEFT JOIN qr_codes q ON q.id = s.code_id AND q.org_id = ?
        WHERE ${f.sql} ${after ? 'AND (s.ts > ? OR (s.ts = ? AND s.id > ?))' : ''}
        ORDER BY s.ts ASC, s.id ASC LIMIT ?`,
      orgId,
      ...f.params,
      ...(after ? [after.ts, after.ts, after.id] : []),
      n,
    );

  // This part's rows (+1 to know whether another part follows). Read before responding, so errors are JSON errors
  // and the X-Next-Cursor header can be sent.
  const rows: ExportRow[] = [];
  let after = cursor;
  while (rows.length <= limit) {
    const want = Math.min(EXPORT_PAGE_SIZE, limit + 1 - rows.length);
    const page = await fetchPage(after, want);
    rows.push(...page);
    if (page.length < want) break;
    const last = page[page.length - 1];
    after = { ts: last.ts, id: last.id };
  }
  const more = rows.length > limit;
  const partRows = more ? rows.slice(0, limit) : rows;
  const lastRow = partRows[partRows.length - 1];

  const encoder = new TextEncoder();
  let index = 0;
  let headerSent = cursor !== null; // continuation parts carry rows only (append them to the first part)
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!headerSent) {
        headerSent = true;
        // BOM so Excel reads UTF-8 city names correctly.
        controller.enqueue(encoder.encode(`\uFEFF${csvLine(CSV_COLUMNS)}`));
        return;
      }
      if (index >= partRows.length) {
        controller.close();
        return;
      }
      const chunk = partRows.slice(index, index + EXPORT_PAGE_SIZE);
      index += chunk.length;
      controller.enqueue(encoder.encode(chunk.map((r) => csvLine(exportRowValues(r))).join('')));
    },
  });

  const label = code ? safeFileName(code.slug || code.name, 'code') : 'all-codes';
  const filename = `scans-${label}-${range.from}-to-${range.to}.csv`;
  const headers: Record<string, string> = {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (more && lastRow) headers[ANALYTICS_EXPORT_NEXT_HEADER] = `${lastRow.ts}:${lastRow.id}`;
  return new Response(stream, { status: 200, headers });
});
