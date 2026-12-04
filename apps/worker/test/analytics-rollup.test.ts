/**
 * Analytics read cost (review findings COST-1, COST-2, COST-9, COST-11): daily rollups give the same numbers as raw
 * scans, per-code queries use the code index, past ranges are cached, the CSV export is paged across requests and
 * the usage counters use a covering index.
 */
import { dayKey, parseDayKey } from '@qrforge/shared';
import type { AnalyticsResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env, RateLimitBinding } from '../src/env';
import { runCron } from '../src/cron';
import { getUsage } from '../src/lib/context';
import { purgeOldRollups, readRollupState, rollupScans, ROLLUP_SLICE } from '../src/lib/rollup';
import { DAY, HOUR } from '../src/lib/time';
import { scanFilter } from '../src/routes/analytics';
import { call, createTestEnv, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
});

const today = () => parseDayKey(dayKey(Date.now()));
const daysAgo = (n: number, hour = 12) => today() - n * DAY + hour * HOUR;

const COUNTRIES = ['PT', 'DE', null, 'US'];
const CITIES = ['Lisbon', 'Berlin', null, 'Austin'];
const DEVICES = ['mobile', 'desktop', 'tablet', null];
const OSES = ['iOS', 'Android', 'Windows', null];
const BROWSERS = ['Safari', 'Chrome', null, 'Firefox'];
const LANGS = ['pt', 'de', 'en', null];

interface Row {
  codeId: string;
  k: number;
  ts: number;
}

/** `n` scans for `codeId` spread over the last `days` days (and today), deterministic variety. */
function rows(codeId: string, n: number, days: number, offset = 0): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < n; i++) {
    const k = i + offset;
    const day = k % (days + 1); // 0 = today
    const ts = day === 0 ? Math.max(today(), Date.now() - (k % 3) * 60_000) : daysAgo(day, k % 24);
    out.push({ codeId, k, ts });
  }
  return out;
}

/** Inserts scans in time order, like real traffic (scan ids grow with time). */
async function insertRows(e: Env, orgId: string, list: Row[]) {
  const stmts: D1PreparedStatement[] = [];
  for (const { codeId, k, ts } of [...list].sort((a, b) => a.ts - b.ts)) {
    stmts.push(
      e.DB.prepare(
        `INSERT INTO scans (code_id, org_id, ts, country, city, device, os, browser, lang, visitor, is_unique, variant)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'default')`,
      ).bind(
        codeId,
        orgId,
        ts,
        COUNTRIES[k % 4],
        CITIES[(k + 1) % 4],
        DEVICES[k % 4],
        OSES[(k + 2) % 4],
        BROWSERS[(k + 3) % 4],
        LANGS[k % 4],
        `v${k % 7}`,
        k % 3 === 0 ? 0 : 1,
      ),
    );
  }
  for (let i = 0; i < stmts.length; i += 100) await e.DB.batch(stmts.slice(i, i + 100));
}

async function seed(e: Env, orgId: string, codeId: string, n: number, days: number, offset = 0) {
  await insertRows(e, orgId, rows(codeId, n, days, offset));
}

async function analytics(cookie: string, query: Record<string, string> = {}, e: Env = env) {
  const res = await call(e, 'GET', '/api/analytics', { cookie, query });
  expect(res.status).toBe(200);
  return (await res.json()) as AnalyticsResponse;
}

