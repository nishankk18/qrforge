import { PLAN_EXPIRED_MESSAGE, type Me } from '@qrforge/shared/api';
import { Hono } from 'hono';
import * as z from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/env';
import { getOrgContext, requireAdmin, requireFeature, requireOrg } from '../src/lib/context';
import { errorHandler, planLimit, validate } from '../src/lib/http';
import { sha256Hex } from '../src/lib/crypto';
import { DAY } from '../src/lib/time';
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

/** Test-only app exercising the middlewares directly. */
const testApp = new Hono<AppEnv>();
testApp.onError(errorHandler);
testApp.get('/viewer', requireOrg(), (c) => {
  const { org, role, plan } = getOrgContext(c);
  return c.json({ orgId: org.id, role, plan: plan.plan, source: plan.source });
});
// Opted into the expired-workspace allowlist (like GET /api/me or /api/billing).
testApp.get('/open', requireOrg('viewer', { allowExpired: true }), (c) => {
  const { plan } = getOrgContext(c);
  return c.json({ plan: plan.plan, source: plan.source, expiredAt: plan.expiredAt });
});
testApp.post('/open-admin', requireOrg('admin', { allowExpired: true }), (c) => c.json({ ok: true }));
testApp.delete('/leave/:userId', requireOrg('viewer', { allowExpired: (c, user) => c.req.param('userId') === user.id }), (c) =>
  c.json({ ok: true }),
);
testApp.post('/editor', requireOrg('editor'), (c) => c.json({ ok: true }));
testApp.get('/admin', requireAdmin, (c) => c.json({ ok: true }));
testApp.get('/smart', requireOrg(), requireFeature('smartRedirects'), (c) => c.json({ ok: true }));
testApp.post('/validate', validate('json', z.object({ name: z.string().min(2) })), (c) =>
  c.json(c.req.valid('json')),
);
testApp.get('/limit', () => {
  throw planLimit('dynamicCodes', 'Your plan allows 2 dynamic QR codes.');
});

