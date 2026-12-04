/**
 * Expired workspaces (product rules of 2026-09-27), request side: the API lock (default-deny, table-driven over every
 * registered /api route), the expired page on every public route of a dynamic code, files, renewing, and the
 * "static link codes are dynamic-only" rule.
 */
import {
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  LEGACY_STATIC_TYPE_IDS,
  PLAN_EXPIRED_MESSAGE,
  QR_TYPE_SAMPLES,
  modeProblem,
  parseContent,
} from '@qrforge/shared';
import type { BulkCreateResponse, Code, ListCodesResponse, Me } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPIRY_BACKDATE_LIMIT_DAYS } from '../src/lib/context';
import { pbkdf2Hash } from '../src/lib/crypto';
import { signWebhook } from '../src/lib/polar';
import { DAY } from '../src/lib/time';
import { invalidateOrgPlanCache } from '../src/scan/cache';
import { call, createTestEnv, insertCode, loginAs, resetDb, type CallOptions, type TestEnv } from './helpers';

const SECRET = 'polar_whs_test_secret_0123456789';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv({ POLAR_WEBHOOK_SECRET: SECRET, POLAR_PRODUCT_ADVANCED_MONTH: 'prod_adv_m' });
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  const listing = await env.FILES.list();
  await Promise.all(listing.objects.map((o) => env.FILES.delete(o.key)));
});
afterEach(() => {
  vi.restoreAllMocks();
});

let seq = 0;
const email = (prefix: string) => `${prefix}${++seq}@example.com`;

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; message: string; fields?: Record<string, string> } })
    .error;
}

/** GET (or POST with a body) on the short-link host as a phone; waits for background work. */
async function visit(path: string, opts: CallOptions = {}) {
  const res = await call(env, opts.body !== undefined ? 'POST' : 'GET', `/${path}`, {
    ...opts,
    headers: { 'User-Agent': IPHONE, ...opts.headers },
  });
  await res.flush();
  return res;
}

async function countRows(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** A Polar `subscription.active` webhook for the org (signed like Polar does). */
async function deliverActiveSubscription(orgId: string) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const payload = {
    type: 'subscription.active',
    timestamp: iso(now),
    data: {
      id: `sub_${orgId}`,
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
      customer_id: `cus_${orgId}`,
      product_id: 'prod_adv_m',
      metadata: { org_id: orgId },
      customer: { id: `cus_${orgId}`, external_id: orgId, email: 'owner@example.com', metadata: {} },
      product: { id: 'prod_adv_m', name: 'QRForge Advanced (Monthly)', recurring_interval: 'month' },
    },
  };
  const body = JSON.stringify(payload);
  const id = `msg_${orgId}_${now}`;
  const ts = Math.floor(now / 1000);
  return call(env, 'POST', '/api/webhooks/polar', {
    body,
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': String(ts),
      'webhook-signature': await signWebhook(SECRET, id, ts, body),
    },
  });
}

// ───────────────────────── the API lock (the per-route table is in expiry-routes.test.ts) ─────────────────────────