describe('daily rollups (COST-1)', () => {
  it('org-wide and per-code analytics are identical before and after the nightly rollup', async () => {
    const { cookie, orgId } = await loginAs(env, 'rollup@example.com', { plan: 'professional' });
    const a = await insertCode(env, { orgId, name: 'A' });
    const b = await insertCode(env, { orgId, name: 'B' });
    await insertRows(env, orgId, [...rows(a.id, 240, 20), ...rows(b.id, 90, 40, 5)]);

    const before = await analytics(cookie, { from: dayKey(daysAgo(60)) });
    const beforeCode = await analytics(cookie, { codeId: a.id });
    expect(before.total).toBe(330);

    const r = await rollupScans(env, Date.now());
    expect(r.scans).toBeGreaterThan(200);
    const state = await readRollupState(env.DB);
    expect(state.id).toBeGreaterThan(0);
    // today's scans are not rolled up
    const rolled = await env.DB.prepare('SELECT COALESCE(SUM(total), 0) AS n FROM scan_daily').first<number>('n');
    const todayRaw = await env.DB.prepare('SELECT COUNT(*) AS n FROM scans WHERE ts >= ?').bind(today()).first<number>('n');
    expect(rolled! + todayRaw!).toBe(330);

    expect(await analytics(cookie, { from: dayKey(daysAgo(60)) })).toEqual(before);
    expect(await analytics(cookie, { codeId: a.id })).toEqual(beforeCode);
  });

  it('merges a scan written just after midnight for the previous day (id/ts inversion), via the cron', async () => {
    const { cookie, orgId } = await loginAs(env, 'merge@example.com', { plan: 'professional' });
    const a = await insertCode(env, { orgId });
    const past = rows(a.id, 30, 3).filter((r) => r.ts < today());
    await insertRows(env, orgId, past);
    await insertRows(env, orgId, [{ codeId: a.id, k: 1, ts: today() + 1_000 }]);
    const first = await runCron(env, Date.now());
    expect(first.errors).toEqual([]);
    expect(first.scansRolledUp).toBe(past.length);
    // Recorded after today's first scan, but timestamped 23:59:59 yesterday: not rolled up yet, still counted raw.
    await insertRows(env, orgId, [{ codeId: a.id, k: 2, ts: today() - 1_000 }]);
    const before = await analytics(cookie, { from: dayKey(daysAgo(5)) });
    expect(before.total).toBe(past.length + 2);
    // Next day's run rolls it into yesterday's existing row (merged, not duplicated).
    const next = await rollupScans(env, Date.now() + DAY);
    expect(next.scans).toBe(2);
    expect(await analytics(cookie, { from: dayKey(daysAgo(5)) })).toEqual(before);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM scan_daily').first<number>('n');
    const days = await env.DB.prepare('SELECT COUNT(DISTINCT day) AS n FROM scan_daily').first<number>('n');
    expect(count).toBe(days);
    const yesterday = await env.DB.prepare('SELECT total, hours FROM scan_daily WHERE day = ?')
      .bind(Math.floor(daysAgo(1) / DAY))
      .first<{ total: number; hours: string }>();
    expect(JSON.parse(yesterday!.hours)['23']).toBeGreaterThanOrEqual(1);
  });

  it('basic analytics (Starter) keeps its limited shape with rollups', async () => {
    const { cookie, orgId } = await loginAs(env, 'basic@example.com', { plan: 'starter' });
    const a = await insertCode(env, { orgId });
    await seed(env, orgId, a.id, 50, 10);
    const before = await analytics(cookie);
    await rollupScans(env, Date.now());
    const after = await analytics(cookie);
    expect(after).toEqual(before);
    expect(after.limited).toBe(true);
    expect(after.cities).toEqual([]);
    expect(after.countries.length).toBeGreaterThan(0);
  });

  it('a 12-month view reads rollup rows, not every scan', async () => {
    const { orgId } = await loginAs(env, 'reads@example.com', { plan: 'professional' });
    const a = await insertCode(env, { orgId });
    await seed(env, orgId, a.id, 600, 30);
    await rollupScans(env, Date.now());
    const res = await env.DB.prepare(
      `SELECT d.day, SUM(d.total) FROM scan_daily d WHERE d.org_id = ? AND d.day >= ? AND d.day < ? GROUP BY d.day`,
    )
      .bind(orgId, Math.floor(daysAgo(365) / DAY), Math.floor(today() / DAY) + 1)
      .all();
    // ~2 rows read per (code, day) instead of ~8 per scan
    expect(res.meta.rows_read).toBeLessThan(100);
  });

  it('old rollup rows are purged with the scan retention', async () => {
    const { orgId } = await loginAs(env, 'purge@example.com', { plan: 'professional' });
    const a = await insertCode(env, { orgId });
    await env.DB.prepare(
      `INSERT INTO scan_daily (code_id, org_id, day, total, uniq) VALUES (?1, ?2, 100, 1, 1), (?1, ?2, 200, 1, 1), (?1, ?2, 30000, 1, 1)`,
    )
      .bind(a.id, orgId)
      .run();
    expect(await purgeOldRollups(env.DB, 250)).toBe(2);
    expect(await env.DB.prepare('SELECT day FROM scan_daily').all()).toMatchObject({ results: [{ day: 30000 }] });
    expect(ROLLUP_SLICE).toBeGreaterThan(1000);
  });
});

