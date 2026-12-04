/**
 * W-AUTH: /api/me (profile, delete account cascade, data export) and PATCH /api/org.
 */
import { DEFAULT_DESIGN } from '@qrforge/shared';
import type { DeletionPreview, Me, OrgInfo, User } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { sha256Hex } from '../src/lib/crypto';
import { DAY } from '../src/lib/time';
import type { AccountExport } from '../src/routes/me';
import { call, createTestEnv, getOrg, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type ErrorBody = { error: { code: string; message: string } };

async function countRows(table: string, where: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function r2Keys(prefix: string): Promise<string[]> {
  const list = await env.FILES.list({ prefix });
  return list.objects.map((o) => o.key);
}

/** Fills an org with one of everything. Returns ids for assertions. */
async function seedOrg(orgId: string, createdBy: string) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, 'Flyers', ?)`).bind(
      `f-${orgId}`,
      orgId,
      now,
    ),
    env.DB.prepare(
      `INSERT INTO design_templates (id, org_id, name, design, created_at) VALUES (?, ?, 'Brand', ?, ?)`,
    ).bind(`t-${orgId}`, orgId, JSON.stringify(DEFAULT_DESIGN), now),
    env.DB.prepare(
      `INSERT INTO domains (id, org_id, hostname, cf_custom_hostname_id, status, created_at, updated_at)
       VALUES (?, ?, ?, 'cf-secret-id', 'active', ?, ?)`,
    ).bind(`d-${orgId}`, orgId, `qr.${orgId.toLowerCase()}.example`, now, now),
  ]);
  const code = await insertCode(env, {
    orgId,
    createdBy,
    folderId: `f-${orgId}`,
    rules: { passwordHash: 'pbkdf2$10000$c2FsdHNhbHQ=$aGFzaGhhc2g=' },
  });
  const staticCode = await insertCode(env, { orgId, mode: 'static', createdBy });
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO scans (code_id, org_id, ts, country, device, visitor, is_unique) VALUES (?, ?, ?, 'DE', 'mobile', 'v1', 1)`,
    ).bind(code.id, orgId, now),
    env.DB.prepare(`INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, '2026-09', 1)`).bind(orgId),
    env.DB.prepare(
      `INSERT INTO feedback (id, code_id, org_id, rating, comment, created_at) VALUES (?, ?, ?, 5, 'Nice', ?)`,
    ).bind(`fb-${orgId}`, code.id, orgId, now),
    env.DB.prepare(
      `INSERT INTO invites (id, public_id, org_id, email, role, invited_by, expires_at, created_at)
       VALUES (?, ?, ?, 'pending@example.com', 'viewer', ?, ?, ?)`,
    ).bind(`invite-hash-${orgId}`, `pub-${orgId}`, orgId, createdBy, now + DAY, now),
  ]);
  await env.FILES.put(`o/${orgId}/logo.png`, new Uint8Array([1, 2, 3]));
  await env.FILES.put(`o/${orgId}/docs/menu.pdf`, new Uint8Array([4, 5, 6]));
  return { code, staticCode };
}

// ───────────────────────── GET / PATCH /me ─────────────────────────

describe('GET/PATCH /api/me', () => {
  it('GET returns user, org, role, orgs, plan and usage', async () => {
    const { cookie } = await loginAs(env, 'ann@example.com', { plan: 'advanced', orgName: 'Ann Co' });
    const res = await call(env, 'GET', '/api/me', { cookie });
    expect(res.status).toBe(200);
    const me = (await res.json()) as Me;
    expect(me.user.email).toBe('ann@example.com');
    expect(me.org.name).toBe('Ann Co');
    expect(me.role).toBe('owner');
    expect(me.plan.plan).toBe('advanced');
    expect(me.usage.seats).toBe(1);
  });

  it('PATCH updates name and marketing opt-in', async () => {
    const { cookie } = await loginAs(env, 'ann@example.com');
    const res = await call(env, 'PATCH', '/api/me', {
      cookie,
      json: { name: '  Ann Lee ', marketingOptIn: true },
    });
    expect(res.status).toBe(200);
    const user = (await res.json()) as User;
    expect(user.name).toBe('Ann Lee');
    expect(user.marketingOptIn).toBe(true);

    const off = (await (await call(env, 'PATCH', '/api/me', { cookie, json: { marketingOptIn: false } })).json()) as User;
    expect(off).toMatchObject({ name: 'Ann Lee', marketingOptIn: false });
  });

  it('PATCH validates input and requires sign-in', async () => {
    const { cookie } = await loginAs(env, 'ann@example.com');
    const bad = await call(env, 'PATCH', '/api/me', { cookie, json: { name: '   ' } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as ErrorBody).error.code).toBe('validation');
    expect((await call(env, 'PATCH', '/api/me', { json: { name: 'X' } })).status).toBe(401);
  });
});