describe('session', () => {
  it('401 without cookie, 401 with a bogus cookie (and clears it)', async () => {
    expect((await call(env, 'GET', '/api/me')).status).toBe(401);
    const res = await call(env, 'GET', '/api/me', {
      cookie: 'qf_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    });
    expect(res.status).toBe(401);
    expect(res.setCookies.some((c) => c.startsWith('qf_session=;') && c.includes('Max-Age=0'))).toBe(true);
  });

  it('expired sessions are rejected and deleted', async () => {
    const { cookie, token } = await loginAs(env, 'old@example.com');
    const id = await sha256Hex(token);
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
      .bind(Date.now() - 1000, id)
      .run();
    expect((await call(env, 'GET', '/api/me', { cookie })).status).toBe(401);
    expect(await env.DB.prepare('SELECT id FROM sessions WHERE id = ?').bind(id).first()).toBeNull();
  });

  it('sliding refresh when fewer than 15 days are left', async () => {
    const { cookie, token } = await loginAs(env, 'slide@example.com');
    const id = await sha256Hex(token);
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
      .bind(Date.now() + 5 * DAY, id)
      .run();
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    expect(res.sessionCookie).toBe(cookie);
    const cookieHeader = res.setCookies.find((c) => c.startsWith('qf_session='))!;
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).not.toContain('Secure'); // development
    const row = await env.DB.prepare('SELECT expires_at FROM sessions WHERE id = ?')
      .bind(id)
      .first<{ expires_at: number }>();
    expect(row!.expires_at).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('no refresh when plenty of time is left', async () => {
    const { cookie } = await loginAs(env, 'fresh@example.com');
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    expect(res.setCookies).toEqual([]);
  });
});

describe('GET /api/me + requireOrg', () => {
  it('returns Me with trial plan resolution and usage', async () => {
    const { cookie, orgId, userId } = await loginAs(env, 'ann@example.com', { name: 'Ann' });
    await insertCode(env, { orgId });
    await insertCode(env, { orgId, mode: 'static', slug: null });
    await insertCode(env, { orgId, deletedAt: Date.now() }); // trashed → not counted
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    const me = await res.json<Me>();
    expect(me.user).toMatchObject({ id: userId, email: 'ann@example.com', name: 'Ann', isAdmin: false });
    expect(me.org).toMatchObject({ id: orgId, name: "Ann's workspace", brandDesign: null, onboarding: {} });
    expect(me.role).toBe('owner');
    expect(me.orgs).toEqual([{ id: orgId, name: "Ann's workspace", role: 'owner' }]);
    expect(me.plan).toMatchObject({ plan: 'advanced', source: 'trial', subscription: null });
    expect(me.plan.trialEndsAt).toBeGreaterThan(Date.now());
    expect(me.plan.limits.dynamicCodes).toBe(50);
    expect(me.usage).toEqual({ dynamicCodes: 1, staticCodes: 1, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 });
  });

  it('403 when X-Org-Id is an org the user does not belong to', async () => {
    const ann = await loginAs(env, 'ann@example.com');
    const bob = await loginAs(env, 'bob@example.com');
    const res = await call(env, 'GET', '/api/me', { cookie: ann.cookie, orgId: bob.orgId });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'forbidden' } });
  });

  it('X-Org-Id selects another membership with its role', async () => {
    const bob = await loginAs(env, 'bob@example.com');
    const ann = await loginAs(env, 'ann@example.com');
    await loginAs(env, 'ann@example.com', { orgId: bob.orgId, role: 'viewer' });
    const res = await call(env, 'GET', '/viewer', { app: testApp, cookie: ann.cookie, orgId: bob.orgId });
    expect(await res.json()).toMatchObject({ orgId: bob.orgId, role: 'viewer' });
    // without header → first membership (own org)
    const own = await call(env, 'GET', '/viewer', { app: testApp, cookie: ann.cookie });
    expect(await own.json()).toMatchObject({ orgId: ann.orgId, role: 'owner' });
  });

  it('role gate: viewer cannot use editor routes', async () => {
    const { cookie } = await loginAs(env, 'viewer@example.com', { role: 'viewer' });
    const res = await call(env, 'POST', '/editor', { app: testApp, cookie });
    expect(res.status).toBe(403);
    const editor = await loginAs(env, 'editor@example.com', { role: 'editor' });
    expect((await call(env, 'POST', '/editor', { app: testApp, cookie: editor.cookie })).status).toBe(200);
  });

  it('plan resolution: subscription, override, expired', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    expect(
      await (await call(env, 'GET', '/viewer', { app: testApp, cookie: pro.cookie })).json(),
    ).toMatchObject({
      plan: 'professional',
      source: 'subscription',
    });
    const comp = await loginAs(env, 'comp@example.com', { plan: 'expired', planOverride: 'starter' });
    expect(
      await (await call(env, 'GET', '/viewer', { app: testApp, cookie: comp.cookie })).json(),
    ).toMatchObject({
      plan: 'starter',
      source: 'override',
    });
    const gone = await loginAs(env, 'gone@example.com', { plan: 'expired' });
    expect(
      await (await call(env, 'GET', '/open', { app: testApp, cookie: gone.cookie })).json(),
    ).toMatchObject({
      plan: 'none',
      source: 'none',
    });
  });

  it('expired workspace: requireOrg locks every route unless it opted in (default-deny)', async () => {
    const gone = await loginAs(env, 'gone@example.com', { plan: 'expired' });
    const locked = await call(env, 'GET', '/viewer', { app: testApp, cookie: gone.cookie });
    expect(locked.status).toBe(402);
    expect(await locked.json()).toEqual({ error: { code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE } });
    expect((await call(env, 'POST', '/editor', { app: testApp, cookie: gone.cookie })).status).toBe(402);
    expect((await call(env, 'GET', '/open', { app: testApp, cookie: gone.cookie })).status).toBe(200);
    // the lock comes after membership (no hint about other workspaces) and before the role check
    const viewer = await loginAs(env, 'v@example.com', { orgId: gone.orgId, role: 'viewer' });
    expect((await call(env, 'POST', '/editor', { app: testApp, cookie: viewer.cookie })).status).toBe(402);
    expect((await call(env, 'POST', '/open-admin', { app: testApp, cookie: viewer.cookie })).status).toBe(403);
    const other = await loginAs(env, 'other@example.com');
    expect((await call(env, 'GET', '/viewer', { app: testApp, cookie: other.cookie, orgId: gone.orgId })).status).toBe(
      403,
    );
    // a predicate decides per request
    expect(
      (await call(env, 'DELETE', `/leave/${viewer.userId}`, { app: testApp, cookie: viewer.cookie })).status,
    ).toBe(200);
    expect((await call(env, 'DELETE', `/leave/${gone.userId}`, { app: testApp, cookie: viewer.cookie })).status).toBe(
      402,
    );
    // a workspace with a plan is never locked
    const live = await loginAs(env, 'live@example.com');
    expect((await call(env, 'GET', '/viewer', { app: testApp, cookie: live.cookie })).status).toBe(200);
  });

  it('requireFeature → 402 plan_limit / plan_expired', async () => {
    const trial = await loginAs(env, 'trial@example.com');
    const res = await call(env, 'GET', '/smart', { app: testApp, cookie: trial.cookie });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: { code: 'plan_limit', limit: 'smartRedirects' } });
    const gone = await loginAs(env, 'gone@example.com', { plan: 'expired' });
    const res2 = await call(env, 'GET', '/smart', { app: testApp, cookie: gone.cookie });
    expect(await res2.json()).toMatchObject({ error: { code: 'plan_expired' } });
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    expect((await call(env, 'GET', '/smart', { app: testApp, cookie: pro.cookie })).status).toBe(200);
  });

  it('requireAdmin honours ADMIN_EMAILS and users.is_admin', async () => {
    const listed = await loginAs(env, 'admin@example.com');
    expect((await call(env, 'GET', '/admin', { app: testApp, cookie: listed.cookie })).status).toBe(200);
    const flagged = await loginAs(env, 'staff@example.com', { isAdmin: true });
    expect((await call(env, 'GET', '/admin', { app: testApp, cookie: flagged.cookie })).status).toBe(200);
    const user = await loginAs(env, 'user@example.com');
    expect((await call(env, 'GET', '/admin', { app: testApp, cookie: user.cookie })).status).toBe(403);
    expect((await call(env, 'GET', '/admin', { app: testApp })).status).toBe(401);
  });
});