describe('per-code queries use the code index (COST-2)', () => {
  it('EXPLAIN: idx_scans_code_ts for per-code analytics / export, idx_scans_org_ts org-wide', async () => {
    const plan = async (codeId: string | null) => {
      const f = scanFilter('org1', { startMs: 0, endMs: 1 }, codeId);
      const rows = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM scans s WHERE ${f.sql}`)
        .bind(...f.params)
        .all<{ detail: string }>();
      return rows.results.map((r) => r.detail).join(' | ');
    };
    expect(await plan('code1')).toContain('idx_scans_code_ts');
    expect(await plan(null)).toContain('idx_scans_org_ts');
  });
});

describe('caching and limits (COST-1)', () => {
  it('ranges that ended before today are cached; misses are rate-limited per workspace', async () => {
    const { cookie, orgId } = await loginAs(env, 'cache@example.com', { plan: 'professional' });
    const a = await insertCode(env, { orgId });
    await seed(env, orgId, a.id, 20, 5);
    const past = { from: dayKey(daysAgo(10)), to: dayKey(daysAgo(1)) };
    const first = await analytics(cookie, past);
    // New data for that range does not show until the cache entry expires (10 min) …
    await seed(env, orgId, a.id, 5, 5, 1);
    expect(await analytics(cookie, past)).toEqual(first);

    let calls = 0;
    const deny: RateLimitBinding = {
      async limit() {
        calls++;
        return { success: false };
      },
    };
    const limited = { ...env, RL_PUBLIC: deny };
    // … a cached range is served even when the limiter says no; a fresh computation is refused.
    expect((await call(limited, 'GET', '/api/analytics', { cookie, query: past })).status).toBe(200);
    expect(calls).toBe(0);
    const miss = await call(limited, 'GET', '/api/analytics', { cookie, query: { from: dayKey(daysAgo(3)) } });
    expect(miss.status).toBe(429);
  });
});

describe('CSV export in parts (COST-9)', () => {
  it('returns EXPORT_ROWS_PER_REQUEST rows per part with X-Next-Cursor; parts concatenate to the full export', async () => {
    const { cookie, orgId } = await loginAs(env, 'csv@example.com', { plan: 'advanced' });
    const a = await insertCode(env, { orgId });
    await env.DB.prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i + 1 < 250)
       INSERT INTO scans (code_id, org_id, ts, country, is_unique, variant)
       SELECT ?1, ?2, ?3 + (i / 3) * 1000, 'PT', 1, 'v' || i FROM seq`,
    )
      .bind(a.id, orgId, daysAgo(2))
      .run();
    const e = { ...env, EXPORT_ROWS_PER_REQUEST: '100' };
    const parts: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 5; i++) {
      const res = await call(e, 'GET', '/api/analytics/export.csv', {
        cookie,
        query: cursor ? { cursor } : {},
      });
      expect(res.status).toBe(200);
      parts.push(await res.text());
      cursor = res.headers.get('X-Next-Cursor');
      if (!cursor) break;
    }
    expect(parts).toHaveLength(3);
    // first part: BOM + header; continuation parts: rows only
    expect(parts[0].startsWith('timestamp,')).toBe(true); // (Response.text() drops the BOM)
    expect(parts[1].startsWith('20')).toBe(true);
    const lines = parts.join('').split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(251);
    const variants = lines.slice(1).map((l) => l.split(',').at(-1));
    expect(new Set(variants).size).toBe(250);
    // the cursor must be well-formed
    expect((await call(e, 'GET', '/api/analytics/export.csv', { cookie, query: { cursor: 'x' } })).status).toBe(400);
  });
});

describe('usage counters (COST-11)', () => {
  it('count live codes per mode through the covering index', async () => {
    const { orgId } = await loginAs(env, 'usage@example.com', { plan: 'professional' });
    for (let i = 0; i < 5; i++) await insertCode(env, { orgId });
    for (let i = 0; i < 3; i++) await insertCode(env, { orgId, mode: 'static', type: 'text', content: { text: 'x' } });
    await insertCode(env, { orgId, deletedAt: Date.now() });
    const usage = await getUsage(env.DB, orgId);
    expect(usage).toMatchObject({ dynamicCodes: 5, staticCodes: 3 });
    const plan = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM qr_codes WHERE org_id = ? AND deleted_at IS NULL AND mode = 'dynamic'`,
    )
      .bind(orgId)
      .all<{ detail: string }>();
    expect(plan.results.map((r) => r.detail).join(' ')).toContain('COVERING INDEX idx_codes_org_mode');
  });
});