// ───────────────────────── PATCH /org ─────────────────────────

describe('PATCH /api/org', () => {
  it('any member can set onboarding flags; they are merged', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    const a = await call(env, 'PATCH', '/api/org', {
      cookie: viewer.cookie,
      orgId: owner.orgId,
      json: { onboarding: { downloaded: true } },
    });
    expect(a.status).toBe(200);
    const b = await call(env, 'PATCH', '/api/org', {
      cookie: owner.cookie,
      json: { onboarding: { testedScan: true } },
    });
    const info = (await b.json()) as OrgInfo;
    expect(info.onboarding).toEqual({ downloaded: true, testedScan: true });
  });

  it('name and brand kit need admin+', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const editor = await loginAs(env, 'editor@example.com', { orgId: owner.orgId, role: 'editor' });
    const denied = await call(env, 'PATCH', '/api/org', {
      cookie: editor.cookie,
      orgId: owner.orgId,
      json: { name: 'Hijacked' },
    });
    expect(denied.status).toBe(403);
    expect((await getOrg(env, owner.orgId))!.name).not.toBe('Hijacked');

    const admin = await loginAs(env, 'admin@example.com', { orgId: owner.orgId, role: 'admin' });
    const brand = { ...DEFAULT_DESIGN, fg: '#1F6F50', dotStyle: 'rounded' };
    const ok = await call(env, 'PATCH', '/api/org', {
      cookie: admin.cookie,
      orgId: owner.orgId,
      json: { name: 'Acme Studio', brandDesign: brand },
    });
    expect(ok.status).toBe(200);
    const info = (await ok.json()) as OrgInfo;
    expect(info.name).toBe('Acme Studio');
    expect(info.brandDesign).toMatchObject({ fg: '#1F6F50', dotStyle: 'rounded' });

    const cleared = (await (
      await call(env, 'PATCH', '/api/org', { cookie: owner.cookie, json: { brandDesign: null } })
    ).json()) as OrgInfo;
    expect(cleared.brandDesign).toBeNull();
    expect(cleared.name).toBe('Acme Studio');
  });

  it('validates the design and the name', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const bad = await call(env, 'PATCH', '/api/org', {
      cookie: owner.cookie,
      json: { brandDesign: { ...DEFAULT_DESIGN, fg: 'red; background:url(x)' } },
    });
    expect(bad.status).toBe(400);
    expect((await call(env, 'PATCH', '/api/org', { cookie: owner.cookie, json: { name: '' } })).status).toBe(400);
  });

  it('an expired workspace cannot save a brand kit', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'expired' });
    const res = await call(env, 'PATCH', '/api/org', { cookie: owner.cookie, json: { brandDesign: DEFAULT_DESIGN } });
    expect(res.status).toBe(402);
    expect(((await res.json()) as ErrorBody).error.code).toBe('plan_expired');
  });

  it('only changes the active workspace (X-Org-Id must be a membership)', async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com', { orgName: 'B org' });
    const res = await call(env, 'PATCH', '/api/org', { cookie: a.cookie, orgId: b.orgId, json: { name: 'X' } });
    expect(res.status).toBe(403);
    expect((await getOrg(env, b.orgId))!.name).toBe('B org');
  });
});