describe('expired workspace: the API is locked (default-deny)', () => {
  it('allowlisted: Me (with the expiry dates), billing, the team list and leaving', async () => {
    const owner = await loginAs(env, email('owner'), { plan: 'expired', orgName: 'Casa Verde' });
    const member = await loginAs(env, email('member'), { orgId: owner.orgId, role: 'editor' });

    const me = (await (await call(env, 'GET', '/api/me', { cookie: owner.cookie })).json()) as Me;
    expect(me.plan).toMatchObject({ plan: 'none', source: 'none' });
    // Not recorded by the cron yet: the trial end (loginAs: yesterday), and the deletion a year later.
    expect(me.plan.expiredAt).toBeGreaterThan(Date.now() - 2 * DAY);
    expect(me.plan.expiredAtExact).toBe(true); // the real trial end
    // the year runs out at dataDeletionAt; its whole UTC day (dataKeptUntil) is kept, deletion from the next day on
    expect(me.plan.dataDeletionAt).toBe(me.plan.expiredAt! + DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY);
    expect(me.plan.dataKeptUntil).toBe(Math.floor(me.plan.dataDeletionAt! / DAY) * DAY);

    const billing = await call(env, 'GET', '/api/billing', { cookie: owner.cookie });
    expect(billing.status).toBe(200);
    expect(((await billing.json()) as { plan: { plan: string } }).plan.plan).toBe('none');

    const team = await call(env, 'GET', '/api/team', { cookie: member.cookie });
    expect(team.status).toBe(200);
    // an editor can't remove the owner (locked), but can leave
    expect(
      (await call(env, 'DELETE', `/api/team/members/${owner.userId}`, { cookie: member.cookie })).status,
    ).toBe(402);
    expect(
      (await call(env, 'DELETE', `/api/team/members/${member.userId}`, { cookie: member.cookie })).status,
    ).toBe(200);
    expect(await countRows('SELECT COUNT(*) AS n FROM memberships WHERE org_id = ?', owner.orgId)).toBe(1);
  });

  it('a long-expired workspace shows the date the cron will record (backdated at most 30 days)', async () => {
    const owner = await loginAs(env, email('legacy'), { plan: 'expired' });
    await env.DB.prepare('UPDATE orgs SET trial_ends_at = ? WHERE id = ?')
      .bind(Date.now() - 400 * DAY, owner.orgId)
      .run();
    const me = (await (await call(env, 'GET', '/api/me', { cookie: owner.cookie })).json()) as Me;
    const floor = Date.now() - EXPIRY_BACKDATE_LIMIT_DAYS * DAY;
    expect(me.plan.expiredAt).toBeGreaterThanOrEqual(floor - 60_000);
    expect(me.plan.expiredAt).toBeLessThanOrEqual(floor + 60_000);
    // …and says it is only an estimate (the app and the emails then don't say "ended on <date>")
    expect(me.plan.expiredAtExact).toBe(false);
  });

  it('staff keep the admin area even when their own workspace expired', async () => {
    const staff = await loginAs(env, 'admin@example.com', { plan: 'expired' });
    expect((await call(env, 'GET', '/api/admin/stats', { cookie: staff.cookie })).status).toBe(200);
    expect((await call(env, 'GET', '/api/admin/orgs', { cookie: staff.cookie })).status).toBe(200);
    const codes = await call(env, 'GET', '/api/codes', { cookie: staff.cookie });
    expect(codes.status).toBe(402);
    expect(await errorOf(codes)).toEqual({ code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE });
  });

  it('the lock follows the active workspace (X-Org-Id)', async () => {
    const live = await loginAs(env, 'two@example.com', { plan: 'advanced' });
    const expired = await loginAs(env, 'two@example.com', { plan: 'expired', orgName: 'Old one' });
    expect((await call(env, 'GET', '/api/codes', { cookie: live.cookie, orgId: live.orgId })).status).toBe(
      200,
    );
    expect((await call(env, 'GET', '/api/codes', { cookie: live.cookie, orgId: expired.orgId })).status).toBe(
      402,
    );
  });
});

// ───────────────────────── scan path ─────────────────────────

