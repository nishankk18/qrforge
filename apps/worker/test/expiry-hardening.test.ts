/**
 * Expiry & retention hardening (review of 2026-09-28), worker side. One describe per review finding:
 *
 *   WIPE-01  a renewal in progress (checkout / portal / late webhook) never loses a paying workspace
 *   WIPE-02  the final warning counts only once it was really delivered (claim ≠ delivery)
 *   WIPE-03  the wipe stays inside a per-run D1 row-write budget (big workspaces are deleted over several runs)
 *   WIPE-04  every deletion date is a UTC "last day kept", and the wipe waits until that whole day is over
 *   WIPE-05  expiry notices have their own cap, go before the trial reminders, and a backlog is logged
 *   LOCK-2   deleted short links are retired for good (no one can take over printed codes)
 *   LOCK-3   cached plans are re-checked against their own end dates (trial end / canceled period end)
 *   TRUTH-03 the export holds what the emails promise, for owners and admins
 *   TRUTH-05 email links open the right workspace (?org=)
 *   TRUTH-08 an estimated / clamped end date is never presented as the real one
 *   TRUTH-11 the account-deletion preview says which handed-over workspaces have an ended plan
 *
 * Each test failed against the code before these fixes.
 */
/// <reference types="vite/client" />
import { getEffectivePlan, type PlanInfo } from '@qrforge/shared';
import type { DeletionPreview, Me } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCron } from '../src/cron';
import { dataDeletionWarningEmail, formatEmailDate, planEndedEmail } from '../src/emails/expiry';
import type { Env } from '../src/env';
import type { OrgRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { wipeExpiredOrgs } from '../src/lib/expiry';
import { newId } from '../src/lib/ids';
import { signWebhook } from '../src/lib/polar';
import { rollupScans } from '../src/lib/rollup';
import { DAY, HOUR } from '../src/lib/time';
import {
  SCAN_STALE_TTL_SECONDS,
  cachePutJson,
  codeCacheKey,
  planCacheKey,
  staleCacheKey,
} from '../src/scan/cache';
import {
  call,
  createTestEnv,
  getOrg,
  insertCode,
  loginAs,
  resetDb,
  splitSqlStatements,
  type TestEnv,
} from './helpers';

const SECRET = 'polar_whs_test_secret_0123456789';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const URL_CODE = { name: 'Menu', type: 'url', mode: 'dynamic', content: { url: 'https://example.com/menu' } };

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv({ POLAR_WEBHOOK_SECRET: SECRET, POLAR_PRODUCT_ADVANCED_MONTH: 'prod_adv_m' });
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  devOutbox.splice(0);
  const listing = await env.FILES.list();
  await Promise.all(listing.objects.map((o) => env.FILES.delete(o.key)));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ───────────────────────── helpers ─────────────────────────

const utcDay = (ms: number) => Math.floor(ms / DAY) * DAY;
const toList = (m: { to: string | string[] }) => [m.to].flat();
const polarEnv = (): Env => ({ ...env, POLAR_ACCESS_TOKEN: 'polar_test', POLAR_SERVER: 'sandbox' });

async function setOrg(orgId: string, fields: Partial<Record<keyof OrgRow | string, string | number | null>>) {
  const keys = Object.keys(fields);
  await env.DB.prepare(`UPDATE orgs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .bind(...keys.map((k) => fields[k] ?? null), orgId)
    .run();
}

async function addSub(orgId: string, status: string, periodEnd: number | null, id = `sub_${newId(10)}`) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
     VALUES (?, ?, 'advanced', 'month', ?, ?, 0, ?, ?)`,
  )
    .bind(id, orgId, status, periodEnd, now, now)
    .run();
  return id;
}

async function n(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

const exists = async (orgId: string) => (await getOrg(env, orgId)) !== null;

/**
 * An expired workspace whose retention ran out long ago and whose final warning went out (through the cron) 20 days
 * before `at`: the wipe may delete it at `at`.
 */
async function dueWorkspace(email: string, at: number, orgName?: string) {
  const auth = await loginAs(env, email, { plan: 'expired', orgName });
  await setOrg(auth.orgId, { trial_ends_at: at - 400 * DAY, expired_at: at - 400 * DAY, expiry_notice: 2 });
  const r = await runCron(env, at - 20 * DAY);
  expect(r.deletionFinalSent).toBe(1);
  devOutbox.splice(0);
  return auth;
}

interface FetchCall {
  url: string;
  method: string;
}

/** Fakes Polar / Resend / Cloudflare (Miniflare's own traffic goes to the real fetch). */
function stubExternal(
  reply: (url: string, method: string) => Response | undefined = () => undefined,
): FetchCall[] {
  const calls: FetchCall[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (
      /^https:\/\/(sandbox-api\.polar\.sh|api\.polar\.sh|api\.resend\.com|api\.cloudflare\.com)\//.test(url)
    ) {
      calls.push({ url, method });
      return reply(url, method) ?? new Response(null, { status: 204 });
    }
    return real(input, init);
  });
  return calls;
}

const iso = (ms: number) => new Date(ms).toISOString();
let msgSeq = 0;

async function deliver(
  e: Env,
  type: string,
  data: Record<string, unknown>,
  id = `msg_h_${++msgSeq}_${Date.now()}`,
) {
  const body = JSON.stringify({ type, timestamp: iso(Date.now()), data });
  const ts = Math.floor(Date.now() / 1000);
  return call(e, 'POST', '/api/webhooks/polar', {
    body,
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': await signWebhook(SECRET, id, ts, body),
    },
  });
}

function polarSub(metaOrg: string | null, externalOrg: string | null, over: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 'sub_h_1',
    status: 'active',
    recurring_interval: 'month',
    current_period_start: iso(now - DAY),
    current_period_end: iso(now + 30 * DAY),
    cancel_at_period_end: false,
    ended_at: null,
    created_at: iso(now - DAY),
    modified_at: iso(now),
    customer_id: 'cus_h',
    product_id: 'prod_adv_m',
    metadata: metaOrg ? { org_id: metaOrg } : {},
    customer: { id: 'cus_h', external_id: externalOrg, email: 'payer@example.com' },
    product: { id: 'prod_adv_m' },
    ...over,
  };
}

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

