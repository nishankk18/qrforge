import { PLANS } from '@qrforge/shared';
import type { BillingResponse } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { checkoutConfigured, planForProductId, polarApiBase, productIdFor, productPlanMap } from '../src/lib/polar';
import { call, createTestEnv, loginAs, resetDb, type TestEnv } from './helpers';

const POLAR_ENV = {
  POLAR_SERVER: 'sandbox',
  POLAR_ACCESS_TOKEN: 'polar_oat_test_token',
  POLAR_PRODUCT_STARTER_MONTH: 'prod_starter_m',
  POLAR_PRODUCT_STARTER_YEAR: 'prod_starter_y',
  POLAR_PRODUCT_ADVANCED_MONTH: 'prod_adv_m',
  POLAR_PRODUCT_ADVANCED_YEAR: 'prod_adv_y',
  POLAR_PRODUCT_PROFESSIONAL_MONTH: 'prod_pro_m',
  // PROFESSIONAL_YEAR intentionally missing
} satisfies Partial<Env>;

let env: TestEnv;
/** Same bindings, Polar not configured. */
let bare: TestEnv;
beforeAll(async () => {
  env = await createTestEnv(POLAR_ENV);
  bare = {
    ...env,
    POLAR_ACCESS_TOKEN: undefined,
    POLAR_PRODUCT_STARTER_MONTH: undefined,
    POLAR_PRODUCT_STARTER_YEAR: undefined,
    POLAR_PRODUCT_ADVANCED_MONTH: undefined,
    POLAR_PRODUCT_ADVANCED_YEAR: undefined,
    POLAR_PRODUCT_PROFESSIONAL_MONTH: undefined,
  };
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
});

// ───────────────────────── Polar API mock (only sandbox-api.polar.sh is intercepted) ─────────────────────────

interface PolarCall {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}
let polarCalls: PolarCall[] = [];
let polarReply: (call: PolarCall) => Response = () => new Response('{}', { status: 500 });
const realFetch = globalThis.fetch;

beforeEach(() => {
  polarCalls = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith('https://sandbox-api.polar.sh/') && !url.startsWith('https://api.polar.sh/')) {
      return realFetch(input, init);
    }
    const c: PolarCall = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    polarCalls.push(c);
    return polarReply(c);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const jsonReply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; message: string; limit?: string } }).error;
}

// ───────────────────────── lib/polar helpers ─────────────────────────

describe('lib/polar configuration helpers', () => {
  it('maps the POLAR_PRODUCT_* ids both ways and picks the API base', () => {
    const map = productPlanMap(env);
    expect(map.size).toBe(5);
    expect(map.get('prod_adv_y')).toEqual({ plan: 'advanced', interval: 'year' });
    expect(planForProductId(env, 'prod_pro_m')).toEqual({ plan: 'professional', interval: 'month' });
    expect(planForProductId(env, 'prod_unknown')).toBeNull();
    expect(productIdFor(env, 'professional', 'year')).toBeUndefined();
    expect(polarApiBase({ POLAR_SERVER: 'sandbox' })).toBe('https://sandbox-api.polar.sh');
    expect(polarApiBase({ POLAR_SERVER: 'production' })).toBe('https://api.polar.sh');
    expect(checkoutConfigured(env)).toBe(true);
    expect(checkoutConfigured(bare)).toBe(false);
  });
});

// ───────────────────────── GET /api/billing ─────────────────────────

describe('GET /api/billing', () => {
  it('returns the plan, shared prices and availability flags (any member)', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId, role: 'viewer' });
    const res = await call(env, 'GET', '/api/billing', { cookie: viewer.cookie, orgId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as BillingResponse;
    expect(body.plan).toMatchObject({ plan: 'advanced', source: 'trial' });
    expect(body.prices).toEqual({
      starter: PLANS.starter.prices,
      advanced: PLANS.advanced.prices,
      professional: PLANS.professional.prices,
    });
    expect(body.checkoutAvailable).toBe(true);
    expect(body.portalAvailable).toBe(false);
  });

  it('portalAvailable once the org has a Polar customer; everything off without Polar', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    let body = (await (await call(env, 'GET', '/api/billing', { cookie })).json()) as BillingResponse;
    expect(body.portalAvailable).toBe(true); // has a subscription row
    expect(body.plan).toMatchObject({ plan: 'starter', source: 'subscription' });

    body = (await (await call(bare, 'GET', '/api/billing', { cookie })).json()) as BillingResponse;
    expect(body.portalAvailable).toBe(false);
    expect(body.checkoutAvailable).toBe(false);

    await env.DB.prepare('DELETE FROM subscriptions WHERE org_id = ?').bind(orgId).run();
    await env.DB.prepare("UPDATE orgs SET polar_customer_id = 'cus_1' WHERE id = ?").bind(orgId).run();
    body = (await (await call(env, 'GET', '/api/billing', { cookie })).json()) as BillingResponse;
    expect(body.portalAvailable).toBe(true);
  });

  it('401 without a session', async () => {
    expect((await call(env, 'GET', '/api/billing')).status).toBe(401);
  });
});

