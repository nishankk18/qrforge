import type { Me } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionRow } from '../src/lib/db';
import {
  PolarSubscriptionSchema,
  signWebhook,
  toSubscriptionUpdate,
  verifyWebhook,
  WEBHOOK_TOLERANCE_MS,
} from '../src/lib/polar';
import { invalidateOrgPlanCache } from '../src/scan/cache';
import { DAY } from '../src/lib/time';
import { call, createTestEnv, getOrg, loginAs, resetDb, type TestEnv } from './helpers';

// The org plan cache belongs to W-SCAN; observe the calls without depending on its implementation.
vi.mock('../src/scan/cache', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/scan/cache')>();
  return { ...mod, invalidateOrgPlanCache: vi.fn(async () => undefined) };
});

const SECRET = 'polar_whs_test_secret_0123456789';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv({
    POLAR_WEBHOOK_SECRET: SECRET,
    POLAR_PRODUCT_STARTER_MONTH: 'prod_starter_m',
    POLAR_PRODUCT_ADVANCED_MONTH: 'prod_adv_m',
    POLAR_PRODUCT_ADVANCED_YEAR: 'prod_adv_y',
    POLAR_PRODUCT_PROFESSIONAL_YEAR: 'prod_pro_y',
  });
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  vi.mocked(invalidateOrgPlanCache).mockClear();
});

// ───────────────────────── helpers ─────────────────────────

const iso = (ms: number) => new Date(ms).toISOString();

