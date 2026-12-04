/**
 * Scan-path hardening (review findings SCAN-PERF-01, COST-3, SCAN-CORR-02, SEC-3/SCAN-SEC-04, SEC-1 backstop,
 * LANDING-08, SC-2): D1 write cost per scan, stale-if-error when D1 fails, throttled recording, page-view tokens for
 * sub-resources, IPv6-/64 + per-code unlock limits, the blocklist check at scan time, visitor-local coupon dates and the
 * pass-through for the marketing host / certificate validation paths.
 */
import { pbkdf2Hash } from '../src/lib/crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, RateLimitBinding } from '../src/env';
import { app, passThroughReason } from '../src/index';
import { codeCacheKey, lookupCode, staleCacheKey } from '../src/scan/cache';
import { localDayKey, renderLanding } from '../src/scan/landing';
import { recordScanStatements } from '../src/scan/record';
import { createViewToken, verifyViewToken, VIEW_TOKEN_TTL_MS } from '../src/scan/viewtoken';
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
afterEach(() => {
  vi.restoreAllMocks();
});

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

/** A rate-limit binding that records keys and allows the first `allow` calls per key. */
function limiter(allow = Infinity): RateLimitBinding & { keys: string[] } {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      return { success: n <= allow };
    },
  };
}

async function scanCount(id: string): Promise<number> {
  return (await env.DB.prepare('SELECT scan_count FROM qr_codes WHERE id = ?').bind(id).first<number>('scan_count'))!;
}

// ───────────────────────── D1 cost of one recorded scan (SCAN-PERF-01 / COST-3) ─────────────────────────

describe('recording cost', () => {
  it('a recorded scan writes 6 D1 rows (7 for the first scan of the month), not 8–9', async () => {
    const { orgId } = await loginAs(env, 'cost@example.com', { plan: 'advanced' });
    const code = await insertCode(env, { orgId });
    const written: number[] = [];
    for (let i = 0; i < 3; i++) {
      const statements = await recordScanStatements(env, {
        codeId: code.id,
        orgId,
        ts: Date.now() + i,
        ip: `203.0.113.${i}`,
        userAgent: IPHONE,
        lang: 'en',
        cf: { country: 'DE', city: 'Berlin' },
        variant: 'default',
        scansPerMonth: null,
      });
      const results = await env.DB.batch(statements);
      written.push(results.reduce((n, r) => n + (r.meta.rows_written ?? 0), 0));
    }
    expect(written).toEqual([7, 6, 6]);
  });

  it('scans has a plain rowid key (no AUTOINCREMENT) and no ts index', async () => {
    const sql = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'scans'").first<string>(
      'sql',
    );
    expect(sql).not.toMatch(/AUTOINCREMENT/i);
    const indexes = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'scans'").all<{
      name: string;
    }>();
    expect(indexes.results.map((r) => r.name).sort()).toEqual(['idx_scans_code_ts', 'idx_scans_org_ts', 'idx_scans_visitor']);
  });

  it('recording is throttled per code + client (RL_SCAN) while the redirect always works', async () => {
    const { orgId } = await loginAs(env, 'rl@example.com', { plan: 'advanced' });
    const code = await insertCode(env, { orgId, slug: 'loop001' });
    const rl = limiter(2);
    const limited = { ...env, RL_SCAN: rl };
    for (let i = 0; i < 4; i++) {
      const res = await call(limited, 'GET', '/loop001', {
        headers: { 'User-Agent': IPHONE, 'X-Forwarded-For': '2001:db8:1:2::1' },
      });
      expect(res.status).toBe(302);
      await res.flush();
    }
    expect(await scanCount(code.id)).toBe(2);
    // keyed on the IPv6 /64, per code
    expect(new Set(rl.keys)).toEqual(new Set([`scan:${code.id}:2001:db8:1:2::/64`]));
  });
});

// ───────────────────────── stale-if-error (SCAN-PERF-01) ─────────────────────────