describe('http helpers', () => {
  it('validate() → 400 validation with fields', async () => {
    const res = await call(env, 'POST', '/validate', { app: testApp, json: { name: 'x' } });
    expect(res.status).toBe(400);
    const body = await res.json<{ error: { code: string; fields: Record<string, string> } }>();
    expect(body.error.code).toBe('validation');
    expect(body.error.fields.name).toBeDefined();
    const ok = await call(env, 'POST', '/validate', { app: testApp, json: { name: 'Ann' } });
    expect(await ok.json()).toEqual({ name: 'Ann' });
  });

  it('malformed JSON → 400 validation (SPEC §7 error format)', async () => {
    const res = await call(env, 'POST', '/validate', {
      app: testApp,
      body: '{oops',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: 'validation', message: expect.any(String) } });
  });

  it('auth middlewares are importable from lib/http too (SPEC §10)', async () => {
    const http = await import('../src/lib/http');
    expect(http.requireOrg).toBe(requireOrg);
    expect(http.requireAdmin).toBe(requireAdmin);
  });

  it('planLimit → 402 with limit', async () => {
    const res = await call(env, 'GET', '/limit', { app: testApp });
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({
      error: { code: 'plan_limit', message: 'Your plan allows 2 dynamic QR codes.', limit: 'dynamicCodes' },
    });
  });
});
