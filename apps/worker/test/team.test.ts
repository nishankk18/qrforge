/**
 * W-AUTH: team listing, invites (seat limits incl. pending invites), invite acceptance and role rules.
 */
import type { CreateInviteResponse, TeamMember, TeamResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/lib/crypto';
import type { InviteRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { DAY } from '../src/lib/time';
import { TRIAL_INVITES_PER_DAY } from '../src/routes/team';
import { call, createTestEnv, getOrg, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  devOutbox.length = 0;
});

type ErrorBody = { error: { code: string; message: string; limit?: string } };

function invite(who: LoginResult, email: string, role = 'editor') {
  return call(env, 'POST', '/api/team/invites', { cookie: who.cookie, orgId: who.orgId, json: { email, role } });
}

async function inviteToken(who: LoginResult, email: string, role = 'editor'): Promise<string> {
  const res = await invite(who, email, role);
  expect(res.status).toBe(201);
  const body = (await res.json()) as CreateInviteResponse;
  return new URL(body.devLink!).searchParams.get('token')!;
}

function accept(who: LoginResult, token: string) {
  return call(env, 'POST', '/api/invites/accept', { cookie: who.cookie, json: { token } });
}

function setRole(who: LoginResult, userId: string, role: string) {
  return call(env, 'PATCH', `/api/team/members/${userId}`, { cookie: who.cookie, orgId: who.orgId, json: { role } });
}

function remove(who: LoginResult, userId: string) {
  return call(env, 'DELETE', `/api/team/members/${userId}`, { cookie: who.cookie, orgId: who.orgId });
}

async function roleOf(orgId: string, userId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT role FROM memberships WHERE org_id = ? AND user_id = ?')
    .bind(orgId, userId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

/** Owner + extra members in one org (professional plan: 5 seats). */
async function team() {
  const owner = await loginAs(env, 'owner@example.com', { plan: 'professional', orgName: 'Acme' });
  const admin = await loginAs(env, 'admin@example.com', { orgId: owner.orgId, role: 'admin' });
  const editor = await loginAs(env, 'editor@example.com', { orgId: owner.orgId, role: 'editor' });
  const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
  return { owner, admin, editor, viewer };
}

describe('GET /api/team', () => {
  it('lists members (owners first), pending invites and seats', async () => {
    const { owner, viewer } = await team();
    await invite(owner, 'new@example.com', 'viewer');
    // an expired invite is not listed and does not count
    await env.DB.prepare(
      `INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at)
       VALUES ('h-old', 'p-old', ?, 'old@example.com', 'viewer', ?, ?)`,
    )
      .bind(owner.orgId, Date.now() - 1, Date.now() - 8 * DAY)
      .run();

    const res = await call(env, 'GET', '/api/team', { cookie: viewer.cookie, orgId: owner.orgId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as TeamResponse;
    expect(body.members.map((m) => [m.email, m.role])).toEqual([
      ['owner@example.com', 'owner'],
      ['admin@example.com', 'admin'],
      ['editor@example.com', 'editor'],
      ['viewer@example.com', 'viewer'],
    ]);
    expect(body.invites).toEqual([
      { id: expect.any(String), email: 'new@example.com', role: 'viewer', expiresAt: expect.any(Number) },
    ]);
    expect(body.seats).toEqual({ used: 5, limit: 5 });
    // no token hashes leak
    expect(JSON.stringify(body)).not.toMatch(/[0-9a-f]{64}/);
  });

  it('requires sign-in', async () => {
    expect((await call(env, 'GET', '/api/team')).status).toBe(401);
  });
});

describe('POST /api/team/invites', () => {
  it('creates an invite, stores a hashed token, emails the link and returns devLink', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced', orgName: 'Acme', name: 'Olive' });
    const res = await invite(owner, 'Friend@Example.com', 'viewer');
    expect(res.status).toBe(201);
    const body = (await res.json()) as CreateInviteResponse;
    expect(body.email).toBe('friend@example.com');
    expect(body.role).toBe('viewer');
    expect(body.expiresAt - Date.now()).toBeGreaterThan(7 * DAY - 60_000);
    const link = new URL(body.devLink!);
    expect(`${link.origin}${link.pathname}`).toBe('http://localhost:4321/app/invite');
    const token = link.searchParams.get('token')!;

    const row = await env.DB.prepare('SELECT * FROM invites WHERE public_id = ?').bind(body.id).first<InviteRow>();
    expect(row!.id).toBe(await sha256Hex(token));
    expect(row!.invited_by).toBe(owner.userId);

    expect(devOutbox).toHaveLength(1);
    expect(devOutbox[0].to).toBe('friend@example.com');
    expect(devOutbox[0].replyTo).toBe('owner@example.com');
    // The inviter is identified by their verified email (the free-text name only next to it, when it is plain).
    expect(devOutbox[0].subject).toBe('owner@example.com invited you to Acme on QRForge');
    expect(devOutbox[0].text).toContain('Olive (owner@example.com) invited you to join Acme');
    expect(devOutbox[0].text).toContain(body.devLink!);

    const org = await getOrg(env, owner.orgId);
    expect(JSON.parse(org!.onboarding)).toEqual({ invitedTeam: true });
  });

  it('never echoes URL-, domain- or phone-like workspace / inviter names into the email (SA-3)', async () => {
    const owner = await loginAs(env, 'mallory@example.com', {
      plan: 'advanced',
      orgName: 'paypal-verify.example',
      name: 'Your PayPal account is locked - call +1 800 555 0100',
    });
    const res = await invite(owner, 'victim@example.com');
    expect(res.status).toBe(201);
    const mail = devOutbox[0];
    expect(mail.subject).toBe('mallory@example.com invited you to a workspace on QRForge');
    for (const part of [mail.subject, mail.html, mail.text]) {
      expect(part).not.toContain('paypal-verify.example');
      expect(part).not.toContain('PayPal');
      expect(part).not.toContain('555 0100');
    }
  });

  it('caps invitation emails per workspace per day; revoking does not reset the count (SA-3 / SA-2)', async () => {
    const owner = await loginAs(env, 'trial-owner@example.com', { plan: 'trial' });
    for (let i = 0; i < TRIAL_INVITES_PER_DAY; i++) {
      const res = await invite(owner, `p${i}@example.com`);
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as CreateInviteResponse;
      // revoke → the seat is free again, the daily count is not
      expect((await call(env, 'DELETE', `/api/team/invites/${id}`, { cookie: owner.cookie })).status).toBe(200);
    }
    const over = await invite(owner, 'one-more@example.com');
    expect(over.status).toBe(429);
    expect(devOutbox).toHaveLength(TRIAL_INVITES_PER_DAY);
  });

  it('Starter has 1 seat: the owner uses it, so inviting is a plan limit', async () => {
    const owner = await loginAs(env, 'solo@example.com', { plan: 'starter' });
    const res = await invite(owner, 'friend@example.com');
    expect(res.status).toBe(402);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('plan_limit');
    expect(body.error.limit).toBe('seats');
    expect(devOutbox).toHaveLength(0);
  });

  it('pending invites count as seats (Advanced = 2 seats)', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    expect((await invite(owner, 'one@example.com')).status).toBe(201);
    const second = await invite(owner, 'two@example.com');
    expect(second.status).toBe(402);
    expect(((await second.json()) as ErrorBody).error.limit).toBe('seats');

    // revoking frees the seat
    const list = (await (await call(env, 'GET', '/api/team', { cookie: owner.cookie })).json()) as TeamResponse;
    const del = await call(env, 'DELETE', `/api/team/invites/${list.invites[0].id}`, { cookie: owner.cookie });
    expect(del.status).toBe(200);
    expect((await invite(owner, 'two@example.com')).status).toBe(201);
  });

  it('expired workspaces cannot invite', async () => {
    const owner = await loginAs(env, 'late@example.com', { plan: 'expired' });
    const res = await invite(owner, 'friend@example.com');
    expect(res.status).toBe(402);
    expect(((await res.json()) as ErrorBody).error.code).toBe('plan_expired');
  });

  it('rejects existing members and duplicate pending invites (case-insensitive)', async () => {
    const { owner } = await team();
    const member = await invite(owner, 'EDITOR@example.com');
    expect(member.status).toBe(409);
    expect(((await member.json()) as ErrorBody).error.message).toContain('already in this workspace');

    expect((await invite(owner, 'pending@example.com')).status).toBe(201);
    const dup = await invite(owner, 'Pending@Example.com');
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as ErrorBody).error.message).toContain('pending invitation');
  });

  it('replaces an expired invite for the same address', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    await env.DB.prepare(
      `INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at)
       VALUES ('h-old', 'p-old', ?, 'again@example.com', 'viewer', ?, ?)`,
    )
      .bind(owner.orgId, Date.now() - 1, Date.now() - 8 * DAY)
      .run();
    expect((await invite(owner, 'again@example.com')).status).toBe(201);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE org_id = ?')
      .bind(owner.orgId)
      .first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('only admins and owners can invite; owner is not an invitable role', async () => {
    const { owner, admin, editor, viewer } = await team();
    expect((await invite(editor, 'x@example.com')).status).toBe(403);
    expect((await invite(viewer, 'x@example.com')).status).toBe(403);
    expect((await invite(owner, 'x@example.com', 'owner')).status).toBe(400);
    expect((await invite(admin, 'x@example.com', 'admin')).status).toBe(201);
  });

  it('validates the email', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const res = await invite(owner, 'not an email');
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/team/invites/:id', () => {
  it('revokes only invites of the active workspace', async () => {
    const a = await loginAs(env, 'a@example.com', { plan: 'advanced' });
    const b = await loginAs(env, 'b@example.com', { plan: 'advanced' });
    const created = (await (await invite(a, 'guest@example.com')).json()) as CreateInviteResponse;

    // another workspace's admin cannot revoke it (no IDOR)
    const foreign = await call(env, 'DELETE', `/api/team/invites/${created.id}`, { cookie: b.cookie });
    expect(foreign.status).toBe(404);

    const ok = await call(env, 'DELETE', `/api/team/invites/${created.id}`, { cookie: a.cookie });
    expect(ok.status).toBe(200);
    const again = await call(env, 'DELETE', `/api/team/invites/${created.id}`, { cookie: a.cookie });
    expect(again.status).toBe(404);
  });
});

describe('POST /api/invites/accept', () => {
  it('joins the workspace with the invited role; accepting twice is harmless', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const token = await inviteToken(owner, 'guest@example.com', 'viewer');
    const guest = await loginAs(env, 'guest@example.com');

    const res = await accept(guest, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ orgId: owner.orgId });
    expect(await roleOf(owner.orgId, guest.userId)).toBe('viewer');

    const twice = await accept(guest, token);
    expect(twice.status).toBe(200);
    expect(await twice.json()).toEqual({ orgId: owner.orgId });

    // the seat is now a member instead of a pending invite
    const list = (await (await call(env, 'GET', '/api/team', { cookie: owner.cookie })).json()) as TeamResponse;
    expect(list.seats.used).toBe(2);
    expect(list.invites).toHaveLength(0);
  });

  it('matches the email case-insensitively', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const token = await inviteToken(owner, 'guest@example.com');
    const guest = await loginAs(env, 'Guest@EXAMPLE.com');
    const res = await accept(guest, token);
    expect(res.status).toBe(200);
  });

  it('refuses a different account with a clear message', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced' });
    const token = await inviteToken(owner, 'guest@example.com');
    const other = await loginAs(env, 'intruder@example.com');
    const res = await accept(other, token);
    expect(res.status).toBe(403);
    const body = (await res.json()) as ErrorBody;
    expect(body.error.code).toBe('forbidden');
    expect(body.error.message).toContain('gu***@example.com');
    expect(body.error.message).toMatch(/sign in with that email/i);
    expect(await roleOf(owner.orgId, other.userId)).toBeNull();
  });

  it('rejects unknown, expired and already-used invites', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'professional' });
    const guest = await loginAs(env, 'guest@example.com');
    expect((await accept(guest, 'x'.repeat(43))).status).toBe(404);

    const token = await inviteToken(owner, 'guest@example.com');
    await env.DB.prepare('UPDATE invites SET expires_at = ?').bind(Date.now() - 1).run();
    const expired = await accept(guest, token);
    expect(expired.status).toBe(404);
    expect(((await expired.json()) as ErrorBody).error.message).toMatch(/expired/);

    // used by the invitee, who then left → cannot be reused
    await env.DB.prepare('UPDATE invites SET expires_at = ?, accepted_at = ?')
      .bind(Date.now() + DAY, Date.now())
      .run();
    const used = await accept(guest, token);
    expect(used.status).toBe(404);
    expect(((await used.json()) as ErrorBody).error.message).toMatch(/already used/);
  });

  it('requires sign-in', async () => {
    const res = await call(env, 'POST', '/api/invites/accept', { json: { token: 'x'.repeat(43) } });
    expect(res.status).toBe(401);
  });
});