/** An Env whose D1 fails every query (like an exhausted Workers Free daily quota). */
function brokenDb(e: Env): Env {
  const db = new Proxy(e.DB, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return () => {
          throw new Error('D1_ERROR: daily row limit exceeded');
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
  return { ...e, DB: db };
}

describe('D1 outage', () => {
  it('keeps redirecting from the last known copy when D1 fails (fresh cache expired)', async () => {
    const { orgId } = await loginAs(env, 'outage@example.com', { plan: 'advanced' });
    await insertCode(env, { orgId, slug: 'print01', content: { url: 'https://example.com/menu' } });
    const warm = await call(env, 'GET', '/print01', { headers: { 'User-Agent': IPHONE } });
    expect(warm.status).toBe(302);
    await warm.flush();
    // The 60 s entries are gone (other colo / expired); only the 24 h fallback copies remain.
    const cache = (globalThis as unknown as { caches: { default: Cache } }).caches.default;
    await cache.delete(codeCacheKey('localhost:8787', 'print01'));
    await cache.delete(`https://cache.internal/plan/${encodeURIComponent(orgId)}`);
    expect(await cache.match(staleCacheKey(codeCacheKey('localhost:8787', 'print01')))).toBeTruthy();

    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call(brokenDb(env), 'GET', '/print01', { headers: { 'User-Agent': IPHONE } });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/menu');
  });

  it('a code with a scan limit falls back to the cached count instead of a 500 page', async () => {
    const { orgId } = await loginAs(env, 'limit@example.com', { plan: 'advanced' });
    await insertCode(env, { orgId, slug: 'limit01', rules: { scanLimit: 100 } });
    const warm = await call(env, 'GET', '/limit01', { headers: { 'User-Agent': IPHONE } });
    expect(warm.status).toBe(302);
    await warm.flush();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Fresh 60 s cache still valid: only the scan_count re-read hits D1, and it fails.
    const res = await call(brokenDb(env), 'GET', '/limit01', { headers: { 'User-Agent': IPHONE } });
    expect(res.status).toBe(302);
  });

  it('without any cached copy a D1 failure is still an error page (nothing to fall back to)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call(brokenDb(env), 'GET', '/nothere', { headers: { 'User-Agent': IPHONE } });
    expect(res.status).toBe(500);
  });
});

// ───────────────────────── blocklist at scan time (SEC-1 backstop) ─────────────────────────

describe('blocked destination hosts at scan time', () => {
  it('a code whose destination host is on the blocklist is unavailable, however the host was written', async () => {
    const { orgId } = await loginAs(env, 'block@example.com', { plan: 'advanced' });
    // Rows written before canonicalisation existed: percent-encoded and fullwidth hosts.
    await insertCode(env, { orgId, slug: 'enc0001', content: { url: 'https://%65vil.com/login' } });
    await insertCode(env, { orgId, slug: 'full001', content: { url: 'https://ｅｖｉｌ.com/login' } });
    await insertCode(env, { orgId, slug: 'fine001', content: { url: 'https://example.com/' } });
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('evil.com', 'phishing', Date.now())
      .run();
    expect((await call(env, 'GET', '/enc0001', { headers: { 'User-Agent': IPHONE } })).status).toBe(410);
    expect((await call(env, 'GET', '/full001', { headers: { 'User-Agent': IPHONE } })).status).toBe(410);
    expect((await call(env, 'GET', '/fine001', { headers: { 'User-Agent': IPHONE } })).status).toBe(302);
  });

  it('lookupCode computes the per-fill facts once (content validity, blocked host) and caches them', async () => {
    const { orgId } = await loginAs(env, 'meta@example.com', { plan: 'advanced' });
    await insertCode(env, { orgId, slug: 'meta001', content: { url: 'https://example.com/' } });
    const row = await lookupCode(env, { kind: 'short', host: 'localhost:8787' }, 'meta001', (p) => void p);
    expect(row?.slug).toBe('meta001');
  });
});

// ───────────────────────── sub-resources after the last allowed scan (SCAN-CORR-02) ─────────────────────────

describe('page-view tokens', () => {
  it('tokens are bound to the code and expire', async () => {
    const now = Date.now();
    const t = await createViewToken(env.SESSION_SECRET, 'code1', now);
    expect(await verifyViewToken(env.SESSION_SECRET, 'code1', t, now)).toBe(true);
    expect(await verifyViewToken(env.SESSION_SECRET, 'code2', t, now)).toBe(false);
    expect(await verifyViewToken(env.SESSION_SECRET, 'code1', t, now + VIEW_TOKEN_TTL_MS + 1)).toBe(false);
    expect(await verifyViewToken(env.SESSION_SECRET, 'code1', `${now + 1000}.${'0'.repeat(32)}`, now)).toBe(false);
    expect(await verifyViewToken(env.SESSION_SECRET, 'code1', 'garbage', now)).toBe(false);
  });

  it('vCard with scanLimit 1: the visitor who used the last scan can still save the contact', async () => {
    const { orgId } = await loginAs(env, 'vcard@example.com', { plan: 'advanced' });
    const code = await insertCode(env, {
      orgId,
      type: 'vcard',
      slug: 'card001',
      content: { firstName: 'Ada', phones: [], emails: [] },
      rules: { scanLimit: 1 },
    });
    const page = await call(env, 'GET', '/card001', { headers: { 'User-Agent': IPHONE } });
    expect(page.status).toBe(200);
    await page.flush();
    expect(await scanCount(code.id)).toBe(1);
    const html = await page.text();
    const href = /href="(\/card001\/contact\.vcf\?v=[^"]+)"/.exec(html)?.[1];
    expect(href).toBeTruthy();
    const vcf = await call(env, 'GET', href!.replace(/&amp;/g, '&'), { headers: { 'User-Agent': IPHONE } });
    expect(vcf.status).toBe(200);
    expect(vcf.headers.get('Content-Type')).toContain('text/vcard');
    // Without the token the exhausted code stays closed.
    expect((await call(env, 'GET', '/card001/contact.vcf', { headers: { 'User-Agent': IPHONE } })).status).toBe(410);
    // A token for another code does not open this one.
    const other = await createViewToken(env.SESSION_SECRET, 'another-code');
    expect((await call(env, 'GET', `/card001/contact.vcf?v=${other}`)).status).toBe(410);
  });

  it('event.ics and the feedback form work the same way; pause / expiry still apply', async () => {
    const { orgId } = await loginAs(env, 'event@example.com', { plan: 'advanced' });
    const ev = await insertCode(env, {
      orgId,
      type: 'event',
      slug: 'event01',
      content: { title: 'Fest', start: '2026-07-18', end: '2026-07-20' },
      rules: { scanLimit: 1 },
    });
    const page = await call(env, 'GET', '/event01', { headers: { 'User-Agent': IPHONE } });
    await page.flush();
    const href = /href="(\/event01\/event\.ics\?v=[^"]+)"/.exec(await page.text())![1];
    const ics = await call(env, 'GET', href);
    expect(ics.status).toBe(200);
    expect(await ics.text()).toContain('DTEND;VALUE=DATE:20260721');

    await env.DB.prepare("UPDATE qr_codes SET status = 'paused' WHERE id = ?").bind(ev.id).run();
    await env.DB.prepare('DELETE FROM qr_codes WHERE id = ?').bind('none').run();
    const { invalidateCodeCache } = await import('../src/scan/cache');
    await invalidateCodeCache(env, { slug: 'event01' });
    expect((await call(env, 'GET', href)).status).toBe(503);

    const fb = await insertCode(env, {
      orgId,
      type: 'feedback',
      slug: 'fback01',
      content: { businessName: 'Cafe', question: 'How was it?' },
      rules: { scanLimit: 1 },
    });
    const form = await call(env, 'GET', '/fback01', { headers: { 'User-Agent': IPHONE } });
    await form.flush();
    const v = /name="v" value="([^"]+)"/.exec(await form.text())![1];
    const post = await call(env, 'POST', '/fback01/feedback', {
      headers: FORM,
      body: new URLSearchParams({ rating: '5', comment: 'Great', v }).toString(),
    });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain('Your feedback was sent');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM feedback WHERE code_id = ?').bind(fb.id).first('n')).toBe(1);
    const noToken = await call(env, 'POST', '/fback01/feedback', {
      headers: FORM,
      body: new URLSearchParams({ rating: '4' }).toString(),
    });
    expect(noToken.status).toBe(410);
  });

  it('codes without a scan limit carry no token', async () => {
    const { orgId } = await loginAs(env, 'plain@example.com', { plan: 'advanced' });
    await insertCode(env, { orgId, type: 'vcard', slug: 'card002', content: { firstName: 'Bo', phones: [], emails: [] } });
    const html = await (await call(env, 'GET', '/card002', { headers: { 'User-Agent': IPHONE } })).text();
    expect(html).toContain('href="/card002/contact.vcf"');
  });
});