/** Independent HMAC (WebCrypto) — what Polar's SDK computes with the UTF-8 secret bytes. */
async function referenceSignature(secret: string, id: string, ts: number, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${id}.${ts}.${body}`)));
  return btoa(String.fromCharCode(...sig));
}

let msgCounter = 0;

async function deliver(
  payload: unknown,
  opts: { id?: string; ts?: number; secret?: string; signature?: string; headers?: Record<string, string> } = {},
) {
  const body = JSON.stringify(payload);
  const id = opts.id ?? `msg_${++msgCounter}_${Date.now()}`;
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const signature = opts.signature ?? (await signWebhook(opts.secret ?? SECRET, id, ts, body));
  return call(env, 'POST', '/api/webhooks/polar', {
    body,
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': signature,
      ...opts.headers,
    },
  });
}

function subscription(orgId: string | null, overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: 'sub_polar_1',
    status: 'active',
    amount: 1999,
    currency: 'usd',
    recurring_interval: 'month',
    current_period_start: iso(now - DAY),
    current_period_end: iso(now + 30 * DAY),
    cancel_at_period_end: false,
    canceled_at: null,
    started_at: iso(now - DAY),
    ends_at: null,
    ended_at: null,
    created_at: iso(now - DAY),
    modified_at: iso(now),
    customer_id: 'cus_1',
    product_id: 'prod_adv_m',
    metadata: orgId ? { org_id: orgId } : {},
    customer: { id: 'cus_1', external_id: orgId, email: 'owner@example.com', metadata: {} },
    product: { id: 'prod_adv_m', name: 'QRForge Advanced (Monthly)', recurring_interval: 'month' },
    ...overrides,
  };
}

const event = (type: string, data: unknown) => ({ type, timestamp: iso(Date.now()), data });

async function me(cookie: string) {
  const res = await call(env, 'GET', '/api/me', { cookie });
  expect(res.status).toBe(200);
  return (await res.json()) as Me;
}

async function subRow(id = 'sub_polar_1') {
  return env.DB.prepare('SELECT * FROM subscriptions WHERE id = ?').bind(id).first<SubscriptionRow>();
}

// ───────────────────────── signature verification ─────────────────────────

describe('verifyWebhook (Standard Webhooks, SPEC §9)', () => {
  const body = '{"type":"subscription.created","data":{"id":"x","note":"héllo ✓"}}';
  const id = 'msg_2Lk1';
  const now = Date.UTC(2026, 8, 26, 12, 0, 0);
  const ts = Math.floor(now / 1000);

  it('accepts the signature Polar computes (UTF-8 secret bytes, id.timestamp.body, base64)', async () => {
    const sig = await referenceSignature(SECRET, id, ts, body);
    const headers = new Headers({ 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` });
    expect(await verifyWebhook(body, headers, SECRET, now)).toEqual({ ok: true, id, timestamp: ts });
    // raw bytes and plain-object headers work the same
    expect(
      (
        await verifyWebhook(
          new TextEncoder().encode(body),
          { 'Webhook-Id': id, 'Webhook-Timestamp': String(ts), 'Webhook-Signature': `v1,${sig}` },
          SECRET,
          now,
        )
      ).ok,
    ).toBe(true);
    expect(await signWebhook(SECRET, id, ts, body)).toBe(`v1,${sig}`);
  });

  it('rejects a wrong signature, a wrong secret, a tampered body and a non-v1 scheme', async () => {
    const sig = await referenceSignature(SECRET, id, ts, body);
    const h = (s: string) =>
      new Headers({ 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': s });
    expect(await verifyWebhook(body, h('v1,AAAA'), SECRET, now)).toEqual({ ok: false, reason: 'bad_signature' });
    expect((await verifyWebhook(body, h(`v1,${sig}`), 'other-secret', now)).ok).toBe(false);
    expect((await verifyWebhook(`${body} `, h(`v1,${sig}`), SECRET, now)).ok).toBe(false);
    expect((await verifyWebhook(body, h(`v2,${sig}`), SECRET, now)).ok).toBe(false);
    expect((await verifyWebhook(body, h(sig), SECRET, now)).ok).toBe(false);
  });

  it('accepts any matching entry of a multi-signature header', async () => {
    const sig = await referenceSignature(SECRET, id, ts, body);
    const old = await referenceSignature('rotated-old-secret', id, ts, body);
    const headers = new Headers({
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': `v1,${old} v1a,${sig.slice(0, 10)} v1,${sig}`,
    });
    expect((await verifyWebhook(body, headers, SECRET, now)).ok).toBe(true);
  });

  it('rejects stale or future timestamps (5 minute tolerance) and missing headers', async () => {
    const sig = await referenceSignature(SECRET, id, ts, body);
    const headers = new Headers({ 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': `v1,${sig}` });
    expect((await verifyWebhook(body, headers, SECRET, now + WEBHOOK_TOLERANCE_MS - 1000)).ok).toBe(true);
    expect(await verifyWebhook(body, headers, SECRET, now + WEBHOOK_TOLERANCE_MS + 1000)).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(await verifyWebhook(body, headers, SECRET, now - WEBHOOK_TOLERANCE_MS - 1000)).toMatchObject({ reason: 'stale' });
    expect(
      await verifyWebhook(body, new Headers({ 'webhook-id': id, 'webhook-signature': `v1,${sig}` }), SECRET, now),
    ).toEqual({ ok: false, reason: 'missing_headers' });
    const badTs = new Headers({ 'webhook-id': id, 'webhook-timestamp': '12.5', 'webhook-signature': `v1,${sig}` });
    expect(await verifyWebhook(body, badTs, SECRET, now)).toMatchObject({ reason: 'bad_timestamp' });
    expect(await verifyWebhook(body, headers, '', now)).toMatchObject({ reason: 'not_configured' });
  });
});

describe('toSubscriptionUpdate', () => {
  it('prefers metadata.org_id (set by our checkout), falls back to customer.external_id', () => {
    const a = PolarSubscriptionSchema.parse(subscription('org_a'));
    expect(toSubscriptionUpdate('subscription.created', a).orgId).toBe('org_a');
    const b = PolarSubscriptionSchema.parse({
      ...subscription(null),
      metadata: { org_id: 'org_meta' },
      customer: { id: 'cus_1', external_id: null, email: 'x@example.com' },
    });
    expect(toSubscriptionUpdate('subscription.created', b).orgId).toBe('org_meta');
    // Polar reused an existing customer (found by email) whose external_id is ANOTHER workspace.
    const c = PolarSubscriptionSchema.parse({
      ...subscription('org_first'),
      metadata: { org_id: 'org_paying' },
    });
    const u = toSubscriptionUpdate('subscription.created', c);
    expect(u.orgId).toBe('org_paying');
    expect(u.orgIdCandidates).toEqual(['org_paying', 'org_first']);
    const d = PolarSubscriptionSchema.parse({ ...subscription(null), metadata: {}, customer: { id: 'c', external_id: 'org_x' } });
    expect(toSubscriptionUpdate('subscription.created', d).orgIdCandidates).toEqual(['org_x']);
  });

  it('revoked → status revoked; ended subscriptions lose the rest of their period', () => {
    const now = Date.now();
    const s = PolarSubscriptionSchema.parse(
      subscription('o', { status: 'canceled', ended_at: iso(now - 1000), current_period_end: iso(now + 20 * DAY) }),
    );
    expect(toSubscriptionUpdate('subscription.revoked', s, now).status).toBe('revoked');
    const u = toSubscriptionUpdate('subscription.updated', s, now);
    expect(u.status).toBe('canceled');
    expect(u.currentPeriodEnd).toBe(Date.parse(iso(now - 1000)));
  });
});

// ───────────────────────── endpoint ─────────────────────────

describe('POST /api/webhooks/polar', () => {
  it('401 on a bad signature, a stale timestamp or missing headers; nothing is stored', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const payload = event('subscription.created', subscription(orgId));

    expect((await deliver(payload, { secret: 'wrong-secret' })).status).toBe(401);
    expect((await deliver(payload, { ts: Math.floor((Date.now() - 6 * 60_000) / 1000) })).status).toBe(401);
    const noHeaders = await call(env, 'POST', '/api/webhooks/polar', { body: JSON.stringify(payload) });
    expect(noHeaders.status).toBe(401);
    expect(((await noHeaders.json()) as { error: { code: string } }).error.code).toBe('unauthenticated');
    expect(await subRow()).toBeNull();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_events').first('n')).toBe(0);
  });

  it('is exempt from the browser origin guard (signature is the auth)', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const res = await deliver(event('subscription.created', subscription(orgId)), {
      headers: { Origin: 'https://polar.sh' },
    });
    expect(res.status).toBe(200);
  });

  it('503 when no webhook secret is configured', async () => {
    const saved = env.POLAR_WEBHOOK_SECRET;
    env.POLAR_WEBHOOK_SECRET = undefined;
    try {
      const res = await deliver(event('subscription.created', subscription('x')));
      expect(res.status).toBe(503);
    } finally {
      env.POLAR_WEBHOOK_SECRET = saved;
    }
  });

  it('other event types → 202 without touching the database', async () => {
    const res = await deliver(event('order.paid', { id: 'ord_1' }));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ok: true, ignored: true });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_events').first('n')).toBe(0);
  });

  it('400 on a signed body that is not JSON', async () => {
    const body = 'not json';
    const id = 'msg_notjson';
    const ts = Math.floor(Date.now() / 1000);
    const res = await call(env, 'POST', '/api/webhooks/polar', {
      body,
      headers: {
        'webhook-id': id,
        'webhook-timestamp': String(ts),
        'webhook-signature': await signWebhook(SECRET, id, ts, body),
      },
    });
    expect(res.status).toBe(400);
  });

  it('is idempotent per webhook-id', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const payload = event('subscription.created', subscription(orgId));
    const first = await deliver(payload, { id: 'msg_same' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    // Someone changes the row meanwhile; a redelivery of the same message must not re-apply it.
    await env.DB.prepare("UPDATE subscriptions SET status = 'past_due' WHERE id = 'sub_polar_1'").run();
    const again = await deliver(payload, { id: 'msg_same' });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect((await subRow())!.status).toBe('past_due');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM webhook_events').first('n')).toBe(1);
    const stored = await env.DB.prepare('SELECT * FROM webhook_events').first<{ id: string; type: string }>();
    expect(stored).toMatchObject({ id: 'msg_same', type: 'subscription.created' });
  });

  it('subscription lifecycle drives the effective plan in GET /api/me', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    expect((await me(cookie)).plan.plan).toBe('none');
    const t0 = Date.now();
    const periodEnd = t0 + 30 * DAY;

    // created (incomplete → no access yet)
    let res = await deliver(
      event('subscription.created', subscription(orgId, { status: 'incomplete', modified_at: iso(t0 - 5000) })),
    );
    expect(res.status).toBe(200);
    expect((await me(cookie)).plan.plan).toBe('none');
    expect(vi.mocked(invalidateOrgPlanCache)).toHaveBeenCalledWith(expect.anything(), orgId);

    // active
    res = await deliver(
      event(
        'subscription.active',
        subscription(orgId, { modified_at: iso(t0 - 4000), current_period_end: iso(periodEnd) }),
      ),
    );
    expect(res.status).toBe(200);
    let plan = (await me(cookie)).plan;
    expect(plan).toMatchObject({ plan: 'advanced', source: 'subscription' });
    expect(plan.subscription).toMatchObject({
      status: 'active',
      interval: 'month',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: Date.parse(iso(periodEnd)),
    });
    expect((await getOrg(env, orgId))!.polar_customer_id).toBe('cus_1');
    expect(await subRow()).toMatchObject({
      org_id: orgId,
      plan: 'advanced',
      interval: 'month',
      polar_customer_id: 'cus_1',
      polar_product_id: 'prod_adv_m',
    });

    // upgrade to Professional yearly (updated)
    res = await deliver(
      event(
        'subscription.updated',
        subscription(orgId, {
          modified_at: iso(t0 - 3000),
          product_id: 'prod_pro_y',
          product: { id: 'prod_pro_y' },
          recurring_interval: 'year',
        }),
      ),
    );
    expect(res.status).toBe(200);
    plan = (await me(cookie)).plan;
    expect(plan.plan).toBe('professional');
    expect(plan.subscription?.interval).toBe('year');

    // canceled at period end → keeps access until the period ends
    res = await deliver(
      event(
        'subscription.canceled',
        subscription(orgId, {
          modified_at: iso(t0 - 2000),
          product_id: 'prod_pro_y',
          cancel_at_period_end: true,
          canceled_at: iso(t0 - 2000),
          ends_at: iso(periodEnd),
        }),
      ),
    );
    expect(res.status).toBe(200);
    plan = (await me(cookie)).plan;
    expect(plan.plan).toBe('professional');
    expect(plan.subscription?.cancelAtPeriodEnd).toBe(true);

    // uncanceled
    res = await deliver(
      event('subscription.uncanceled', subscription(orgId, { modified_at: iso(t0 - 1000), product_id: 'prod_pro_y' })),
    );
    expect(res.status).toBe(200);
    expect((await me(cookie)).plan.subscription?.cancelAtPeriodEnd).toBe(false);

    // revoked → access ends immediately
    res = await deliver(
      event(
        'subscription.revoked',
        subscription(orgId, {
          modified_at: iso(t0),
          product_id: 'prod_pro_y',
          status: 'canceled',
          ended_at: iso(t0 - 10),
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect((await subRow())!.status).toBe('revoked');
    plan = (await me(cookie)).plan;
    expect(plan).toMatchObject({ plan: 'none', source: 'none' });

    // a late, older "active" event must not resurrect it
    res = await deliver(
      event('subscription.updated', subscription(orgId, { modified_at: iso(t0 - 4500), product_id: 'prod_pro_y' })),
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ ignored: true, reason: 'stale_event' });
    expect((await me(cookie)).plan.plan).toBe('none');
  });

  it('canceled with a period end in the future still grants access', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const res = await deliver(
      event(
        'subscription.canceled',
        subscription(orgId, { status: 'canceled', product_id: 'prod_starter_m', current_period_end: iso(Date.now() + 5 * DAY) }),
      ),
    );
    expect(res.status).toBe(200);
    const plan = (await me(cookie)).plan;
    expect(plan.plan).toBe('starter');
    expect(plan.subscription?.cancelAtPeriodEnd).toBe(true);
  });

  it('finds the org through metadata.org_id when the customer has no external id', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const res = await deliver(
      event(
        'subscription.created',
        subscription(null, { metadata: { org_id: orgId }, customer: { id: 'cus_9', external_id: null } , customer_id: 'cus_9'}),
      ),
    );
    expect(res.status).toBe(200);
    expect((await me(cookie)).plan.plan).toBe('advanced');
    expect((await getOrg(env, orgId))!.polar_customer_id).toBe('cus_9');
  });

  it('ignores unknown products, unknown orgs and payloads without an org (202, nothing stored)', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // an ACTIVE subscription for a workspace that does not exist is an orphan: staff are alerted (revoked when a
    // Polar token is set — see expiry-hardening.test.ts)
    const alerts = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      let res = await deliver(
        event('subscription.created', subscription(orgId, { product_id: 'prod_someone_else', product: null })),
      );
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ reason: 'unknown_product' });

      res = await deliver(event('subscription.created', subscription('org_does_not_exist')));
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ reason: 'unknown_org', revoked: false });
      expect(alerts.mock.calls.some((c) => String(c[0]).startsWith('[polar] ALERT orphan subscription'))).toBe(true);

      res = await deliver(event('subscription.created', subscription(null)));
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ reason: 'missing_org' });

      res = await deliver(event('subscription.created', { hello: 'world' }));
      expect(res.status).toBe(202);
      expect(await subRow()).toBeNull();
      expect(logs).toHaveBeenCalled();
    } finally {
      logs.mockRestore();
      alerts.mockRestore();
    }
  });

  it('BILL-1: a second workspace paid by a returning customer gets its own plan (metadata beats external_id)', async () => {
    const a = await loginAs(env, 'alice@example.com', { plan: 'expired' });
    const b = await loginAs(env, 'alice@example.com', { plan: 'expired', orgName: 'Client B' });
    // Alice's first subscription made Polar customer cus_1 with external_id = A.
    await deliver(event('subscription.created', subscription(a.orgId, { id: 'sub_a' })));
    // She pays for B: Polar links the checkout to cus_1 by email → external_id still A, metadata.org_id = B.
    const res = await deliver(
      event('subscription.created', subscription(a.orgId, { id: 'sub_b', metadata: { org_id: b.orgId } })),
    );
    expect(res.status).toBe(200);
    const rows = await env.DB.prepare('SELECT id, org_id FROM subscriptions ORDER BY id').all<{ id: string; org_id: string }>();
    expect(rows.results).toEqual([
      { id: 'sub_a', org_id: a.orgId },
      { id: 'sub_b', org_id: b.orgId },
    ]);
    expect((await getOrg(env, b.orgId))!.polar_customer_id).toBe('cus_1');
    const meB = await call(env, 'GET', '/api/me', { cookie: b.cookie, orgId: b.orgId });
    expect(((await meB.json()) as Me).plan.plan).toBe('advanced'); // B is paid
  });

  it('BILL-1: an external_id naming a deleted workspace is ignored in favour of the metadata org', async () => {
    const { orgId } = await loginAs(env, 'returning@example.com', { plan: 'expired' });
    const res = await deliver(
      event('subscription.created', subscription('org_deleted_long_ago', { metadata: { org_id: orgId } })),
    );
    expect(res.status).toBe(200);
    expect((await subRow())!.org_id).toBe(orgId);
  });

  it('WIPE-01: a metadata org that no longer exists is never replaced by the external_id workspace', async () => {
    // metadata.org_id names the workspace that paid; if it is gone (e.g. wiped while the payment went through) the
    // subscription is an orphan — attaching it to the customer's OTHER workspace would give that one a plan nobody
    // bought for it.
    const other = await loginAs(env, 'other@example.com', { plan: 'expired' });
    const alerts = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res2 = await deliver(
      event('subscription.created', subscription(other.orgId, { metadata: { org_id: 'org_gone' } })),
    );
    alerts.mockRestore();
    expect(res2.status).toBe(202);
    expect(await res2.json()).toMatchObject({ reason: 'unknown_org' });
    expect(await subRow()).toBeNull();
    expect((await me(other.cookie)).plan.plan).toBe('none');
  });

  it('BILL-2: a known subscription is revoked even when its product id is no longer configured', async () => {
    const { cookie, orgId } = await loginAs(env, 'rotated@example.com', { plan: 'expired' });
    const t0 = Date.now();
    await deliver(event('subscription.created', subscription(orgId, { modified_at: iso(t0 - 1000) })));
    expect((await me(cookie)).plan.plan).toBe('advanced');
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const res = await deliver(
      event(
        'subscription.revoked',
        subscription(orgId, { product_id: 'prod_rotated', product: null, status: 'canceled', modified_at: iso(t0) }),
      ),
    );
    logs.mockRestore();
    expect(res.status).toBe(200);
    const row = (await subRow())!;
    expect(row.status).toBe('revoked');
    expect(row.plan).toBe('advanced'); // stored plan kept
    expect(row.polar_product_id).toBe('prod_adv_m');
    expect((await me(cookie)).plan.plan).toBe('none');
  });

  it('BILL-2: an ignored event releases its webhook id, so a redelivery after fixing the config is processed', async () => {
    const { cookie, orgId } = await loginAs(env, 'redeliver@example.com', { plan: 'expired' });
    const payload = event('subscription.created', subscription(orgId, { product_id: 'prod_new', product: null }));
    const logs = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first = await deliver(payload, { id: 'msg_fixed_later' });
    logs.mockRestore();
    expect(first.status).toBe(202);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM webhook_events WHERE id = 'msg_fixed_later'").first('n')).toBe(0);
    // Operator adds the product id, then presses "Redeliver" in Polar (same webhook-id).
    const fixed = { ...env, POLAR_PRODUCT_ADVANCED_MONTH: 'prod_new' };
    const body = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const again = await call(fixed, 'POST', '/api/webhooks/polar', {
      body,
      headers: {
        'Content-Type': 'application/json',
        'webhook-id': 'msg_fixed_later',
        'webhook-timestamp': String(ts),
        'webhook-signature': await signWebhook(SECRET, 'msg_fixed_later', ts, body),
      },
    });
    expect(again.status).toBe(200);
    expect(await again.json()).not.toMatchObject({ duplicate: true });
    expect((await me(cookie)).plan.plan).toBe('advanced');
  });

  it('an existing subscription stays with its org even if a later payload names another org', async () => {
    const a = await loginAs(env, 'a@example.com', { plan: 'expired' });
    const b = await loginAs(env, 'b@example.com', { plan: 'expired' });
    const t0 = Date.now();
    await deliver(event('subscription.created', subscription(a.orgId, { modified_at: iso(t0 - 1000) })));
    await deliver(event('subscription.updated', subscription(b.orgId, { modified_at: iso(t0) })));
    expect((await subRow())!.org_id).toBe(a.orgId);
    expect((await me(b.cookie)).plan.plan).toBe('none');
  });
});