describe('expired workspace: every dynamic code shows the expired page (410)', () => {
  async function expiredWorkspaceWithCodes() {
    const auth = await loginAs(env, email('scan'), { plan: 'expired' });
    const orgId = auth.orgId;
    const codes = {
      redirect: await insertCode(env, { orgId, slug: 'exRedir' }),
      hosted: await insertCode(env, {
        orgId,
        slug: 'exText1',
        type: 'text',
        content: { text: 'Secret menu' },
      }),
      vcard: await insertCode(env, {
        orgId,
        slug: 'exVcard',
        type: 'vcard',
        content: parseContent('vcard', QR_TYPE_SAMPLES.vcard),
      }),
      event: await insertCode(env, {
        orgId,
        slug: 'exEvent',
        type: 'event',
        content: parseContent('event', QR_TYPE_SAMPLES.event),
      }),
      feedback: await insertCode(env, {
        orgId,
        slug: 'exFeedb',
        type: 'feedback',
        content: { businessName: 'Cafe', question: 'How was it?' },
      }),
      locked: await insertCode(env, {
        orgId,
        slug: 'exPassw',
        type: 'text',
        content: { text: 'Behind a password' },
        rules: { passwordHash: await pbkdf2Hash('open-sesame') },
      }),
    };
    return { auth, codes };
  }

  function expectExpiredPage(res: Response, html: string, framed = false) {
    expect(res.status).toBe(410);
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain(framed ? 'frame-ancestors http://localhost:4321' : "frame-ancestors 'none'");
    expect(html).toContain('<title>This QR code has expired</title>');
    expect(html).toContain('<h1>This QR code has expired</h1>');
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(html).toContain('<strong>Is this your code?</strong> Renew your plan to switch it back on.');
    expect(html).toContain('href="http://localhost:4321/app/billing">Renew plan</a>');
    expect(html).not.toMatch(/Secret menu|Behind a password|Kowalski|Summer fest|How was it/);
  }

  it('redirects, hosted pages, vCard / iCalendar downloads, feedback posts, unlocks and previews', async () => {
    const { auth, codes } = await expiredWorkspaceWithCodes();

    let res = await visit('exRedir');
    expectExpiredPage(res, await res.text());
    expect(res.headers.get('Location')).toBeNull();
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');

    res = await visit('exText1');
    expectExpiredPage(res, await res.text());

    res = await visit('exVcard/contact.vcf');
    expectExpiredPage(res, await res.text());

    res = await visit('exEvent/event.ics');
    expectExpiredPage(res, await res.text());

    res = await visit('exFeedb/feedback', { body: 'rating=5&comment=Great', headers: FORM });
    expectExpiredPage(res, await res.text());
    expect(await countRows('SELECT COUNT(*) AS n FROM feedback WHERE code_id = ?', codes.feedback.id)).toBe(
      0,
    );

    res = await visit('exPassw/unlock', { body: 'password=open-sesame', headers: FORM });
    expectExpiredPage(res, await res.text());
    expect(res.headers.get('Set-Cookie')).toBeNull();

    // Members previewing from the dashboard see the same page (framable there, no bypass).
    res = await visit('exText1?preview=1', { cookie: auth.cookie });
    expectExpiredPage(res, await res.text(), true);

    // Nothing is recorded for an expired workspace.
    expect(await countRows('SELECT COUNT(*) AS n FROM scans WHERE org_id = ?', auth.orgId)).toBe(0);
    expect(
      await countRows('SELECT COALESCE(SUM(scan_count), 0) AS n FROM qr_codes WHERE org_id = ?', auth.orgId),
    ).toBe(0);
  });

  it('user-paused codes keep the paused page (also once the plan ended); blocked and unknown codes keep theirs', async () => {
    const live = await loginAs(env, email('live'), { plan: 'advanced' });
    await insertCode(env, { orgId: live.orgId, slug: 'pausedX', status: 'paused' });
    let res = await visit('pausedX');
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('The owner has turned this code off for now.');

    const expired = await loginAs(env, email('gone'), { plan: 'expired' });
    await insertCode(env, {
      orgId: expired.orgId,
      slug: 'pausedY',
      status: 'paused',
      type: 'text',
      content: { text: 'Hidden' },
    });
    res = await visit('pausedY');
    expect(res.status).toBe(503);
    let html = await res.text();
    expect(html).toContain('The owner has turned this code off for now.');
    expect(html).not.toContain('This QR code has expired');
    // no member bypass once the plan has ended, not even for a paused code
    res = await visit('pausedY?preview=1', { cookie: expired.cookie });
    expect(res.status).toBe(503);
    html = await res.text();
    expect(html).not.toContain('Hidden');
    expect(res.headers.get('Content-Security-Policy')).toContain('frame-ancestors http://localhost:4321');

    await insertCode(env, { orgId: expired.orgId, slug: 'blockdX', status: 'blocked' });
    res = await visit('blockdX');
    expect(res.status).toBe(410);
    expect(await res.text()).toContain('This page is unavailable');
    expect((await visit('NoSuchX')).status).toBe(404);
  });

  it('renewing switches every code back on with the same short link', async () => {
    const auth = await loginAs(env, email('renew'), { plan: 'expired' });
    await insertCode(env, {
      orgId: auth.orgId,
      slug: 'renew01',
      content: { url: 'https://example.com/menu' },
    });
    await env.DB.prepare('UPDATE orgs SET expired_at = ?, expiry_notice = 1 WHERE id = ?')
      .bind(Date.now() - 10 * DAY, auth.orgId)
      .run();
    expect((await visit('renew01')).status).toBe(410);
    expect((await call(env, 'GET', '/api/codes', { cookie: auth.cookie })).status).toBe(402);

    const hook = await deliverActiveSubscription(auth.orgId);
    expect(hook.status).toBe(200);

    const res = await visit('renew01');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/menu');
    const list = await call(env, 'GET', '/api/codes', { cookie: auth.cookie });
    expect(list.status).toBe(200);
    expect(((await list.json()) as ListCodesResponse).items.map((c) => c.slug)).toEqual(['renew01']);
    const org = await env.DB.prepare('SELECT expired_at, expiry_notice FROM orgs WHERE id = ?')
      .bind(auth.orgId)
      .first<{ expired_at: number | null; expiry_notice: number }>();
    expect(org).toEqual({ expired_at: null, expiry_notice: 0 });
  });
});