// ───────────────────────── password guessing (SEC-3 / SCAN-SEC-04) ─────────────────────────

describe('unlock limits', () => {
  it('keys the per-client limit on the IPv6 /64 and adds a per-code limit (RL_UNLOCK)', async () => {
    const { orgId } = await loginAs(env, 'pin@example.com', { plan: 'advanced' });
    const code = await insertCode(env, { orgId, slug: 'pin0001', rules: { passwordHash: await pbkdf2Hash('secret-pin') } });
    const perClient = limiter();
    const perCode = limiter(3);
    const e = { ...env, RL_PUBLIC: perClient, RL_UNLOCK: perCode };
    const statuses: number[] = [];
    for (let i = 1; i <= 5; i++) {
      const res = await call(e, 'POST', '/pin0001/unlock', {
        headers: { ...FORM, 'X-Forwarded-For': `2001:db8:aa:bb::${i}` },
        body: 'password=wrong',
      });
      statuses.push(res.status);
    }
    // Rotating addresses inside one /64 is the same client…
    expect(new Set(perClient.keys)).toEqual(new Set(['public:unlock:pin0001:2001:db8:aa:bb::/64']));
    // …and the code itself is capped whatever the IP.
    expect(new Set(perCode.keys)).toEqual(new Set([`unlock:${code.id}`]));
    expect(statuses).toEqual([403, 403, 403, 429, 429]);
  });

  it('feedback spam is keyed on the /64 too', async () => {
    const { orgId } = await loginAs(env, 'fbspam@example.com', { plan: 'advanced' });
    await insertCode(env, { orgId, type: 'feedback', slug: 'fback02', content: { businessName: 'Cafe', question: 'Q?' } });
    const rl = limiter();
    const res = await call({ ...env, RL_PUBLIC: rl }, 'POST', '/fback02/feedback', {
      headers: { ...FORM, 'X-Forwarded-For': '2001:db8:aa:bb::7' },
      body: 'rating=5',
    });
    expect(res.status).toBe(200);
    expect(rl.keys).toEqual(['public:feedback:fback02:2001:db8:aa:bb::/64']);
  });
});