describe('PATCH /api/team/members/:userId', () => {
  it('admins can change editors and viewers', async () => {
    const { owner, admin, editor } = await team();
    const res = await setRole(admin, editor.userId, 'viewer');
    expect(res.status).toBe(200);
    const body = (await res.json()) as TeamMember;
    expect(body).toMatchObject({ userId: editor.userId, email: 'editor@example.com', role: 'viewer' });
    expect(await roleOf(owner.orgId, editor.userId)).toBe('viewer');
  });

  it("admins cannot promote to owner or change an owner's role", async () => {
    const { owner, admin, editor } = await team();
    const promote = await setRole(admin, editor.userId, 'owner');
    expect(promote.status).toBe(403);
    const demote = await setRole(admin, owner.userId, 'viewer');
    expect(demote.status).toBe(403);
    expect(await roleOf(owner.orgId, owner.userId)).toBe('owner');
    expect(await roleOf(owner.orgId, editor.userId)).toBe('editor');
  });

  it('editors and viewers cannot change roles', async () => {
    const { editor, viewer } = await team();
    expect((await setRole(editor, viewer.userId, 'editor')).status).toBe(403);
    expect((await setRole(viewer, viewer.userId, 'admin')).status).toBe(403);
  });

  it('an owner making someone owner transfers ownership', async () => {
    const { owner, admin } = await team();
    const res = await setRole(owner, admin.userId, 'owner');
    expect(res.status).toBe(200);
    expect(await roleOf(owner.orgId, admin.userId)).toBe('owner');
    expect(await roleOf(owner.orgId, owner.userId)).toBe('admin');
  });

  it('the last owner cannot be demoted', async () => {
    const { owner } = await team();
    const res = await setRole(owner, owner.userId, 'admin');
    expect(res.status).toBe(409);
    expect(await roleOf(owner.orgId, owner.userId)).toBe('owner');
  });

  it('with two owners, one can step down', async () => {
    const { owner } = await team();
    const co = await loginAs(env, 'co@example.com', { orgId: owner.orgId, role: 'owner' });
    const res = await setRole(owner, co.userId, 'editor');
    expect(res.status).toBe(200);
    expect(await roleOf(owner.orgId, co.userId)).toBe('editor');
  });

  it('404 for people outside the workspace; 400 for unknown roles', async () => {
    const { owner } = await team();
    const stranger = await loginAs(env, 'stranger@example.com');
    expect((await setRole(owner, stranger.userId, 'viewer')).status).toBe(404);
    expect((await setRole(owner, 'nope', 'viewer')).status).toBe(404);
    const { editor } = { editor: await loginAs(env, 'e2@example.com', { orgId: owner.orgId, role: 'editor' }) };
    expect((await setRole(owner, editor.userId, 'superuser')).status).toBe(400);
  });
});