// ───────────────────────── DELETE /me ─────────────────────────

describe('DELETE /api/me', () => {
  it('deletes the user, sole-owned workspaces with all data and files, and keeps shared workspaces', async () => {
    const me = await loginAs(env, 'leaver@example.com', { orgName: 'Mine' });
    const mine = me.orgId;
    await seedOrg(mine, me.userId);

    // B: someone else's workspace where I am an editor (and created a code)
    const other = await loginAs(env, 'other@example.com', { orgName: 'Theirs' });
    await loginAs(env, 'leaver@example.com', { orgId: other.orgId, role: 'editor' });
    const theirCode = await insertCode(env, { orgId: other.orgId, createdBy: me.userId });
    await env.FILES.put(`o/${other.orgId}/keep.png`, new Uint8Array([7]));

    // C: co-owned workspace
    const co = await loginAs(env, 'co@example.com', { orgName: 'Shared' });
    await loginAs(env, 'leaver@example.com', { orgId: co.orgId, role: 'owner' });

    // personal data elsewhere
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tickets (id, org_id, user_id, name, email, topic, message, attachment_key, created_at, updated_at)
         VALUES ('tk1', ?, ?, 'Leaver', 'leaver@example.com', 'other', 'Help', 't/tk1.png', ?, ?)`,
      ).bind(mine, me.userId, now, now),
      env.DB.prepare(
        `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('tm1', 'tk1', 'staff', 'Hi', ?)`,
      ).bind(now),
      env.DB.prepare(
        `INSERT INTO auth_tokens (id, email, expires_at, created_at) VALUES ('tok-hash', 'leaver@example.com', ?, ?)`,
      ).bind(now + DAY, now),
    ]);
    await env.FILES.put('t/tk1.png', new Uint8Array([8]));

    const res = await call(env, 'DELETE', '/api/me', { cookie: me.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.setCookies.some((c) => c.startsWith('qf_session=;') && c.includes('Max-Age=0'))).toBe(true);

    // user & sessions
    expect(await countRows('users', 'id = ?', me.userId)).toBe(0);
    expect(await countRows('sessions', 'user_id = ?', me.userId)).toBe(0);
    expect(await countRows('memberships', 'user_id = ?', me.userId)).toBe(0);
    expect(await countRows('auth_tokens', 'email = ?', 'leaver@example.com')).toBe(0);
    expect(await countRows('tickets', "id = 'tk1'")).toBe(0);
    expect(await countRows('ticket_messages', "id = 'tm1'")).toBe(0);
    expect(await r2Keys('t/')).toEqual([]);

    // sole-owned workspace: everything gone, including R2 files
    expect(await getOrg(env, mine)).toBeNull();
    for (const table of [
      'qr_codes',
      'folders',
      'design_templates',
      'domains',
      'scans',
      'usage_monthly',
      'feedback',
      'invites',
      'subscriptions',
      'memberships',
    ]) {
      expect(await countRows(table, 'org_id = ?', mine), table).toBe(0);
    }
    expect(await r2Keys(`o/${mine}/`)).toEqual([]);

    // other workspaces survive
    expect((await getOrg(env, other.orgId))!.name).toBe('Theirs');
    expect(await r2Keys(`o/${other.orgId}/`)).toEqual([`o/${other.orgId}/keep.png`]);
    const code = await env.DB.prepare('SELECT created_by FROM qr_codes WHERE id = ?')
      .bind(theirCode.id)
      .first<{ created_by: string | null }>();
    expect(code!.created_by).toBeNull();
    expect((await getOrg(env, co.orgId))!.name).toBe('Shared');
    expect(await countRows('memberships', "org_id = ? AND role = 'owner'", co.orgId)).toBe(1);

    // the old cookie no longer works
    expect((await call(env, 'GET', '/api/me', { cookie: me.cookie })).status).toBe(401);
  });

  /** Polar API double: records calls and answers `status` (+ body) for subscription endpoints. */
  function stubPolar(status = 200, body = '{"id":"sub","status":"canceled"}') {
    const realFetch = globalThis.fetch;
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith('https://sandbox-api.polar.sh/')) {
          calls.push({ method: init?.method ?? 'GET', url });
          return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
        }
        return realFetch(input, init); // Miniflare internals
      }),
    );
    return calls;
  }
  const withPolar = () => ({ ...env, POLAR_ACCESS_TOKEN: 'polar_test_token', POLAR_SERVER: 'sandbox' }) as Env;
  const subId = async (orgId: string) =>
    (await env.DB.prepare('SELECT id FROM subscriptions WHERE org_id = ?').bind(orgId).first<{ id: string }>())!.id;

  it('revokes renewing subscriptions at Polar, then deletes the workspace', async () => {
    const me = await loginAs(env, 'payer@example.com', { plan: 'starter', orgName: 'Paid' });
    await insertCode(env, { orgId: me.orgId });
    await insertCode(env, { orgId: me.orgId, deletedAt: Date.now() });
    const sub = await subId(me.orgId);
    const e = withPolar();

    const preview = (await (await call(e, 'GET', '/api/me/deletion-preview', { cookie: me.cookie })).json()) as DeletionPreview;
    expect(preview).toEqual({
      workspacesDeleted: [{ id: me.orgId, name: 'Paid', codes: 1 }],
      workspacesTransferred: [],
      subscriptionsCancelled: 1,
    });

    const calls = stubPolar();
    const res = await call(e, 'DELETE', '/api/me', { cookie: me.cookie });
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ method: 'DELETE', url: `https://sandbox-api.polar.sh/v1/subscriptions/${sub}` }]);
    expect(await getOrg(env, me.orgId)).toBeNull();
    expect(await countRows('users', 'id = ?', me.userId)).toBe(0);
  });

  it('a subscription Polar already ended counts as revoked; one cancelled at period end is not touched', async () => {
    const me = await loginAs(env, 'ended@example.com', { plan: 'advanced' });
    const e = withPolar();
    let calls = stubPolar(403, '{"error":"AlreadyCanceledSubscription","detail":"already canceled"}');
    expect((await call(e, 'DELETE', '/api/me', { cookie: me.cookie })).status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(await getOrg(env, me.orgId)).toBeNull();

    const other = await loginAs(env, 'period-end@example.com', { plan: 'advanced' });
    await env.DB.prepare('UPDATE subscriptions SET cancel_at_period_end = 1 WHERE org_id = ?').bind(other.orgId).run();
    calls = stubPolar();
    const preview = (await (await call(e, 'GET', '/api/me/deletion-preview', { cookie: other.cookie })).json()) as DeletionPreview;
    expect(preview.subscriptionsCancelled).toBe(0);
    expect((await call(e, 'DELETE', '/api/me', { cookie: other.cookie })).status).toBe(200);
    expect(calls).toHaveLength(0);
  });

  it('when Polar fails: 502, nothing is deleted, and a retry works', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const me = await loginAs(env, 'retry@example.com', { plan: 'professional' });
    const e = withPolar();
    stubPolar(500, '{"detail":"boom"}');
    const res = await call(e, 'DELETE', '/api/me', { cookie: me.cookie });
    expect(res.status).toBe(502);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.message).toMatch(/nothing was deleted/);
    expect(body.error.message).not.toMatch(/boom|500|polar/i);
    expect(await countRows('users', 'id = ?', me.userId)).toBe(1);
    expect(await getOrg(env, me.orgId)).not.toBeNull();
    expect(await countRows('subscriptions', "org_id = ? AND status = 'active'", me.orgId)).toBe(1);
    expect((await call(e, 'GET', '/api/me', { cookie: me.cookie })).status).toBe(200);

    stubPolar();
    expect((await call(e, 'DELETE', '/api/me', { cookie: me.cookie })).status).toBe(200);
    expect(await getOrg(env, me.orgId)).toBeNull();
  });

  it('without a Polar access token the workspace is still deleted', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const me = await loginAs(env, 'nopolar@example.com', { plan: 'starter' });
    const calls = stubPolar();
    expect((await call(env, 'DELETE', '/api/me', { cookie: me.cookie })).status).toBe(200);
    expect(calls).toHaveLength(0);
    expect(await getOrg(env, me.orgId)).toBeNull();
  });

  it('hands workspaces with other members to the longest-standing admin, else member', async () => {
    const me = await loginAs(env, 'founder@example.com', { plan: 'advanced', orgName: 'Team' });
    const setJoined = (orgId: string, userId: string, at: number) =>
      env.DB.prepare('UPDATE memberships SET created_at = ? WHERE org_id = ? AND user_id = ?').bind(at, orgId, userId).run();
    const t0 = Date.now() - 10 * DAY;
    await setJoined(me.orgId, me.userId, t0);
    const editor = await loginAs(env, 'early-editor@example.com', { orgId: me.orgId, role: 'editor' });
    const admin1 = await loginAs(env, 'admin-one@example.com', { orgId: me.orgId, role: 'admin' });
    const admin2 = await loginAs(env, 'admin-two@example.com', { orgId: me.orgId, role: 'admin' });
    await setJoined(me.orgId, editor.userId, t0 + DAY);
    await setJoined(me.orgId, admin2.userId, t0 + 2 * DAY);
    await setJoined(me.orgId, admin1.userId, t0 + 3 * DAY);
    const code = await insertCode(env, { orgId: me.orgId, createdBy: me.userId });

    // A second workspace with only a viewer besides me.
    const small = await loginAs(env, 'founder@example.com', { orgName: 'Small' });
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: small.orgId, role: 'viewer' });

    const calls = stubPolar();
    const e = withPolar();
    const preview = (await (await call(e, 'GET', '/api/me/deletion-preview', { cookie: me.cookie })).json()) as DeletionPreview;
    expect(preview.workspacesDeleted).toEqual([]);
    expect(preview.subscriptionsCancelled).toBe(0);
    // both still have a plan (Team: a subscription, Small: its trial), so nothing about their data changes
    const live = { planEnded: false, dataKeptUntil: null, dataDeletionAt: null };
    expect(preview.workspacesTransferred.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { id: small.orgId, name: 'Small', newOwnerEmail: 'viewer@example.com', ...live },
      { id: me.orgId, name: 'Team', newOwnerEmail: 'admin-two@example.com', ...live },
    ]);

    const res = await call(e, 'DELETE', '/api/me', { cookie: me.cookie });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(0); // the team keeps its subscription

    const roles = async (orgId: string) =>
      (
        await env.DB.prepare(
          'SELECT u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY u.email',
        )
          .bind(orgId)
          .all<{ email: string; role: string }>()
      ).results;
    expect(await roles(me.orgId)).toEqual([
      { email: 'admin-one@example.com', role: 'admin' },
      { email: 'admin-two@example.com', role: 'owner' },
      { email: 'early-editor@example.com', role: 'editor' },
    ]);
    expect(await roles(small.orgId)).toEqual([{ email: 'viewer@example.com', role: 'owner' }]);
    expect(await countRows('subscriptions', "org_id = ? AND status = 'active'", me.orgId)).toBe(1);
    expect(await countRows('qr_codes', 'id = ? AND created_by IS NULL', code.id)).toBe(1);
    expect((await call(env, 'GET', '/api/me', { cookie: viewer.cookie, orgId: small.orgId })).status).toBe(200);
    const newOwnerMe = (await (await call(env, 'GET', '/api/me', { cookie: admin2.cookie, orgId: me.orgId })).json()) as Me;
    expect(newOwnerMe.role).toBe('owner');
  });

  it('requires sign-in', async () => {
    expect((await call(env, 'GET', '/api/me/deletion-preview')).status).toBe(401);
    expect((await call(env, 'DELETE', '/api/me')).status).toBe(401);
  });
});