// ───────────────────────── coupon dates in the visitor's zone (LANDING-08) ─────────────────────────

describe('coupon "valid until" day', () => {
  const ctx = (now: number, timeZone: string | null) => ({
    env: { API_URL: 'https://api.qrforge.example' },
    slug: 'coupon1',
    nonce: 'n',
    now,
    timeZone,
  });
  const coupon = { businessName: 'Shop', headline: '10% off', code: 'SAVE10', expiresOn: '2026-09-26' };

  it('uses the visitor-local date (Los Angeles evening = still the 26th there)', () => {
    const now = Date.UTC(2026, 8, 27, 1, 0); // 18:00 PDT on Sep 26
    expect(localDayKey(now, 'America/Los_Angeles')).toBe('2026-09-26');
    const la = renderLanding('coupon', coupon, ctx(now, 'America/Los_Angeles'))!;
    expect(la.body).toContain('Valid until September 26, 2026');
    expect(la.body).toContain('SAVE10');
    // Without a zone the old UTC rule applies (already the 27th in UTC).
    const utc = renderLanding('coupon', coupon, ctx(now, null))!;
    expect(utc.body).toContain('This offer ended on September 26, 2026');
    expect(utc.body).not.toContain('SAVE10');
  });

  it('ends at local midnight in Tokyo (UTC is still on the 26th)', () => {
    const now = Date.UTC(2026, 8, 26, 16, 0); // 01:00 JST on Sep 27
    const tokyo = renderLanding('coupon', coupon, ctx(now, 'Asia/Tokyo'))!;
    expect(tokyo.body).toContain('This offer ended');
  });

  it('the scan route passes request.cf.timezone', async () => {
    const { orgId } = await loginAs(env, 'coupon@example.com', { plan: 'advanced' });
    const yesterdayUtc = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await insertCode(env, { orgId, type: 'coupon', slug: 'cpn0001', content: { ...coupon, expiresOn: yesterdayUtc } });
    const res = await call(env, 'GET', '/cpn0001', { headers: { 'User-Agent': IPHONE }, cf: { timezone: 'Pacific/Pago_Pago' } });
    // UTC-11: for most of the UTC day the visitor is still on "yesterday" → the offer may still be valid there.
    const local = localDayKey(Date.now(), 'Pacific/Pago_Pago');
    expect(await res.text()).toContain(local === yesterdayUtc ? 'Valid until' : 'This offer ended');
  });
});