// ───────────────────────── POST /api/billing/checkout ─────────────────────────

describe('POST /api/billing/checkout', () => {
  it('creates a Polar checkout for the org (admin+)', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const admin = await loginAs(env, 'admin@team.example', { orgId, role: 'admin' });
    polarReply = () => jsonReply({ id: 'co_1', url: 'https://sandbox.polar.sh/checkout/co_1' }, 201);

    const res = await call(env, 'POST', '/api/billing/checkout', {
      cookie: admin.cookie,
      orgId,
      json: { plan: 'advanced', interval: 'year' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://sandbox.polar.sh/checkout/co_1' });

    expect(polarCalls).toHaveLength(1);
    const c = polarCalls[0];
    expect(c.url).toBe('https://sandbox-api.polar.sh/v1/checkouts/');
    expect(c.method).toBe('POST');
    expect(c.headers.get('Authorization')).toBe('Bearer polar_oat_test_token');
    expect(c.headers.get('Content-Type')).toBe('application/json');
    expect(c.body).toEqual({
      products: ['prod_adv_y'],
      external_customer_id: orgId,
      customer_email: 'admin@team.example',
      success_url: 'http://localhost:4321/app/billing?checkout=success',
      metadata: { org_id: orgId },
    });
  });

  it('interval defaults to month', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    polarReply = () => jsonReply({ url: 'https://sandbox.polar.sh/checkout/co_2' });
    const res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'starter' } });
    expect(res.status).toBe(200);
    expect(polarCalls[0].body?.products).toEqual(['prod_starter_m']);
  });

  it('BILL-1: reuses the org’s known Polar customer (metadata.org_id always names the paying workspace)', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    await env.DB.prepare("UPDATE orgs SET polar_customer_id = 'cus_77' WHERE id = ?").bind(orgId).run();
    polarReply = () => jsonReply({ url: 'https://sandbox.polar.sh/checkout/co_3' });
    const res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'starter' } });
    expect(res.status).toBe(200);
    expect(polarCalls[0].body).toMatchObject({ customer_id: 'cus_77', metadata: { org_id: orgId } });
    expect(polarCalls[0].body).not.toHaveProperty('external_customer_id');
  });

  it('403 for editors and viewers', async () => {
    const { orgId } = await loginAs(env, 'owner@example.com');
    for (const role of ['editor', 'viewer'] as const) {
      const m = await loginAs(env, `${role}@example.com`, { orgId, role });
      const res = await call(env, 'POST', '/api/billing/checkout', {
        cookie: m.cookie,
        orgId,
        json: { plan: 'advanced', interval: 'month' },
      });
      expect(res.status).toBe(403);
    }
    expect(polarCalls).toHaveLength(0);
  });

  it('400 on an invalid plan or interval', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    for (const json of [{ plan: 'enterprise' }, { plan: 'advanced', interval: 'week' }, {}]) {
      const res = await call(env, 'POST', '/api/billing/checkout', { cookie, json });
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('validation');
    }
  });

  it('503 with a friendly message when Polar or the product is not configured', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    let res = await call(bare, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toMatch(/Payments are not set up yet/);

    res = await call(env, 'POST', '/api/billing/checkout', {
      cookie,
      json: { plan: 'professional', interval: 'year' },
    });
    expect(res.status).toBe(503);
    expect((await errorOf(res)).message).toMatch(/Professional plan with yearly billing/);
    expect(polarCalls).toHaveLength(0);
  });

  it('409 when the org already has an active subscription (no double billing)', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    const res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).message).toMatch(/Manage billing/);
    expect(polarCalls).toHaveLength(0);
  });

  it('allows a new checkout after the old subscription was revoked', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'starter' });
    await env.DB.prepare("UPDATE subscriptions SET status = 'revoked' WHERE org_id = ?").bind(orgId).run();
    polarReply = () => jsonReply({ url: 'https://sandbox.polar.sh/checkout/co_3' });
    const res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
    expect(res.status).toBe(200);
  });

  it('502 when Polar fails (details only in logs)', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      polarReply = () => jsonReply({ detail: [{ msg: 'secret internal detail' }] }, 422);
      let res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
      expect(res.status).toBe(502);
      const err = await errorOf(res);
      expect(err.message).toMatch(/payment provider/);
      expect(err.message).not.toMatch(/secret internal detail/);

      polarReply = () => jsonReply({ id: 'co_no_url' });
      res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
      expect(res.status).toBe(502);

      polarReply = () => {
        throw new TypeError('network down');
      };
      res = await call(env, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
      expect(res.status).toBe(502);
      expect(logs).toHaveBeenCalled();
    } finally {
      logs.mockRestore();
    }
  });

  it('uses the production API when POLAR_SERVER=production', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    polarReply = () => jsonReply({ url: 'https://polar.sh/checkout/co_9' });
    const prod = { ...env, POLAR_SERVER: 'production' };
    const res = await call(prod, 'POST', '/api/billing/checkout', { cookie, json: { plan: 'advanced' } });
    expect(res.status).toBe(200);
    expect(polarCalls[0].url).toBe('https://api.polar.sh/v1/checkouts/');
  });
});