describe('DELETE /api/team/members/:userId', () => {
  it('admins remove members; the member loses access', async () => {
    const { owner, admin, editor } = await team();
    const res = await remove(admin, editor.userId);
    expect(res.status).toBe(200);
    expect(await roleOf(owner.orgId, editor.userId)).toBeNull();
    const after = await call(env, 'GET', '/api/team', { cookie: editor.cookie, orgId: owner.orgId });
    expect(after.status).toBe(403);
  });

  it('editors cannot remove others but can leave', async () => {
    const { owner, editor, viewer } = await team();
    expect((await remove(editor, viewer.userId)).status).toBe(403);
    expect((await remove(editor, editor.userId)).status).toBe(200);
    expect(await roleOf(owner.orgId, editor.userId)).toBeNull();
  });

  it('admins cannot remove owners; the last owner cannot leave', async () => {
    const { owner, admin } = await team();
    expect((await remove(admin, owner.userId)).status).toBe(403);
    const leave = await remove(owner, owner.userId);
    expect(leave.status).toBe(409);
    expect(((await leave.json()) as ErrorBody).error.message).toMatch(/only owner/);
    expect(await roleOf(owner.orgId, owner.userId)).toBe('owner');
  });

  it('an owner can leave when another owner remains', async () => {
    const { owner } = await team();
    const co = await loginAs(env, 'co@example.com', { orgId: owner.orgId, role: 'owner' });
    expect((await remove(owner, owner.userId)).status).toBe(200);
    expect(await roleOf(owner.orgId, co.userId)).toBe('owner');
  });

  it('404 for people outside the workspace', async () => {
    const { owner } = await team();
    const stranger = await loginAs(env, 'stranger@example.com');
    expect((await remove(owner, stranger.userId)).status).toBe(404);
  });
});