const edge = () => (globalThis as unknown as { caches: { default: Cache } }).caches.default;

async function me(cookie: string, orgId?: string): Promise<Me> {
  const res = await call(env, 'GET', '/api/me', { cookie, orgId });
  expect(res.status).toBe(200);
  return (await res.json()) as Me;
}

// ───────────────────────── WIPE-01 ─────────────────────────

describe('WIPE-01: a renewal in progress never loses a paying workspace', () => {
  it('a checkout opened minutes before the 09:00 run keeps the workspace for 24 h', async () => {
    const t = Date.now();
    const w = await dueWorkspace('late-payer@example.com', t);
    const calls = stubExternal((url) =>
      url.endsWith('/v1/checkouts/')
        ? Response.json({ url: 'https://sandbox.polar.sh/checkout/co_late' }, { status: 201 })
        : undefined,
    );
    const res = await call(polarEnv(), 'POST', '/api/billing/checkout', {
      cookie: w.cookie,
      json: { plan: 'advanced', interval: 'month' },
    });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    vi.unstubAllGlobals();

    let r = await runCron(env, t + 5 * 60_000);
    expect(r.orgsWiped).toBe(0);
    expect(await exists(w.orgId)).toBe(true);
    // No subscription came in: a day later the deletion goes ahead.
    r = await runCron(env, t + DAY + HOUR);
    expect(r.orgsWiped).toBe(1);
    expect(await exists(w.orgId)).toBe(false);
  });

  it('opening the billing portal (e.g. to pay an unpaid subscription) holds the deletion too', async () => {
    const t = Date.now();
    const w = await dueWorkspace('portal@example.com', t);
    await addSub(w.orgId, 'canceled', t - 200 * DAY);
    stubExternal((url) =>
      url.endsWith('/v1/customer-sessions/')
        ? Response.json({ customer_portal_url: 'https://sandbox.polar.sh/portal/p1' }, { status: 201 })
        : undefined,
    );
    const res = await call(polarEnv(), 'POST', '/api/billing/portal', { cookie: w.cookie });
    expect(res.status).toBe(200);
    vi.unstubAllGlobals();
    expect((await runCron(env, t + 5 * 60_000)).orgsWiped).toBe(0);
    expect(await exists(w.orgId)).toBe(true);
  });

  it('an unpaid subscription that Polar reports as active again is neither revoked nor the workspace deleted', async () => {
    const t = Date.now();
    const w = await dueWorkspace('paid-in-portal@example.com', t);
    const subId = await addSub(w.orgId, 'unpaid', t - 200 * DAY);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls = stubExternal((url, method) =>
      method === 'GET' && url.endsWith(`/v1/subscriptions/${subId}`)
        ? Response.json({ id: subId, status: 'active', cancel_at_period_end: false })
        : undefined,
    );
    const r = await wipeExpiredOrgs(polarEnv(), t + 5 * 60_000);
    expect(r.orgs).toBe(0);
    expect(r.skipped).toBe(1);
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    expect(calls).toContainEqual({
      url: `https://sandbox-api.polar.sh/v1/subscriptions/${subId}`,
      method: 'GET',
    });
    expect(await exists(w.orgId)).toBe(true);
  });

  it('webhook: an active subscription naming a deleted workspace is revoked at Polar and staff are alerted', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls = stubExternal();
    const res = await deliver(
      polarEnv(),
      'subscription.active',
      polarSub('org_wiped_at_nine', null, { id: 'sub_orphan' }),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ignored: true, reason: 'unknown_org', revoked: true });
    expect(calls).toEqual([
      { url: 'https://sandbox-api.polar.sh/v1/subscriptions/sub_orphan', method: 'DELETE' },
    ]);
    const alert = errors.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.startsWith('[polar] ALERT orphan subscription'));
    expect(alert).toBeDefined();
    expect(alert).toContain('sub_orphan');
    expect(alert).toContain('org_wiped_at_nine');
    expect(await n('SELECT COUNT(*) AS n FROM subscriptions')).toBe(0);
  });

  it('webhook: when Polar cannot revoke it yet, the delivery fails so Polar retries it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubExternal(() => new Response('{"detail":"down"}', { status: 500 }));
    const res = await deliver(
      polarEnv(),
      'subscription.created',
      polarSub('org_gone', null, { id: 'sub_retry' }),
      'msg_orphan_retry',
    );
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await n(`SELECT COUNT(*) AS n FROM webhook_events WHERE id = 'msg_orphan_retry'`)).toBe(0);
  });

  it('webhook: without a Polar token the orphan is not revoked, but staff are still alerted', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls = stubExternal();
    const res = await deliver(
      env,
      'subscription.active',
      polarSub('org_gone_2', null, { id: 'sub_no_token' }),
    );
    expect(res.status).toBe(202);
    expect(calls).toEqual([]);
    expect(errors.mock.calls.some((c) => String(c[0]).startsWith('[polar] ALERT orphan subscription'))).toBe(
      true,
    );
  });

  it('webhook: metadata.org_id naming a deleted workspace never falls back to customer.external_id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const other = await loginAs(env, 'first-workspace@example.com', { plan: 'expired' });
    const calls = stubExternal();
    const res = await deliver(
      polarEnv(),
      'subscription.active',
      polarSub('org_deleted', other.orgId, { id: 'sub_meta' }),
    );
    expect(res.status).toBe(202);
    expect(await n('SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = ?', other.orgId)).toBe(0);
    expect((await me(other.cookie)).plan.plan).toBe('none');
    expect(calls).toContainEqual({
      url: 'https://sandbox-api.polar.sh/v1/subscriptions/sub_meta',
      method: 'DELETE',
    });
  });

  it('webhook: a canceled subscription for a deleted workspace is only logged (nothing bills)', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls = stubExternal();
    const res = await deliver(
      polarEnv(),
      'subscription.canceled',
      polarSub('org_gone_3', null, {
        id: 'sub_done',
        status: 'canceled',
        current_period_end: iso(Date.now() - DAY),
      }),
    );
    expect(res.status).toBe(202);
    expect(calls).toEqual([]);
    expect(errors.mock.calls.some((c) => String(c[0]).startsWith('[polar] ALERT'))).toBe(false);
  });
});