// ───────────────────────── POST /api/billing/portal ─────────────────────────

describe('POST /api/billing/portal', () => {
  it('404 when the org has no Polar customer or subscription yet', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com');
    const res = await call(env, 'POST', '/api/billing/portal', { cookie });
    expect(res.status).toBe(404);
    expect((await errorOf(res)).message).toMatch(/Choose a plan first/);
    expect(polarCalls).toHaveLength(0);
  });

  it('opens a customer session with the stored Polar customer id', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    await env.DB.prepare("UPDATE orgs SET polar_customer_id = 'cus_42' WHERE id = ?").bind(orgId).run();
    polarReply = () =>
      jsonReply({ token: 'polar_cst_x', customer_portal_url: 'https://sandbox.polar.sh/portal?token=x' }, 201);
    const res = await call(env, 'POST', '/api/billing/portal', { cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://sandbox.polar.sh/portal?token=x' });
    expect(polarCalls[0].url).toBe('https://sandbox-api.polar.sh/v1/customer-sessions/');
    expect(polarCalls[0].body).toEqual({ customer_id: 'cus_42' });
  });

  it('BILL-1: uses the Polar customer recorded on the org’s subscriptions before the external id', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    await env.DB.prepare("UPDATE subscriptions SET polar_customer_id = 'cus_shared' WHERE org_id = ?").bind(orgId).run();
    polarReply = () => jsonReply({ customer_portal_url: 'https://sandbox.polar.sh/portal?token=z' });
    const res = await call(env, 'POST', '/api/billing/portal', { cookie });
    expect(res.status).toBe(200);
    expect(polarCalls[0].body).toEqual({ customer_id: 'cus_shared' });
  });

  it('falls back to the org id as external customer id when only a subscription row exists', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    polarReply = () => jsonReply({ customer_portal_url: 'https://sandbox.polar.sh/portal?token=y' });
    const res = await call(env, 'POST', '/api/billing/portal', { cookie });
    expect(res.status).toBe(200);
    expect(polarCalls[0].body).toEqual({ external_customer_id: orgId });
  });

  it('403 below admin, 503 without Polar, 502 when Polar fails', async () => {
    const { cookie, orgId } = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const editor = await loginAs(env, 'editor@example.com', { orgId, role: 'editor' });
    expect((await call(env, 'POST', '/api/billing/portal', { cookie: editor.cookie, orgId })).status).toBe(403);
    expect((await call(bare, 'POST', '/api/billing/portal', { cookie })).status).toBe(503);

    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      polarReply = () => jsonReply({ detail: 'Not found' }, 404);
      const res = await call(env, 'POST', '/api/billing/portal', { cookie });
      expect(res.status).toBe(502);
    } finally {
      logs.mockRestore();
    }
  });

  it('never lets one org open another org’s portal (X-Org-Id must be a membership)', async () => {
    const a = await loginAs(env, 'a@example.com', { plan: 'advanced' });
    const b = await loginAs(env, 'b@example.com', { plan: 'advanced' });
    const res = await call(env, 'POST', '/api/billing/portal', { cookie: a.cookie, orgId: b.orgId });
    expect(res.status).toBe(403);
    expect(polarCalls).toHaveLength(0);
  });
});