// ───────────────────────── GET /me/export ─────────────────────────

describe('GET /api/me/export', () => {
  it('exports the user, memberships and managed workspaces as an attachment, without secrets', async () => {
    const me = await loginAs(env, 'exporter@example.com', { plan: 'advanced', orgName: 'Export Co' });
    await env.DB.prepare('UPDATE users SET google_sub = ? WHERE id = ?').bind('g-secret-sub', me.userId).run();
    await env.DB.prepare('UPDATE subscriptions SET polar_customer_id = ?, polar_product_id = ? WHERE org_id = ?')
      .bind('polar_cus_secret', 'polar_prod_secret', me.orgId)
      .run();
    await env.DB.prepare('UPDATE orgs SET polar_customer_id = ? WHERE id = ?').bind('polar_cus_secret', me.orgId).run();
    await seedOrg(me.orgId, me.userId);
    const member = await loginAs(env, 'boss@example.com', { orgName: 'Boss Co' });
    await loginAs(env, 'exporter@example.com', { orgId: member.orgId, role: 'viewer' });
    await insertCode(env, { orgId: member.orgId, name: 'Not mine to export' });
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tickets (id, user_id, name, email, topic, message, created_at, updated_at)
         VALUES ('tk-exp', ?, 'Ex', 'exporter@example.com', 'billing', 'Invoice please', ?, ?)`,
      ).bind(me.userId, now, now),
      env.DB.prepare(
        `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('tm-exp', 'tk-exp', 'staff', 'Sent', ?)`,
      ).bind(now),
      env.DB.prepare(
        `INSERT INTO auth_tokens (id, email, expires_at, created_at) VALUES ('magic-token-hash', 'exporter@example.com', ?, ?)`,
      ).bind(now + DAY, now),
    ]);

    const res = await call(env, 'GET', '/api/me/export', { cookie: me.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; filename="qrforge-export-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const raw = await res.text();
    const data = JSON.parse(raw) as AccountExport;

    expect(data.user.email).toBe('exporter@example.com');
    expect(data.user.googleLinked).toBe(true);
    expect(data.memberships.map((m) => [m.orgName, m.role])).toEqual([
      ['Export Co', 'owner'],
      ['Boss Co', 'viewer'],
    ]);
    // owner or admin → the workspace's data; a viewer membership ("Boss Co") is only listed above
    expect(data.workspaces.map((w) => [w.name, w.role])).toEqual([['Export Co', 'owner']]);
    const org = data.workspaces[0];
    expect(data.about).toMatch(/owner or admin/);
    expect(org.codes).toHaveLength(2);
    const dynamic = org.codes.find((c) => c.mode === 'dynamic')!;
    expect(dynamic.rules).toMatchObject({ hasPassword: true });
    expect(dynamic.content).toEqual({ url: 'https://example.com' });
    expect(org.folders).toHaveLength(1);
    expect(org.templates).toHaveLength(1);
    expect(org.domains).toHaveLength(1);
    expect(org.subscriptions).toEqual([expect.objectContaining({ plan: 'advanced', status: 'active' })]);
    expect(org.invites).toEqual([expect.objectContaining({ email: 'pending@example.com', role: 'viewer' })]);
    expect(org.members.map((m) => m.email)).toEqual(['exporter@example.com']);
    expect(data.tickets).toEqual([
      expect.objectContaining({ id: 'tk-exp', message: 'Invoice please', messages: [expect.objectContaining({ body: 'Sent' })] }),
    ]);

    // secrets never leave the database
    const sessionHash = await sha256Hex(me.token);
    for (const secret of [
      me.token,
      sessionHash,
      'magic-token-hash',
      `invite-hash-${me.orgId}`,
      'pbkdf2$',
      'passwordHash',
      'g-secret-sub',
      'cf-secret-id',
      'polar_cus_secret',
      'polar_prod_secret',
      'Not mine to export',
    ]) {
      expect(raw, secret).not.toContain(secret);
    }
  });

  it('requires sign-in', async () => {
    expect((await call(env, 'GET', '/api/me/export')).status).toBe(401);
  });
});