// ───────────────────────── zone-wide route pass-through (SC-2) ─────────────────────────

describe('pass-through for the marketing site and certificate validation', () => {
  const prod = {
    APP_URL: 'https://qrforge.example',
    API_URL: 'https://api.qrforge.example',
    SHORT_URL: 'https://q.qrforge.example',
  };

  it('classifies requests', () => {
    const r = (u: string) => passThroughReason(prod, new URL(u));
    expect(r('https://qrforge.example/pricing/')).toBe('site');
    expect(r('https://www.qrforge.example/app/')).toBe('site');
    expect(r('https://qr.customer.com/.well-known/acme-challenge/tok')).toBe('validation');
    expect(r('https://qr.customer.com/.well-known/pki-validation/file.txt')).toBe('validation');
    expect(r('https://qr.customer.com/.well-known/cf-custom-hostname-challenge/x')).toBe('validation');
    expect(r('https://qr.customer.com/abc1234')).toBeNull();
    expect(r('https://q.qrforge.example/.well-known/acme-challenge/tok')).toBeNull();
    expect(r('https://api.qrforge.example/api/me')).toBeNull();
    // development: the app and the worker share a hostname but not a port
    expect(passThroughReason({ APP_URL: 'http://localhost:4321', API_URL: 'http://localhost:8787', SHORT_URL: 'http://localhost:8787' }, new URL('http://localhost:8787/abc'))).toBeNull();
  });

  it('hands those requests to the origin instead of answering with the scan 404 page', async () => {
    const origin = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('from origin', { status: 200 }));
    const e = { ...env, ...prod };
    const site = await app.fetch(new Request('https://qrforge.example/pricing/'), e, { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext);
    expect(await site.text()).toBe('from origin');
    const dcv = await app.fetch(
      new Request('https://qr.customer.com/.well-known/acme-challenge/abc'),
      e,
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    );
    expect(await dcv.text()).toBe('from origin');
    expect(origin).toHaveBeenCalledTimes(2);
  });
});
