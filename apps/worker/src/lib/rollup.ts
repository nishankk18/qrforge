/**
 * Daily analytics rollups (migration 0003 `scan_daily`).
 *
 * Why: D1 bills rows read, and the dashboard's GROUP BYs over raw scans read ~8 rows per scan in the range, so one
 * 12-month view of a busy workspace could use the whole account's daily read quota (and on Workers Free every query
 * then fails until 00:00 UTC — redirects included). The cron now aggregates finished days ONCE into one row per code
 * and day; the dashboard reads those rows for the past and raw scans only for what is not rolled up yet (today).
 *
 * Bookkeeping (cron_state 'scan_rollup' = {"id": B, "ts": T}): every scan with `id <= B` is in scan_daily, every scan
 * with `id > B` is not. Scan ids grow with time (plain rowid, migration 0003), so B only moves forward; T is the
 * timestamp of the first scan that is not rolled up (queries use it as a lower bound for the raw part).
 *
 * Each rollup statement handles an id slice and MERGES into existing rows (JSON maps are summed key by key), so a
 * (code, day) split across two runs — a capped backlog, or a scan written a moment after midnight — stays exact.
 */
import type { Env } from '../env';
import { batch, changes, first, run, stmt } from './db';
import { DAY, HOUR } from './time';

export const ROLLUP_STATE_KEY = 'scan_rollup';
/** Scans aggregated per statement (bounded D1 work per cron run; the rest waits for the next run). */
export const ROLLUP_SLICE = 50_000;
/** Statements per cron run. */
export const ROLLUP_MAX_SLICES = 4;
/** Key separator inside the geo / tech JSON maps (ASCII unit separator: never part of a city or browser name). */
export const ROLLUP_SEP = '\u001f';
/** Raw scans are read from `state.ts - RAW_MARGIN_MS` on (covers a few ms of id/ts inversion around the boundary). */
export const RAW_MARGIN_MS = HOUR;

export interface RollupState {
  /** Last rolled-up scan id (0 = nothing rolled up yet). */
  id: number;
  /** ts of the first scan that is not rolled up (0 = unknown / nothing rolled up). */
  ts: number;
}

export async function readRollupState(db: D1Database): Promise<RollupState> {
  const row = await first<{ value: string | null }>(db, 'SELECT value FROM cron_state WHERE key = ?', ROLLUP_STATE_KEY);
  try {
    const v = JSON.parse(row?.value ?? '{}') as Partial<RollupState>;
    return { id: Number(v.id) || 0, ts: Number(v.ts) || 0 };
  } catch {
    return { id: 0, ts: 0 };
  }
}

/** JSON map merge for the upsert: {"a":1,"b":2} + {"a":3} → {"a":4,"b":2}. */
const mergeMap = (col: string) =>
  `(SELECT json_group_object(key, n) FROM (SELECT key, SUM(value) AS n FROM (
      SELECT key, value FROM json_each(scan_daily.${col}) UNION ALL SELECT key, value FROM json_each(excluded.${col})
    ) GROUP BY key))`;

/** Aggregates scans with `id > ?1 AND id <= ?2` into scan_daily (one row per code and UTC day). */
const ROLLUP_SQL = `
WITH s AS MATERIALIZED (
  SELECT code_id, org_id, ts / ${DAY} AS day, (ts / ${HOUR}) % 24 AS hr,
         COALESCE(country, '') AS country, COALESCE(city, '') AS city,
         COALESCE(device, '') AS device, COALESCE(os, '') AS os, COALESCE(browser, '') AS browser,
         COALESCE(lang, '') AS lang, is_unique
    FROM scans WHERE id > ?1 AND id <= ?2
),
tot AS (SELECT code_id, day, MIN(org_id) AS org_id, COUNT(*) AS total, SUM(is_unique) AS uniq FROM s GROUP BY code_id, day),
hrs AS (SELECT code_id, day, json_group_object(hr, n) AS j
          FROM (SELECT code_id, day, hr, COUNT(*) AS n FROM s GROUP BY code_id, day, hr) GROUP BY code_id, day),
geo AS (SELECT code_id, day, json_group_object(country || char(31) || city, n) AS j
          FROM (SELECT code_id, day, country, city, COUNT(*) AS n FROM s GROUP BY code_id, day, country, city)
         GROUP BY code_id, day),
tech AS (SELECT code_id, day, json_group_object(device || char(31) || os || char(31) || browser || char(31) || lang, n) AS j
           FROM (SELECT code_id, day, device, os, browser, lang, COUNT(*) AS n FROM s
                  GROUP BY code_id, day, device, os, browser, lang)
          GROUP BY code_id, day)
INSERT INTO scan_daily (code_id, org_id, day, total, uniq, hours, geo, tech)
SELECT tot.code_id, tot.org_id, tot.day, tot.total, tot.uniq, hrs.j, geo.j, tech.j
  FROM tot
  JOIN hrs ON hrs.code_id = tot.code_id AND hrs.day = tot.day
  JOIN geo ON geo.code_id = tot.code_id AND geo.day = tot.day
  JOIN tech ON tech.code_id = tot.code_id AND tech.day = tot.day
 WHERE true
ON CONFLICT (code_id, day) DO UPDATE SET
  total = scan_daily.total + excluded.total,
  uniq = scan_daily.uniq + excluded.uniq,
  hours = ${mergeMap('hours')},
  geo = ${mergeMap('geo')},
  tech = ${mergeMap('tech')}`;