// ───────────────────────── WIPE-02 ─────────────────────────

describe('WIPE-02: the final warning counts only once it was delivered', () => {
  it('production without RESEND_API_KEY: nothing is recorded as sent, nothing is deleted, staff are alerted', async () => {
    const t = Date.now();
    const w = await loginAs(env, 'unwarned@example.com', { plan: 'expired' });
    await setOrg(w.orgId, { trial_ends_at: t - 400 * DAY, expired_at: t - 400 * DAY, expiry_notice: 2 });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const prod: Env = { ...env, ENVIRONMENT: 'production' };

    let r = await runCron(prod, t);
    expect(r.deletionFinalSent).toBe(0);
    expect((await getOrg(env, w.orgId))!.expiry_notice).toBe(2);
    expect(
      errors.mock.calls.some((c) =>
        String(c[0]).startsWith('[cron] ALERT expiry notices cannot be delivered'),
      ),
    ).toBe(true);
    r = await runCron(prod, t + 2 * DAY);
    expect(r.orgsWiped).toBe(0);
    expect(await exists(w.orgId)).toBe(true);
  });

  it('records the stage and final_notice_sent_at only after a successful send; a failed one leaves no trace', async () => {
    const t = Date.now();
    const w = await loginAs(env, 'flaky-mail@example.com', { plan: 'expired' });
    await setOrg(w.orgId, { trial_ends_at: t - 400 * DAY, expired_at: t - 400 * DAY, expiry_notice: 2 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubExternal(() => new Response('{"message":"down"}', { status: 500 }));
    const failing = await runCron({ ...env, RESEND_API_KEY: 're_test' }, t);
    expect(failing.emailFailures).toBe(1);
    expect(await getOrg(env, w.orgId)).toMatchObject({
      expiry_notice: 2,
      final_notice_sent_at: null,
      expiry_notice_claimed_at: null,
    });
    vi.unstubAllGlobals();

    const ok = await runCron(env, t + HOUR);
    expect(ok.deletionFinalSent).toBe(1);
    expect(await getOrg(env, w.orgId)).toMatchObject({
      expiry_notice: 3,
      final_notice_sent_at: t + HOUR,
      expiry_notice_claimed_at: null,
    });
  });

  it('an in-flight claim of a run that died is reverted after an hour and the email goes out', async () => {
    const t = Date.now();
    const crashed = await loginAs(env, 'crashed-run@example.com', { plan: 'expired' });
    await setOrg(crashed.orgId, {
      trial_ends_at: t - 400 * DAY,
      expired_at: t - 400 * DAY,
      expiry_notice: 2,
      expiry_notice_claimed_at: t - 2 * HOUR,
    });
    const busy = await loginAs(env, 'running-now@example.com', { plan: 'expired' });
    await setOrg(busy.orgId, {
      trial_ends_at: t - 400 * DAY,
      expired_at: t - 400 * DAY,
      expiry_notice: 2,
      expiry_notice_claimed_at: t - 10 * 60_000,
    });
    const r = await runCron(env, t);
    expect(r.deletionFinalSent).toBe(1);
    expect(devOutbox.map(toList)).toEqual([['crashed-run@example.com']]);
    expect((await getOrg(env, busy.orgId))!.expiry_notice).toBe(2);
    // Neither is deleted: one warning is not even confirmed, the other was delivered just now.
    expect(r.orgsWiped).toBe(0);
  });

  it('the wipe needs the final warning delivered at least a day earlier', async () => {
    const t = Date.now();
    const w = await loginAs(env, 'just-warned@example.com', { plan: 'expired' });
    await setOrg(w.orgId, {
      trial_ends_at: t - 400 * DAY,
      expired_at: t - 400 * DAY,
      expiry_notice: 3,
      final_notice_sent_at: t - HOUR,
      data_kept_until: utcDay(t) - 30 * DAY,
    });
    expect((await wipeExpiredOrgs(env, t)).orgs).toBe(0);
    expect(await exists(w.orgId)).toBe(true);
    expect((await wipeExpiredOrgs(env, t + DAY)).orgs).toBe(1);
  });
});

// ───────────────────────── WIPE-03 ─────────────────────────

describe('WIPE-03: the wipe stays inside a per-run row-write budget', () => {
  async function seedBigWorkspace(orgId: string, scans: number, at: number) {
    const code = await insertCode(env, { orgId, slug: 'bigcafe1' });
    await env.DB.prepare(
      `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?3)
       INSERT INTO scans (code_id, org_id, ts, is_unique) SELECT ?1, ?2, ?4 - i * 1000, 1 FROM s`,
    )
      .bind(code.id, orgId, scans, at - 40 * DAY)
      .run();
    const batch: D1PreparedStatement[] = [];
    for (let i = 0; i < 20; i++) {
      batch.push(
        env.DB.prepare(
          'INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES (?, ?, ?, 4, ?)',
        ).bind(newId(), code.id, orgId, at - 50 * DAY),
      );
    }
    batch.push(
      env.DB.prepare(`INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, '2025-08', ?)`).bind(
        orgId,
        scans,
      ),
    );
    await env.DB.batch(batch);
    return code;
  }

  it('a big workspace is deleted over several runs, stays locked meanwhile, and each run stays in budget', async () => {
    const t = Date.now();
    const w = await dueWorkspace('big@example.com', t);
    await seedBigWorkspace(w.orgId, 600, t);
    const small: Env = { ...env, WIPE_ROW_WRITES_PER_RUN: '1000' } as Env;

    let r = await runCron(small, t);
    expect(r.orgsWiped).toBe(0);
    expect(r.wipeInProgress).toBe(1);
    expect(r.wipeRowWrites).toBeGreaterThan(0);
    expect(r.wipeRowWrites).toBeLessThanOrEqual(1000);
    expect(await exists(w.orgId)).toBe(true);
    const left = await n('SELECT COUNT(*) AS n FROM scans WHERE org_id = ?', w.orgId);
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(600);
    // still locked (and its codes still show the expired page) while it is being deleted
    expect((await call(env, 'GET', '/api/codes', { cookie: w.cookie })).status).toBe(402);
    expect((await call(env, 'GET', '/bigcafe1', { headers: { 'User-Agent': IPHONE } })).status).toBe(410);

    for (let day = 1; day < 12 && (await exists(w.orgId)); day++) {
      r = await runCron(small, t + day * DAY);
      expect(r.wipeRowWrites).toBeLessThanOrEqual(1000);
    }
    expect(await exists(w.orgId)).toBe(false);
    for (const table of ['scans', 'scan_daily', 'feedback', 'usage_monthly', 'qr_codes'])
      expect(await n(`SELECT COUNT(*) AS n FROM ${table} WHERE org_id = ?`, w.orgId), table).toBe(0);
  });

  it("a workspace whose codes alone exceed a run's budget is still deleted (one per run), never stuck", async () => {
    const t = Date.now();
    const a = await dueWorkspace('many-codes-a@example.com', t);
    const b = await dueWorkspace('many-codes-b@example.com', t);
    for (const orgId of [a.orgId, b.orgId]) {
      for (let i = 0; i < 30; i++)
        await insertCode(env, {
          orgId,
          mode: 'static',
          slug: null,
          type: 'text',
          content: { text: `t${i}` },
        });
    }
    const tiny: Env = { ...env, WIPE_ROW_WRITES_PER_RUN: '100' } as Env;
    let r = await wipeExpiredOrgs(tiny, t);
    expect(r).toMatchObject({ orgs: 1, skipped: 1 });
    r = await wipeExpiredOrgs(tiny, t + DAY);
    expect(r).toMatchObject({ orgs: 1, skipped: 0 });
    expect((await exists(a.orgId)) || (await exists(b.orgId))).toBe(false);
  });

  it('renewing while the deletion is in progress stops it; the codes are untouched', async () => {
    const t = Date.now();
    const w = await dueWorkspace('rescued@example.com', t);
    const code = await seedBigWorkspace(w.orgId, 600, t);
    const small: Env = { ...env, WIPE_ROW_WRITES_PER_RUN: '1000' } as Env;
    expect((await runCron(small, t)).wipeInProgress).toBe(1);

    await addSub(w.orgId, 'active', t + 30 * DAY);
    const before = await n('SELECT COUNT(*) AS n FROM scans WHERE org_id = ?', w.orgId);
    const r = await runCron(small, t + DAY);
    expect(r).toMatchObject({ orgsWiped: 0, wipeInProgress: 0 });
    expect(await n('SELECT COUNT(*) AS n FROM scans WHERE org_id = ?', w.orgId)).toBe(before);
    expect(await n('SELECT COUNT(*) AS n FROM qr_codes WHERE id = ?', code.id)).toBe(1);
    expect((await call(env, 'GET', '/bigcafe1', { headers: { 'User-Agent': IPHONE } })).status).toBe(302);
  });
});

// ───────────────────────── WIPE-04 ─────────────────────────

describe('WIPE-04: the deletion date is the last UTC day kept, and it is kept in full', () => {
  it('on schedule: "kept until the end of <date> (UTC)", and the 09:00 run on that date deletes nothing', async () => {
    const today = utcDay(Date.now());
    const expiredAt = today - 365 * DAY + 5 * HOUR; // the 365 days run out today at 05:00 UTC
    const w = await loginAs(env, 'deadline@example.com', { plan: 'expired', orgName: 'Deadline Cafe' });
    await setOrg(w.orgId, { trial_ends_at: expiredAt, expired_at: expiredAt, expiry_notice: 2 });

    let r = await runCron(env, today - 7 * DAY + 9 * HOUR);
    expect(r.deletionFinalSent).toBe(1);
    const final = devOutbox.at(-1)!;
    expect(final.subject).toBe('Your QRForge workspace will be deleted in 7 days');
    expect(final.text).toContain(
      `Your data is kept until the end of ${formatEmailDate(today)} (UTC). Renew before then to keep everything.`,
    );
    expect(final.text).not.toMatch(/Renew by/);

    r = await runCron(env, today + 9 * HOUR);
    expect(r.orgsWiped).toBe(0);
    expect(await exists(w.orgId)).toBe(true);
    r = await runCron(env, today + DAY + 9 * HOUR);
    expect(r.orgsWiped).toBe(1);
    expect(await exists(w.orgId)).toBe(false);
  });

  it('a late (catch-up) final warning promises 7 full days, the app shows that date, and the wipe honours it', async () => {
    const today = utcDay(Date.now());
    const w = await loginAs(env, 'catch-up@example.com', { plan: 'expired' });
    await setOrg(w.orgId, {
      trial_ends_at: today - 400 * DAY,
      expired_at: today - 400 * DAY,
      expiry_notice: 2,
    });

    let r = await runCron(env, today + 9 * HOUR);
    expect(r.deletionFinalSent).toBe(1);
    const final = devOutbox.at(-1)!;
    expect(final.subject).toBe('Your QRForge workspace will be deleted in 7 days');
    expect(final.text).toContain(
      `Your data is kept until the end of ${formatEmailDate(today + 7 * DAY)} (UTC).`,
    );
    const plan = (await me(w.cookie)).plan;
    expect(plan.dataKeptUntil).toBe(today + 7 * DAY);
    expect(plan.dataDeletionAt).toBe(today + 7 * DAY); // the promised day now ends the retention

    for (const day of [1, 7]) {
      r = await runCron(env, today + day * DAY + 9 * HOUR);
      expect(r.orgsWiped, `day ${day}`).toBe(0);
    }
    expect((await runCron(env, today + 8 * DAY + 9 * HOUR)).orgsWiped).toBe(1);
  });

  it('PlanInfo: dataDeletionAt is when the retention runs out, dataKeptUntil its UTC day (kept in full)', async () => {
    const t = Date.now();
    const w = await loginAs(env, 'dates@example.com', { plan: 'expired' });
    const ended = t - 2 * DAY;
    await setOrg(w.orgId, { trial_ends_at: ended });
    const plan = (await me(w.cookie)).plan;
    expect(plan).toMatchObject({
      expiredAt: ended,
      expiredAtExact: true,
      dataKeptUntil: utcDay(ended + 365 * DAY),
      dataDeletionAt: ended + 365 * DAY,
    });
  });
});

// ───────────────────────── WIPE-05 ─────────────────────────

describe('WIPE-05: expiry notices are never starved by trial reminders', () => {
  async function trialOrgs(count: number, trialEndsAt: number) {
    const now = Date.now();
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < count; i++) {
      const uid = `u_trial_${i}`;
      const oid = `o_trial_${i}`;
      statements.push(
        env.DB.prepare('INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)').bind(
          uid,
          `trial${i}@example.com`,
          `t${i}`,
          now,
        ),
        env.DB.prepare(
          'INSERT INTO orgs (id, name, trial_ends_at, onboarding, created_at) VALUES (?, ?, ?, ?, ?)',
        ).bind(oid, `Trial ${i}`, trialEndsAt, '{}', now),
        env.DB.prepare(
          'INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        ).bind(oid, uid, 'owner', now),
      );
    }
    await env.DB.batch(statements);
  }

  it('30 trial reminders due do not stop the "plan ended" email', async () => {
    const t = Date.now();
    await trialOrgs(30, t + DAY);
    const ended = await loginAs(env, 'starved@example.com', { plan: 'expired' });
    const r = await runCron(env, t);
    expect(r.planEndedSent).toBe(1);
    expect(devOutbox.some((m) => toList(m).includes('starved@example.com'))).toBe(true);
    expect(r.trialEndingSent).toBeGreaterThan(0);
    expect((await getOrg(env, ended.orgId))!.expiry_notice).toBe(1);
  });

  it('both caps are configurable, and the expiry notices left unsent are logged as a backlog', async () => {
    const t = Date.now();
    await trialOrgs(5, t + DAY);
    for (const e of ['one', 'two', 'three']) await loginAs(env, `${e}@example.com`, { plan: 'expired' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const capped = { ...env, CRON_EXPIRY_EMAILS_PER_RUN: '1', CRON_TRIAL_EMAILS_PER_RUN: '2' } as Env;
    const r = await runCron(capped, t);
    expect(r.planEndedSent).toBe(1);
    expect(r.trialEndingSent).toBe(2);
    expect(r.expiryNoticeBacklog).toBe(2);
    const alert = warn.mock.calls
      .map((c) => String(c[0]))
      .find((m) => m.startsWith('[cron] ALERT expiry notice backlog'));
    expect(alert).toContain('2');
    // nothing left over → no alert, backlog 0
    warn.mockClear();
    const next = await runCron(env, t + HOUR);
    expect(next.planEndedSent).toBe(2);
    expect(next.expiryNoticeBacklog).toBe(0);
    expect(warn.mock.calls.some((c) => String(c[0]).startsWith('[cron] ALERT expiry notice backlog'))).toBe(
      false,
    );
  });
});

// ───────────────────────── LOCK-2 ─────────────────────────

describe('LOCK-2: deleted short links are retired for good', () => {
  async function tryClaim(slug: string) {
    const pro = await loginAs(env, 'squatter@example.com', { plan: 'professional' });
    const res = await call(env, 'POST', '/api/codes', {
      cookie: pro.cookie,
      orgId: pro.orgId,
      json: { ...URL_CODE, slug },
    });
    return { res, pro };
  }

  it("after the retention wipe nobody can register the workspace's slugs again", async () => {
    const t = Date.now();
    const w = await dueWorkspace('printed@example.com', t);
    await insertCode(env, { orgId: w.orgId, slug: 'cafe-menu' });
    await insertCode(env, { orgId: w.orgId, slug: 'aB3dE9x' });
    expect((await runCron(env, t + HOUR)).orgsWiped).toBe(1);
    expect(await n(`SELECT COUNT(*) AS n FROM retired_slugs WHERE slug IN ('cafe-menu', 'aB3dE9x')`)).toBe(2);

    const { res, pro } = await tryClaim('cafe-menu');
    expect(res.status).toBe(409);
    expect(
      (await call(env, 'POST', '/api/codes', { cookie: pro.cookie, json: { ...URL_CODE, slug: 'aB3dE9x' } }))
        .status,
    ).toBe(409);
    // renaming an existing code to it, or a bulk row, is refused the same way
    const own = await call(env, 'POST', '/api/codes', {
      cookie: pro.cookie,
      json: { ...URL_CODE, slug: 'my-own-1' },
    });
    expect(own.status).toBe(201);
    const id = ((await own.json()) as { id: string }).id;
    expect(
      (await call(env, 'PATCH', `/api/codes/${id}`, { cookie: pro.cookie, json: { slug: 'cafe-menu' } }))
        .status,
    ).toBe(409);
    const bulk = await call(env, 'POST', '/api/codes/bulk', {
      cookie: pro.cookie,
      json: { rows: [{ ...URL_CODE, slug: 'cafe-menu' }] },
    });
    expect(bulk.status).toBe(200);
    const body = (await bulk.json()) as { created: unknown[]; errors: { fields?: Record<string, string> }[] };
    expect(body.created).toHaveLength(0);
    expect(body.errors[0].fields?.slug).toMatch(/already taken/);
  });

  it('deleting a code for good retires its slug', async () => {
    const owner = await loginAs(env, 'deleter@example.com', { plan: 'professional' });
    const code = await insertCode(env, { orgId: owner.orgId, slug: 'gone-soon', deletedAt: Date.now() });
    expect(
      (await call(env, 'DELETE', `/api/codes/${code.id}`, { cookie: owner.cookie, query: { permanent: 1 } }))
        .status,
    ).toBe(200);
    expect((await tryClaim('gone-soon')).res.status).toBe(409);
  });

  it('the 30-day trash purge retires slugs', async () => {
    const owner = await loginAs(env, 'trasher@example.com', { plan: 'professional' });
    await insertCode(env, { orgId: owner.orgId, slug: 'old-promo', deletedAt: Date.now() - 31 * DAY });
    expect((await runCron(env, Date.now())).codesPurged).toBe(1);
    expect((await tryClaim('old-promo')).res.status).toBe(409);
  });

  it('deleting an account (and its workspace) retires its slugs', async () => {
    const leaver = await loginAs(env, 'leaver@example.com', { plan: 'professional' });
    await insertCode(env, { orgId: leaver.orgId, slug: 'leaver-link' });
    expect((await call(env, 'DELETE', '/api/me', { cookie: leaver.cookie })).status).toBe(200);
    expect((await tryClaim('leaver-link')).res.status).toBe(409);
  });
});

// ───────────────────────── LOCK-3 ─────────────────────────

describe('LOCK-3: cached plans are re-checked against their own end dates', () => {
  /** A trial PlanInfo computed a moment before its end (what a colo cached then), now over. */
  function lapsedTrial(): PlanInfo {
    const t = Date.now();
    const p = getEffectivePlan({ trialEndsAt: t - 60_000 }, [], t - 120_000);
    expect(p.plan).toBe('advanced');
    return p;
  }

  it('a stale copy (D1 outage) of a trial that has ended since is treated as ended: codes and files stop', async () => {
    const { orgId } = await loginAs(env, 'outage-trial@example.com'); // trial running
    await insertCode(env, { orgId, slug: 'lapse01', content: { url: 'https://example.com/lapse' } });
    await env.FILES.put(`o/${orgId}/logo0001.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), {
      httpMetadata: { contentType: 'image/png' },
    });
    const warm = await call(env, 'GET', '/lapse01', { headers: { 'User-Agent': IPHONE } });
    expect(warm.status).toBe(302);
    await warm.flush();
    // Only the 24 h copies are left in this colo, and they were taken while the trial still ran.
    await edge().delete(codeCacheKey('localhost:8787', 'lapse01'));
    await edge().delete(planCacheKey(orgId));
    await cachePutJson(staleCacheKey(planCacheKey(orgId)), lapsedTrial(), SCAN_STALE_TTL_SECONDS);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const broken = brokenDb(env);
    const res = await call(broken, 'GET', '/lapse01', { headers: { 'User-Agent': IPHONE } });
    expect(res.status).toBe(410);
    expect(await res.text()).toContain('This QR code has expired');
    expect((await call(broken, 'GET', `/f/o/${orgId}/logo0001.png`)).status).toBe(410);
  });

  it('a fresh copy whose trial has ended is not trusted: D1 decides', async () => {
    const { orgId } = await loginAs(env, 'fresh-lapse@example.com', { plan: 'expired' });
    await insertCode(env, { orgId, slug: 'lapse02' });
    await cachePutJson(planCacheKey(orgId), lapsedTrial());
    expect((await call(env, 'GET', '/lapse02', { headers: { 'User-Agent': IPHONE } })).status).toBe(410);
  });

  it('a stale copy of a subscription canceled at period end is ended once that period is over; live plans stay', async () => {
    const t = Date.now();
    const lapsedSub = getEffectivePlan(
      { trialEndsAt: t - 90 * DAY },
      [
        {
          plan: 'starter',
          interval: 'month',
          status: 'canceled',
          currentPeriodEnd: t - 60_000,
          cancelAtPeriodEnd: true,
        },
      ],
      t - 120_000,
    );
    expect(lapsedSub.plan).toBe('starter');
    const live = getEffectivePlan(
      { trialEndsAt: t - 90 * DAY },
      [
        {
          plan: 'starter',
          interval: 'month',
          status: 'active',
          currentPeriodEnd: t - 60_000,
          cancelAtPeriodEnd: false,
        },
      ],
      t - 120_000,
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [slug, plan, status] of [
      ['subgone1', lapsedSub, 410],
      ['sublive1', live, 302],
    ] as const) {
      const { orgId } = await loginAs(env, `${slug}@example.com`, { plan: 'starter' });
      await insertCode(env, { orgId, slug });
      const warm = await call(env, 'GET', `/${slug}`, { headers: { 'User-Agent': IPHONE } });
      await warm.flush();
      await edge().delete(codeCacheKey('localhost:8787', slug));
      await edge().delete(planCacheKey(orgId));
      await cachePutJson(staleCacheKey(planCacheKey(orgId)), plan, SCAN_STALE_TTL_SECONDS);
      expect(
        (await call(brokenDb(env), 'GET', `/${slug}`, { headers: { 'User-Agent': IPHONE } })).status,
        slug,
      ).toBe(status);
    }
  });
});

// ───────────────────────── TRUTH-03 ─────────────────────────

describe('TRUTH-03: the export holds what the emails promise, for owners and admins', () => {
  it('owners and admins get the workspace with codes (+ file keys), feedback and daily scan totals; no visitor hashes', async () => {
    const t = Date.now();
    const owner = await loginAs(env, 'export-owner@example.com', { plan: 'advanced', orgName: 'Shared Co' });
    const admin = await loginAs(env, 'export-admin@example.com', { orgId: owner.orgId, role: 'admin' });
    const editor = await loginAs(env, 'export-editor@example.com', { orgId: owner.orgId, role: 'editor' });
    const orgId = owner.orgId;
    const pdf = await insertCode(env, {
      orgId,
      type: 'pdf',
      slug: 'menupdf1',
      content: { fileKey: `o/${orgId}/menu0001.pdf`, fileName: 'menu.pdf' },
      design: { logo: { key: `o/${orgId}/logo0001.png`, size: 0.2, excavate: true } },
    });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO feedback (id, code_id, org_id, rating, comment, email, created_at) VALUES ('fb1', ?, ?, 5, 'Great', 'guest@example.com', ?)`,
      ).bind(pdf.id, orgId, t - 2 * DAY),
      env.DB.prepare(
        `INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES ('fb2', ?, ?, 3, ?)`,
      ).bind(pdf.id, orgId, t - DAY),
      // an older scan (rolled up below) and two of today (still raw)
      env.DB.prepare(
        `INSERT INTO scans (code_id, org_id, ts, visitor, is_unique) VALUES (?, ?, ?, 'vh_secret_1', 1)`,
      ).bind(pdf.id, orgId, utcDay(t) - 3 * DAY + HOUR),
    ]);
    await rollupScans(env, t);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO scans (code_id, org_id, ts, visitor, is_unique) VALUES (?, ?, ?, 'vh_secret_2', 1)`,
      ).bind(pdf.id, orgId, t),
      env.DB.prepare(
        `INSERT INTO scans (code_id, org_id, ts, visitor, is_unique) VALUES (?, ?, ?, 'vh_secret_2', 0)`,
      ).bind(pdf.id, orgId, t),
    ]);

    for (const [who, role] of [
      [owner, 'owner'],
      [admin, 'admin'],
    ] as const) {
      const res = await call(env, 'GET', '/api/me/export', { cookie: who.cookie });
      expect(res.status).toBe(200);
      const raw = await res.text();
      expect(raw).not.toContain('vh_secret');
      const data = JSON.parse(raw) as {
        workspaces: {
          id: string;
          role: string;
          codes: { id: string; fileKeys: string[] }[];
          feedback: { codeId: string; rating: number; comment: string | null; email: string | null }[];
          scansDaily: { codeId: string; day: string; total: number; unique: number }[];
        }[];
      };
      expect(data.workspaces.map((w) => [w.id, w.role])).toEqual([[orgId, role]]);
      const ws = data.workspaces[0];
      expect(ws.codes.find((c) => c.id === pdf.id)!.fileKeys.sort()).toEqual([
        `o/${orgId}/logo0001.png`,
        `o/${orgId}/menu0001.pdf`,
      ]);
      expect(ws.feedback).toHaveLength(2);
      expect(ws.feedback).toContainEqual(
        expect.objectContaining({ codeId: pdf.id, rating: 5, comment: 'Great', email: 'guest@example.com' }),
      );
      const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
      expect(ws.scansDaily).toEqual([
        { codeId: pdf.id, day: day(utcDay(t) - 3 * DAY), total: 1, unique: 1 },
        { codeId: pdf.id, day: day(t), total: 2, unique: 1 },
      ]);
    }
    // editors and viewers see the workspace in `memberships` only
    const editorData = (await (
      await call(env, 'GET', '/api/me/export', { cookie: editor.cookie })
    ).json()) as {
      workspaces: unknown[];
      memberships: unknown[];
    };
    expect(editorData.workspaces).toEqual([]);
    expect(editorData.memberships).toHaveLength(1);
  });

  it('the deletion emails say what the export holds, who can get it, and that member-only accounts go too', async () => {
    const t = Date.now();
    const w = await loginAs(env, 'promise@example.com', { plan: 'expired', orgName: 'Promise Co' });
    await setOrg(w.orgId, { trial_ends_at: t - 400 * DAY, expired_at: t - 400 * DAY, expiry_notice: 2 });
    await runCron(env, t);
    const text = devOutbox[0].text;
    expect(text).toContain('Owners and admins can download');
    expect(text).toContain('codes, folders, templates, domains, feedback responses and daily scan totals');
    expect(text).toContain("Uploaded files aren't included");
    expect(text).toContain('Members who are in no other workspace lose their accounts too.');
  });
});

// ───────────────────────── TRUTH-05 ─────────────────────────

describe('TRUTH-05: email links open the workspace they are about', () => {
  it('billing and privacy links carry ?org=<orgId> (plan-ended, warning and trial emails)', async () => {
    const t = Date.now();
    const ended = await loginAs(env, 'agency@example.com', { plan: 'expired', orgName: 'Client B' });
    await setOrg(ended.orgId, { trial_ends_at: t - DAY });
    const warned = await loginAs(env, 'agency2@example.com', { plan: 'expired', orgName: 'Client C' });
    await setOrg(warned.orgId, { trial_ends_at: t - 400 * DAY, expired_at: t - 400 * DAY, expiry_notice: 2 });
    const trial = await loginAs(env, 'agency3@example.com', { orgName: 'Client D' });
    await setOrg(trial.orgId, { trial_ends_at: t + DAY });
    await runCron(env, t);

    const to = (email: string) => devOutbox.find((m) => toList(m).includes(email))!;
    const plan = to('agency@example.com');
    expect(plan.text).toContain(`http://localhost:4321/app/billing?org=${ended.orgId}`);
    expect(plan.html).toContain(`href="http://localhost:4321/app/billing?org=${ended.orgId}"`);
    expect(plan.text).toContain(`http://localhost:4321/app/settings?tab=privacy&org=${ended.orgId}`);
    const final = to('agency2@example.com');
    expect(final.text).toContain(`http://localhost:4321/app/billing?org=${warned.orgId}`);
    expect(final.html).toContain(`http://localhost:4321/app/settings?tab=privacy&amp;org=${warned.orgId}`);
    expect(to('agency3@example.com').text).toContain(`http://localhost:4321/app/billing?org=${trial.orgId}`);
  });
});

// ───────────────────────── TRUTH-08 ─────────────────────────

describe('TRUTH-08: an estimated end date is never presented as the real one', () => {
  it('expiredAtExact is false for a clamped (long-ago) end and true for a real trial end; emails follow it', async () => {
    const t = Date.now();
    const legacy = await loginAs(env, 'legacy@example.com', { plan: 'expired' });
    await setOrg(legacy.orgId, { trial_ends_at: t - 400 * DAY });
    const recent = await loginAs(env, 'recent@example.com', { plan: 'expired' });
    await setOrg(recent.orgId, { trial_ends_at: t - 2 * DAY });

    expect((await me(legacy.cookie)).plan).toMatchObject({ expiredAtExact: false });
    expect((await me(recent.cookie)).plan).toMatchObject({ expiredAt: t - 2 * DAY, expiredAtExact: true });
    await runCron(env, t); // records both (stage 1 emails go out)
    expect((await me(legacy.cookie)).plan.expiredAtExact).toBe(false);
    expect((await me(recent.cookie)).plan.expiredAtExact).toBe(true);
    devOutbox.splice(0);

    // "deleted in 30 days" of each (sessions are no longer needed)
    await runCron(env, t + 306 * DAY);
    const legacyWarning = devOutbox.find((m) => toList(m).includes('legacy@example.com'))!;
    expect(legacyWarning.subject).toMatch(/will be deleted in/);
    expect(legacyWarning.text).not.toContain('ended on');
    expect(legacyWarning.text).toContain('The plan for ');
    await runCron(env, t + 334 * DAY);
    const recentWarning = devOutbox.find((m) => toList(m).includes('recent@example.com'))!;
    expect(recentWarning.text).toContain(`ended on ${formatEmailDate(t - 2 * DAY)} (UTC)`);
  });
});

// ───────────────────────── email templates (WIPE-04 / TRUTH-03 / 05 / 07 / 08 / 09) ─────────────────────────

describe('expiry email templates', () => {
  const links = {
    billingUrl: 'https://app.example/app/billing?org=o1',
    privacyUrl: 'https://app.example/app/settings?tab=privacy&org=o1',
  };
  const lastDay = Date.UTC(2027, 9, 3);

  it('state the UTC last day kept, never "Renew by", and link the workspace (escaped in HTML)', () => {
    const ended = planEndedEmail({ orgName: 'Cafe', keptUntil: lastDay, ...links });
    const warning = dataDeletionWarningEmail({
      orgName: 'Cafe',
      endedAt: Date.UTC(2026, 9, 3, 5),
      keptUntil: lastDay,
      daysLeft: 7,
      ...links,
    });
    for (const mail of [ended, warning]) {
      expect(mail.text).toContain(
        'Your data is kept until the end of October 3, 2027 (UTC). Renew before then to keep everything.',
      );
      expect(mail.text).not.toMatch(/Renew by|will be deleted on|On October/);
      expect(mail.html).toContain('href="https://app.example/app/billing?org=o1"');
      expect(mail.html).toContain('href="https://app.example/app/settings?tab=privacy&amp;org=o1"');
      expect(mail.text).toContain('https://app.example/app/settings?tab=privacy&org=o1');
      // TRUTH-09: the footer tagline no longer promises that codes keep working
      expect(mail.text).toContain('Dynamic QR codes you can change after printing.');
      expect(`${mail.text}${mail.html}`).not.toContain('QR codes that keep working');
    }
    expect(warning.text).toContain('The plan for Cafe ended on October 3, 2026 (UTC).');
    expect(warning.html).toContain('Your data is kept until the end of October 3, 2027 (UTC).'); // preheader + body
  });

  it('an estimated end date is not stated', () => {
    const mail = dataDeletionWarningEmail({
      orgName: 'Cafe',
      endedAt: null,
      keptUntil: lastDay,
      daysLeft: 30,
      ...links,
    });
    expect(mail.subject).toBe('Your QRForge workspace will be deleted in 30 days');
    expect(mail.text).toContain(
      'The plan for Cafe has ended. Your data is kept until the end of October 3, 2027 (UTC).',
    );
    expect(`${mail.text}${mail.html}`).not.toContain('ended on');
  });
});

// ───────────────────────── migration 0005 backfill ─────────────────────────

describe('migration 0005 backfill', () => {
  const migration = Object.values(
    import.meta.glob('../migrations/0005_expiry_hardening.sql', {
      query: '?raw',
      import: 'default',
      eager: true,
    }),
  )[0] as string;
  const backfill = splitSqlStatements(migration).filter((s) => /^UPDATE\b/i.test(s));

  it('re-sends final warnings recorded before delivery was confirmed, and marks which recorded ends are real', async () => {
    const t = Date.now();
    const final = await loginAs(env, 'old-final@example.com', { plan: 'expired' });
    const exact = await loginAs(env, 'old-exact@example.com', { plan: 'expired' });
    const byPeriod = await loginAs(env, 'old-period@example.com', { plan: 'expired' });
    const clamped = await loginAs(env, 'old-clamped@example.com', { plan: 'expired' });
    // rows as the 0004 code left them (the new columns empty)
    await setOrg(final.orgId, { trial_ends_at: t - 500 * DAY, expired_at: t - 30 * DAY, expiry_notice: 3 });
    await setOrg(exact.orgId, { trial_ends_at: t - 3 * DAY, expired_at: t - 3 * DAY, expiry_notice: 1 });
    await setOrg(byPeriod.orgId, { trial_ends_at: t - 90 * DAY, expired_at: t - 5 * DAY });
    await addSub(byPeriod.orgId, 'canceled', t - 5 * DAY);
    await setOrg(clamped.orgId, { trial_ends_at: t - 400 * DAY, expired_at: t - 30 * DAY });
    expect(backfill).toHaveLength(2);
    await env.DB.batch(backfill.map((s) => env.DB.prepare(s)));

    expect(await getOrg(env, final.orgId)).toMatchObject({ expiry_notice: 2, expired_at_exact: 0 });
    expect(await getOrg(env, exact.orgId)).toMatchObject({ expiry_notice: 1, expired_at_exact: 1 });
    expect((await getOrg(env, byPeriod.orgId))!.expired_at_exact).toBe(1);
    expect((await getOrg(env, clamped.orgId))!.expired_at_exact).toBe(0);
  });
});

// ───────────────────────── TRUTH-11 ─────────────────────────

describe('TRUTH-11: the deletion preview tells which handed-over workspaces have an ended plan', () => {
  it("planEnded + the same dates as the workspace's own PlanInfo", async () => {
    const ended = await loginAs(env, 'leaving-owner@example.com', { plan: 'expired', orgName: 'Ended Team' });
    await loginAs(env, 'stays@example.com', { orgId: ended.orgId, role: 'editor' });
    const live = await loginAs(env, 'leaving-owner@example.com', { plan: 'advanced', orgName: 'Live Team' });
    await loginAs(env, 'stays-too@example.com', { orgId: live.orgId, role: 'admin' });

    const res = await call(env, 'GET', '/api/me/deletion-preview', { cookie: ended.cookie });
    const preview = (await res.json()) as DeletionPreview;
    const byId = new Map(preview.workspacesTransferred.map((w) => [w.id, w]));
    const own = (await me(ended.cookie, ended.orgId)).plan;
    expect(own.dataKeptUntil).toEqual(expect.any(Number));
    expect(byId.get(ended.orgId)).toMatchObject({
      planEnded: true,
      dataKeptUntil: own.dataKeptUntil,
      dataDeletionAt: own.dataDeletionAt,
    });
    expect(byId.get(live.orgId)).toMatchObject({
      planEnded: false,
      dataKeptUntil: null,
      dataDeletionAt: null,
    });
  });
});