// ───────────────────────── files ─────────────────────────

describe('expired workspace: hosted files are not served', () => {
  it('410 before any cached copy; back after renewing', async () => {
    const auth = await loginAs(env, email('files'), { plan: 'advanced' });
    const key = `o/${auth.orgId}/menu0001.png`;
    await env.FILES.put(key, PNG, { httpMetadata: { contentType: 'image/png' } });

    const first = await call(env, 'GET', `/f/${key}`);
    expect(first.status).toBe(200);
    await first.arrayBuffer();
    await first.flush(); // the colo cache now holds the file (1 day)

    // The subscription ends; the plan cache (60 s) is dropped the way its TTL would.
    await env.DB.prepare("UPDATE subscriptions SET status = 'revoked' WHERE org_id = ?")
      .bind(auth.orgId)
      .run();
    await invalidateOrgPlanCache(env, auth.orgId);
    // R2 must not even be asked (the Miniflare bucket is a remote proxy, so it is wrapped rather than spied on).
    const r2Calls: string[] = [];
    const real = env.FILES;
    const watched = {
      get: (k: string, o?: R2GetOptions) => (r2Calls.push(`get ${k}`), real.get(k, o)),
      head: (k: string) => (r2Calls.push(`head ${k}`), real.head(k)),
    } as unknown as R2Bucket;
    const watchedEnv = { ...env, FILES: watched };
    for (const [method, headers] of [
      ['GET', {}],
      ['HEAD', {}],
      ['GET', { Range: 'bytes=0-3' }],
      ['GET', { 'If-None-Match': '"x"' }],
    ] as const) {
      const res = await call(watchedEnv, method, `/f/${key}`, { headers });
      expect(res.status, `${method} ${JSON.stringify(headers)}`).toBe(410);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      if (method === 'GET') expect(await res.text()).toContain('This file is no longer available.');
    }
    expect(r2Calls).toEqual([]);
    // (the same bucket wrapper does reach R2 for an active workspace)
    const control = await loginAs(env, email('control'), { plan: 'advanced' });
    await env.FILES.put(`o/${control.orgId}/ok000001.png`, PNG, {
      httpMetadata: { contentType: 'image/png' },
    });
    expect((await call(watchedEnv, 'HEAD', `/f/o/${control.orgId}/ok000001.png`)).status).toBe(200);
    expect(r2Calls).toEqual([`head o/${control.orgId}/ok000001.png`]);

    // Same for downloads (?dl=) and for keys of workspaces that don't exist at all.
    expect((await call(env, 'GET', `/f/${key}`, { query: { dl: 'menu.png' } })).status).toBe(410);
    expect((await call(env, 'GET', '/f/o/noSuchOrg/abc.png')).status).toBe(410);

    await env.DB.prepare("UPDATE subscriptions SET status = 'active' WHERE org_id = ?")
      .bind(auth.orgId)
      .run();
    await invalidateOrgPlanCache(env, auth.orgId);
    const back = await call(env, 'GET', `/f/${key}`);
    expect(back.status).toBe(200);
    expect(new Uint8Array(await back.arrayBuffer())).toEqual(PNG);
  });

  it('a workspace that expired while its plan was cached is cut off once the 60 s plan cache lapses', async () => {
    const auth = await loginAs(env, email('ttl'), { plan: 'advanced' });
    const key = `o/${auth.orgId}/logo0001.png`;
    await env.FILES.put(key, PNG, { httpMetadata: { contentType: 'image/png' } });
    const warm = await call(env, 'GET', `/f/${key}`);
    await warm.arrayBuffer();
    await warm.flush();
    await env.DB.prepare("UPDATE subscriptions SET status = 'revoked' WHERE org_id = ?")
      .bind(auth.orgId)
      .run();
    // within the plan TTL the cached plan still says "advanced"
    expect((await call(env, 'GET', `/f/${key}`)).status).toBe(200);
    // the plan entry expires (60 s) → the file stops, although the file cache would keep it for a day
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    try {
      expect((await call(env, 'GET', `/f/${key}`)).status).toBe(410);
    } finally {
      vi.useRealTimers();
    }
  });
});