const SAVE_STATE_SQL = `INSERT INTO cron_state (key, value, updated_at) VALUES (?1, ?2, ?3)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

/**
 * Rolls up every finished UTC day (scans before the start of `now`'s day) that is not rolled up yet, at most
 * ROLLUP_MAX_SLICES × ROLLUP_SLICE scans per run. Each slice and the new state are written in one D1 batch (atomic).
 */
export async function rollupScans(
  env: Pick<Env, 'DB'>,
  now: number,
): Promise<{ scans: number; slices: number; state: RollupState }> {
  const db = env.DB;
  const todayStart = Math.floor(now / DAY) * DAY;
  let state = await readRollupState(db);
  // First scan of today (or later) after the watermark: everything before it belongs to finished days.
  // Reads the not-yet-rolled rows once, in rowid order, and stops at the first match.
  const firstOpen = await first<{ id: number; ts: number }>(
    db,
    'SELECT id, ts FROM scans WHERE id > ?1 AND ts >= ?2 ORDER BY id LIMIT 1',
    state.id,
    todayStart,
  );
  const maxRow = firstOpen ? null : await first<{ id: number | null }>(db, 'SELECT MAX(id) AS id FROM scans');
  const end = firstOpen ? firstOpen.id - 1 : (maxRow?.id ?? state.id);

  let scans = 0;
  let slices = 0;
  while (state.id < end && slices < ROLLUP_MAX_SLICES) {
    const to = Math.min(end, state.id + ROLLUP_SLICE);
    // ts of the first row after this slice = lower bound for the raw part of analytics queries.
    const next = await first<{ ts: number }>(db, 'SELECT ts FROM scans WHERE id > ? ORDER BY id LIMIT 1', to);
    const nextState: RollupState = { id: to, ts: next?.ts ?? todayStart };
    await batch(db, [
      stmt(db, ROLLUP_SQL, state.id, to),
      stmt(db, SAVE_STATE_SQL, ROLLUP_STATE_KEY, JSON.stringify(nextState), now),
    ]);
    scans += to - state.id;
    state = nextState;
    slices++;
  }
  if (slices === 0 && !firstOpen && end <= state.id && state.ts < todayStart) {
    // Nothing new at all: everything before today is covered (keeps the raw lower bound tight).
    const nextState = { id: state.id, ts: todayStart };
    await run(db, SAVE_STATE_SQL, ROLLUP_STATE_KEY, JSON.stringify(nextState), now);
    state = nextState;
  }
  return { scans, slices, state };
}

/**
 * Deletes rollup rows of days before `cutoffDay` (epoch day), oldest rows first (rowid order follows the day order:
 * rows are appended day after day). At most `maxStatements × chunk` rows per call.
 */
export async function purgeOldRollups(
  db: D1Database,
  cutoffDay: number,
  chunk = 5_000,
  maxStatements = 4,
): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < maxStatements; i++) {
    const res = await run(
      db,
      'DELETE FROM scan_daily WHERE id IN (SELECT id FROM scan_daily ORDER BY id LIMIT ?2) AND day < ?1',
      cutoffDay,
      chunk,
    );
    const n = changes(res);
    deleted += n;
    if (n < chunk) break;
  }
  return deleted;
}
