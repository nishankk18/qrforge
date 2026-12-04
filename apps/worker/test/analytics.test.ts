import { dayKey, parseDayKey, PLANS } from '@qrforge/shared';
import type { AnalyticsResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { CSV_COLUMNS, csvCell, resolveRange } from '../src/routes/analytics';
import { DAY, HOUR } from '../src/lib/time';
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

// ───────────────────────── fixtures ─────────────────────────

interface ScanSeed {
  codeId: string;
  orgId: string;
  ts: number;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  device?: string | null;
  os?: string | null;
  browser?: string | null;
  lang?: string | null;
  unique?: boolean;
  variant?: string | null;
}

async function insertScans(e: Env, scans: ScanSeed[]) {
  const stmts = scans.map((s) =>
    e.DB.prepare(
      `INSERT INTO scans (code_id, org_id, ts, country, region, city, device, os, browser, lang, visitor, is_unique, variant)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      s.codeId,
      s.orgId,
      s.ts,
      s.country === undefined ? 'PT' : s.country,
      s.region ?? null,
      s.city === undefined ? 'Lisbon' : s.city,
      s.device === undefined ? 'mobile' : s.device,
      s.os === undefined ? 'iOS' : s.os,
      s.browser === undefined ? 'Safari' : s.browser,
      s.lang === undefined ? 'pt' : s.lang,
      'v',
      s.unique === false ? 0 : 1,
      s.variant ?? null,
    ),
  );
  for (let i = 0; i < stmts.length; i += 200) await e.DB.batch(stmts.slice(i, i + 200));
}

const today = () => parseDayKey(dayKey(Date.now()));
/** Noon (UTC) of `n` days ago. */
const daysAgo = (n: number, hour = 12) => today() - n * DAY + hour * HOUR;

async function getAnalytics(cookie: string, query: Record<string, string | undefined> = {}, orgId?: string) {
  const res = await call(env, 'GET', '/api/analytics', { cookie, query, orgId });
  return res;
}

// ───────────────────────── range resolution ─────────────────────────

describe('resolveRange', () => {
  const now = Date.UTC(2026, 8, 26, 15, 30);
  const full = { features: PLANS.advanced.features, limits: PLANS.advanced.limits };
  const basic = { features: PLANS.starter.features, limits: PLANS.starter.limits };

  it('defaults to the last 30 days ending today', () => {
    expect(resolveRange({}, full, now)).toMatchObject({ from: '2026-08-28', to: '2026-09-26', days: 30 });
    expect(resolveRange({ to: '2026-09-10' }, full, now)).toMatchObject({ from: '2026-08-12', to: '2026-09-10' });
  });

  it('never goes past today and trims full ranges to 366 days', () => {
    expect(resolveRange({ from: '2026-09-20', to: '2027-01-01' }, full, now)).toMatchObject({
      from: '2026-09-20',
      to: '2026-09-26',
      days: 7,
    });
    const long = resolveRange({ from: '2020-01-01', to: '2026-09-26' }, full, now);
    expect(long.days).toBe(366);
    expect(long.to).toBe('2026-09-26');
  });

  it('clamps basic analytics to the last 30 days', () => {
    expect(resolveRange({ from: '2026-01-01', to: '2026-09-26' }, basic, now)).toMatchObject({
      from: '2026-08-28',
      to: '2026-09-26',
      days: 30,
    });
    // a range entirely before the window collapses onto its first day
    expect(resolveRange({ from: '2026-01-01', to: '2026-01-31' }, basic, now)).toMatchObject({
      from: '2026-08-28',
      to: '2026-08-28',
      days: 1,
    });
  });

  it('rejects impossible dates and reversed ranges', () => {
    expect(() => resolveRange({ from: '2026-02-31' }, full, now)).toThrow(/real date/);
    expect(() => resolveRange({ from: '2026-09-10', to: '2026-09-01' }, full, now)).toThrow(/start date/);
  });
});

// ───────────────────────── GET /api/analytics ─────────────────────────

describe('GET /api/analytics', () => {
  it('aggregates series (gap-filled), unique, geo, tech, hours, weekdays and top codes', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com'); // trial = full analytics
    const menu = await insertCode(env, { orgId, name: 'Spring menu' });
    const flyer = await insertCode(env, { orgId, name: 'Flyer' });

    const d6 = daysAgo(6, 9);
    const d3 = daysAgo(3, 18);
    const d0 = today() + 1 * HOUR; // today 01:00 UTC (never in the future during a test run after 01:00)
    const safeD0 = Math.min(d0, Date.now());
    await insertScans(env, [
      { codeId: menu.id, orgId, ts: d6, country: 'PT', city: 'Lisbon', device: 'mobile', os: 'iOS', browser: 'Safari', lang: 'pt' },
      { codeId: menu.id, orgId, ts: d6 + 1000, unique: false, country: 'PT', city: 'Porto', device: 'mobile', os: 'Android', browser: 'Chrome', lang: 'pt' },
      { codeId: menu.id, orgId, ts: d3, country: 'ES', city: 'Madrid', device: 'desktop', os: 'Windows', browser: 'Edge', lang: 'es' },
      { codeId: flyer.id, orgId, ts: d3 + 60_000, country: null, city: null, device: null, os: null, browser: null, lang: null },
      { codeId: flyer.id, orgId, ts: d3 + 120_000, unique: false, country: 'ES', city: 'Madrid', device: 'tablet', os: 'iOS', browser: 'Safari', lang: 'ES' },
      { codeId: menu.id, orgId, ts: safeD0, country: 'PT', city: 'Lisbon' },
    ]);

    const from = dayKey(today() - 6 * DAY);
    const to = dayKey(today());
    const res = await getAnalytics(cookie, { from, to });
    expect(res.status).toBe(200);
    const a = (await res.json()) as AnalyticsResponse;

    expect(a).toMatchObject({ from, to, total: 6, unique: 4, limited: false });
    expect(a.series).toHaveLength(7);
    expect(a.series.map((p) => p.day)).toEqual(
      Array.from({ length: 7 }, (_, i) => dayKey(today() - (6 - i) * DAY)),
    );
    expect(a.series.map((p) => p.total)).toEqual([2, 0, 0, 3, 0, 0, 1]);
    expect(a.series.map((p) => p.unique)).toEqual([1, 0, 0, 2, 0, 0, 1]);

    expect(a.countries).toEqual([
      { key: 'PT', count: 3 },
      { key: 'ES', count: 2 },
      { key: 'XX', count: 1 },
    ]);
    expect(a.cities).toEqual([
      { key: 'Lisbon, PT', count: 2 },
      { key: 'Madrid, ES', count: 2 },
      { key: 'Porto, PT', count: 1 },
    ]);
    expect(a.devices).toEqual([
      { key: 'mobile', count: 3 },
      { key: 'desktop', count: 1 },
      { key: 'other', count: 1 },
      { key: 'tablet', count: 1 },
    ]);
    expect(a.os).toEqual([
      { key: 'iOS', count: 3 },
      { key: 'Android', count: 1 },
      { key: 'Other', count: 1 },
      { key: 'Windows', count: 1 },
    ]);
    expect(a.browsers[0]).toEqual({ key: 'Safari', count: 3 });
    expect(a.languages).toEqual([
      { key: 'pt', count: 3 },
      { key: 'es', count: 2 },
      { key: 'unknown', count: 1 },
    ]);

    const expectedHours = new Array(24).fill(0);
    const expectedWeekdays = new Array(7).fill(0);
    for (const ts of [d6, d6 + 1000, d3, d3 + 60_000, d3 + 120_000, safeD0]) {
      expectedHours[new Date(ts).getUTCHours()]++;
      expectedWeekdays[new Date(ts).getUTCDay()]++;
    }
    expect(a.hours).toEqual(expectedHours);
    expect(a.weekdays).toEqual(expectedWeekdays);
    expect(a.topCodes).toEqual([
      { id: menu.id, name: 'Spring menu', count: 4 },
      { id: flyer.id, name: 'Flyer', count: 2 },
    ]);
  });

  it('defaults to 30 zero-filled days ending today', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    const a = (await (await getAnalytics(cookie)).json()) as AnalyticsResponse;
    expect(a.to).toBe(dayKey(Date.now()));
    expect(a.series).toHaveLength(30);
    expect(a.total).toBe(0);
    expect(a.series.every((p) => p.total === 0 && p.unique === 0)).toBe(true);
    expect(a.hours).toHaveLength(24);
    expect(a.weekdays).toHaveLength(7);
  });

  it('filters by codeId and 404s for codes of other orgs or unknown ids', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com');
    const other = await loginAs(env, 'other@example.com');
    const mine = await insertCode(env, { orgId, name: 'Mine' });
    const second = await insertCode(env, { orgId, name: 'Second' });
    const theirs = await insertCode(env, { orgId: other.orgId, name: 'Theirs' });
    await insertScans(env, [
      { codeId: mine.id, orgId, ts: daysAgo(1) },
      { codeId: mine.id, orgId, ts: daysAgo(2) },
      { codeId: second.id, orgId, ts: daysAgo(2) },
      { codeId: theirs.id, orgId: other.orgId, ts: daysAgo(1) },
    ]);

    let a = (await (await getAnalytics(cookie, { codeId: mine.id })).json()) as AnalyticsResponse;
    expect(a.total).toBe(2);
    expect(a.topCodes).toEqual([{ id: mine.id, name: 'Mine', count: 2 }]);

    const res = await getAnalytics(cookie, { codeId: theirs.id });
    expect(res.status).toBe(404);
    expect((await getAnalytics(cookie, { codeId: 'nope' })).status).toBe(404);

    // org isolation for the org-wide view
    a = (await (await getAnalytics(cookie)).json()) as AnalyticsResponse;
    expect(a.total).toBe(3);
    const b = (await (await getAnalytics(other.cookie)).json()) as AnalyticsResponse;
    expect(b.total).toBe(1);
    expect(b.topCodes).toEqual([{ id: theirs.id, name: 'Theirs', count: 1 }]);
  });

  it('X-Org-Id for an org the user is not a member of → 403', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    const other = await loginAs(env, 'other@example.com');
    expect((await getAnalytics(cookie, {}, other.orgId)).status).toBe(403);
  });

  it('viewers can read analytics; anonymous users cannot', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId, role: 'viewer' });
    expect((await getAnalytics(viewer.cookie, {}, orgId)).status).toBe(200);
    expect((await call(env, 'GET', '/api/analytics')).status).toBe(401);
  });

  it('basic analytics (Starter) is clamped to 30 days and limited to totals, countries and devices', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    const code = await insertCode(env, { orgId });
    await insertScans(env, [
      { codeId: code.id, orgId, ts: daysAgo(45) }, // outside the basic window
      { codeId: code.id, orgId, ts: daysAgo(10), country: 'FR', device: 'desktop' },
      { codeId: code.id, orgId, ts: daysAgo(1), unique: false },
    ]);
    const res = await getAnalytics(cookie, { from: dayKey(today() - 90 * DAY) });
    expect(res.status).toBe(200);
    const a = (await res.json()) as AnalyticsResponse;
    expect(a.limited).toBe(true);
    expect(a.from).toBe(dayKey(today() - 29 * DAY));
    expect(a.series).toHaveLength(30);
    expect(a).toMatchObject({ total: 2, unique: 1 });
    expect(a.countries).toEqual([
      { key: 'FR', count: 1 },
      { key: 'PT', count: 1 },
    ]);
    expect(a.devices).toEqual([
      { key: 'desktop', count: 1 },
      { key: 'mobile', count: 1 },
    ]);
    expect(a.cities).toEqual([]);
    expect(a.os).toEqual([]);
    expect(a.browsers).toEqual([]);
    expect(a.languages).toEqual([]);
    expect(a.hours).toEqual([]);
    expect(a.weekdays).toEqual([]);
    expect(a.topCodes).toEqual([]);
  });

  it('expired orgs are locked out of analytics (402 plan_expired)', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const res = await getAnalytics(cookie);
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('plan_expired');
  });

  it('full analytics accepts long ranges (trimmed to 366 days)', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'professional' });
    const code = await insertCode(env, { orgId });
    await insertScans(env, [
      { codeId: code.id, orgId, ts: daysAgo(200) },
      { codeId: code.id, orgId, ts: daysAgo(400) },
    ]);
    const a = (await (
      await getAnalytics(cookie, { from: dayKey(today() - 500 * DAY) })
    ).json()) as AnalyticsResponse;
    expect(a.series).toHaveLength(366);
    expect(a.total).toBe(1);
  });

  it('400 on malformed dates', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    for (const query of [{ from: '26-09-2026' }, { to: '2026-13-01' }, { from: '2026-09-10', to: '2026-09-01' }]) {
      const res = await getAnalytics(cookie, query);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('validation');
    }
  });
});

// ───────────────────────── CSV export ─────────────────────────

describe('csvCell', () => {
  it('quotes separators, quotes and line breaks (RFC 4180)', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(0)).toBe('0');
  });

  it('neutralises spreadsheet formulas', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+33 1 23')).toBe("'+33 1 23");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tcmd')).toBe("'\tcmd");
    expect(csvCell('=HYPERLINK("http://evil.example","x")')).toBe(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    expect(csvCell('a=b')).toBe('a=b');
  });
});

/** Minimal RFC 4180 parser for assertions. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Reads a CSV response: checks the UTF-8 BOM on the raw bytes, returns the decoded text (BOM removed). */
async function readCsv(res: Response): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  return new TextDecoder().decode(bytes);
}

describe('GET /api/analytics/export.csv', () => {
  it('402 on plans without CSV export', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    const res = await call(env, 'GET', '/api/analytics/export.csv', { cookie });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: { code: 'plan_limit', limit: 'csvExport' } });
    const expired = await loginAs(env, 'expired@example.com', { plan: 'expired' });
    const res2 = await call(env, 'GET', '/api/analytics/export.csv', { cookie: expired.cookie });
    expect(res2.status).toBe(402);
    expect(((await res2.json()) as { error: { code: string } }).error.code).toBe('plan_expired');
  });

  it('exports raw scans with escaping, formula guard, ISO timestamps and a filename', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const other = await loginAs(env, 'other@example.com', { plan: 'advanced' });
    const code = await insertCode(env, { orgId, name: 'Menu, "Spring"\nTables', slug: 'menu7Kp' });
    const theirs = await insertCode(env, { orgId: other.orgId, name: 'Theirs' });
    const t1 = daysAgo(3, 10);
    const t2 = daysAgo(1, 20);
    await insertScans(env, [
      { codeId: code.id, orgId, ts: t2, city: '=HYPERLINK("http://evil.example")', region: '+1', lang: '@x', variant: '-2', unique: false },
      { codeId: code.id, orgId, ts: t1, country: 'PT', region: 'Lisboa', city: 'Lisbon', device: 'mobile', os: 'iOS', browser: 'Safari', lang: 'pt', variant: 'default' },
      { codeId: theirs.id, orgId: other.orgId, ts: t1 },
    ]);

    const res = await call(env, 'GET', '/api/analytics/export.csv', { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    const from = dayKey(today() - 29 * DAY);
    const to = dayKey(today());
    expect(res.headers.get('Content-Disposition')).toBe(`attachment; filename="scans-all-codes-${from}-to-${to}.csv"`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const text = await readCsv(res);
    const rows = parseCsv(text);
    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(3); // header + 2 (other org excluded)
    const col = (name: string) => CSV_COLUMNS.indexOf(name);

    // oldest first
    expect(rows[1][col('timestamp')]).toBe(new Date(t1).toISOString());
    expect(rows[1][col('code_id')]).toBe(code.id);
    expect(rows[1][col('code_name')]).toBe('Menu, "Spring"\nTables');
    expect(rows[1][col('code_slug')]).toBe('menu7Kp');
    expect(rows[1][col('region')]).toBe('Lisboa');
    expect(rows[1][col('unique')]).toBe('1');
    expect(rows[1][col('variant')]).toBe('default');

    expect(rows[2][col('city')]).toBe(`'=HYPERLINK("http://evil.example")`);
    expect(rows[2][col('region')]).toBe("'+1");
    expect(rows[2][col('language')]).toBe("'@x");
    expect(rows[2][col('variant')]).toBe("'-2");
    expect(rows[2][col('unique')]).toBe('0');
    // no visitor hash ever leaves the server
    expect(text).not.toContain('visitor');
  });

  it('filters by code (404 for other orgs) and names the file after the code', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const other = await loginAs(env, 'other@example.com', { plan: 'advanced' });
    const a = await insertCode(env, { orgId, name: 'A', slug: 'AbC123x' });
    const b = await insertCode(env, { orgId, name: 'B' });
    const theirs = await insertCode(env, { orgId: other.orgId });
    await insertScans(env, [
      { codeId: a.id, orgId, ts: daysAgo(2) },
      { codeId: b.id, orgId, ts: daysAgo(2) },
    ]);
    const res = await call(env, 'GET', '/api/analytics/export.csv', { cookie, query: { codeId: a.id } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toContain('filename="scans-abc123x-');
    expect(parseCsv(await readCsv(res))).toHaveLength(2);
    expect((await call(env, 'GET', '/api/analytics/export.csv', { cookie, query: { codeId: theirs.id } })).status).toBe(
      404,
    );
  });

  it('pages through large exports in (ts, id) order without gaps or duplicates', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const code = await insertCode(env, { orgId });
    const base = daysAgo(5, 0);
    const n = 2_345;
    // Groups of 7 scans share a timestamp so page boundaries fall inside ties.
    await env.DB.prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i + 1 < ?1)
       INSERT INTO scans (code_id, org_id, ts, country, is_unique, variant)
       SELECT ?2, ?3, ?4 + (i / 7) * 1000, 'PT', 1, 'v' || i FROM seq`,
    )
      .bind(n, code.id, orgId, base)
      .run();
    const res = await call(env, 'GET', '/api/analytics/export.csv', { cookie });
    const rows = parseCsv(await readCsv(res)).slice(1);
    expect(rows).toHaveLength(n);
    const variants = rows.map((r) => r[CSV_COLUMNS.indexOf('variant')]);
    expect(new Set(variants).size).toBe(n);
    expect(variants.slice(0, 3)).toEqual(['v0', 'v1', 'v2']);
    const times = rows.map((r) => Date.parse(r[0]));
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
  });
});