// ───────────────────────── static link codes ─────────────────────────

describe('static link codes are dynamic-only', () => {
  it('creating a static url / email / sms / phone / location / whatsapp code is refused with fields.mode', async () => {
    const auth = await loginAs(env, email('static'));
    for (const type of LEGACY_STATIC_TYPE_IDS) {
      const res = await call(env, 'POST', '/api/codes', {
        cookie: auth.cookie,
        json: { name: `Static ${type}`, type, mode: 'static', content: QR_TYPE_SAMPLES[type] },
      });
      expect(res.status, type).toBe(400);
      const err = await errorOf(res);
      expect(err.code).toBe('validation');
      expect(err.fields?.mode).toBe(modeProblem(type, 'static'));
      expect(err.fields?.mode).toMatch(/can no longer be created/);
    }
    // the dynamic version and the types that keep a static mode still work
    for (const [type, mode] of [
      ['url', 'dynamic'],
      ['phone', 'dynamic'],
      ['wifi', 'static'],
      ['vcard', 'static'],
      ['event', 'static'],
      ['text', 'static'],
    ] as const) {
      const res = await call(env, 'POST', '/api/codes', {
        cookie: auth.cookie,
        json: { name: `${mode} ${type}`, type, mode, content: QR_TYPE_SAMPLES[type] },
      });
      expect(res.status, `${mode} ${type}`).toBe(201);
    }
    expect(await countRows('SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ?', auth.orgId)).toBe(6);
  });

  it('bulk create rejects the static link rows only', async () => {
    const auth = await loginAs(env, email('bulk'), { plan: 'advanced' });
    const res = await call(env, 'POST', '/api/codes/bulk', {
      cookie: auth.cookie,
      json: {
        rows: [
          { name: 'Old style', type: 'url', mode: 'static', content: { url: 'https://example.com' } },
          { name: 'New style', type: 'url', mode: 'dynamic', content: { url: 'https://example.com' } },
          { name: 'Call us', type: 'phone', mode: 'static', content: { number: '+1 555 010 0200' } },
        ],
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as BulkCreateResponse;
    expect(body.created.map((c) => c.name)).toEqual(['New style']);
    expect(body.errors.map((e) => e.row)).toEqual([0, 2]);
    expect(body.errors[0].fields?.mode).toBe(modeProblem('url', 'static'));
    expect(body.errors[1].message).toBe(modeProblem('phone', 'static'));
  });

  it('existing static link codes keep working: listed, opened, edited, trashed and restored — but not copied', async () => {
    const auth = await loginAs(env, email('legacyrow'));
    const row = await insertCode(env, {
      orgId: auth.orgId,
      type: 'url',
      mode: 'static',
      slug: null,
      content: { url: 'https://example.com/printed' },
      name: 'Printed flyer',
    });
    const one = await call(env, 'GET', `/api/codes/${row.id}`, { cookie: auth.cookie });
    expect(one.status).toBe(200);
    const code = (await one.json()) as Code;
    expect(code).toMatchObject({
      mode: 'static',
      type: 'url',
      shortUrl: null,
      qrPayload: 'https://example.com/printed',
    });

    const list = (await (
      await call(env, 'GET', '/api/codes', { cookie: auth.cookie })
    ).json()) as ListCodesResponse;
    expect(list.items.map((c) => c.id)).toEqual([row.id]);

    const patch = await call(env, 'PATCH', `/api/codes/${row.id}`, {
      cookie: auth.cookie,
      json: { name: 'Flyer 2024' },
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as Code).name).toBe('Flyer 2024');

    const copy = await call(env, 'POST', `/api/codes/${row.id}/duplicate`, { cookie: auth.cookie });
    expect(copy.status).toBe(400);
    expect((await errorOf(copy)).fields?.mode).toBe(modeProblem('url', 'static'));

    expect((await call(env, 'DELETE', `/api/codes/${row.id}`, { cookie: auth.cookie })).status).toBe(200);
    expect((await call(env, 'POST', `/api/codes/${row.id}/restore`, { cookie: auth.cookie })).status).toBe(
      200,
    );
    expect(await countRows('SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ?', auth.orgId)).toBe(1);
  });
});
