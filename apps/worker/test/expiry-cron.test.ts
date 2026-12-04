/**
 * Expired workspaces (product rules of 2026-09-27), cron side: recording / clearing orgs.expired_at, the three expiry
 * emails (each exactly once), the retention wipe after DATA_RETENTION_AFTER_EXPIRY_DAYS (and everything it must never
 * touch), admin changes and admin stats.
 */
import { DATA_RETENTION_AFTER_EXPIRY_DAYS, dataDeletionTime, dataKeptUntilDay, startOfUtcDay } from '@qrforge/shared';
import type { AdminOrgDetail, AdminOrgsResponse, AdminStats } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCron } from '../src/cron';
import { formatEmailDate } from '../src/emails/expiry';
import type { Env } from '../src/env';
import { batch, changes, type OrgRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import {
  EXPIRY_NOTICE,
  noticeStageFor,
  pendingWipeCleanups,
  wipeExpiredOrgs,
  wipeGuard,
} from '../src/lib/expiry';
import { newId } from '../src/lib/ids';
import { orgDeletionStatements } from '../src/lib/orgs';
import { signWebhook } from '../src/lib/polar';
import { DAY, HOUR } from '../src/lib/time';
import {
  call,
  createTestEnv,
  getOrg,
  insertCode,
  loginAs,
  resetDb,
  type LoginResult,
  type TestEnv,
} from './helpers';

const SECRET = 'polar_whs_test_secret_0123456789';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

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

const RETENTION = DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY;
const toList = (m: { to: string | string[] }) => [m.to].flat();

async function setOrg(orgId: string, fields: Partial<Record<keyof OrgRow, string | number | null>>) {
  const keys = Object.keys(fields);
  await env.DB.prepare(`UPDATE orgs SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .bind(...keys.map((k) => fields[k as keyof OrgRow] ?? null), orgId)
    .run();
}

async function addSub(orgId: string, status: string, periodEnd: number | null, cancelAtPeriodEnd = 0) {
  const id = `sub_${newId(10)}`;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
     VALUES (?, ?, 'advanced', 'month', ?, ?, ?, ?, ?)`,
  )
    .bind(id, orgId, status, periodEnd, cancelAtPeriodEnd, now, now)
    .run();
  return id;
}

async function n(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function exists(orgId: string): Promise<boolean> {
  return (await getOrg(env, orgId)) !== null;
}

/** A workspace whose plan ended long ago, whose final warning was delivered 20 days ago: its data is due for deletion. */
async function dueWorkspace(
  email: string,
  now: number,
  over: Partial<Record<keyof OrgRow, string | number | null>> = {},
) {
  const auth = await loginAs(env, email, { plan: 'expired' });
  await setOrg(auth.orgId, {
    trial_ends_at: now - 400 * DAY,
    expired_at: now - RETENTION - 2 * DAY,
    expiry_notice: EXPIRY_NOTICE.FINAL,
    final_notice_sent_at: now - 20 * DAY,
    ...over,
  });
  return auth;
}

interface FetchCall {
  url: string;
  method: string;
}

/** Fakes Cloudflare, Polar and Resend (everything else — e.g. Miniflare — goes to the real fetch). */
function stubExternal(opts: { cf?: number; polar?: number; resend?: number } = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.startsWith('https://api.cloudflare.com/')) {
      calls.push({ url, method });
      const status = opts.cf ?? 200;
      return Response.json(
        status < 300 ? { success: true, result: { id: 'x' } } : { success: false, errors: [] },
        {
          status,
        },
      );
    }
    if (/polar\.sh\//.test(url)) {
      calls.push({ url, method });
      const status = opts.polar ?? 204;
      // The wipe re-reads a subscription before revoking it: still unpaid at Polar.
      if (method === 'GET' && status < 300) return Response.json({ id: 'sub', status: 'unpaid' });
      return new Response(null, { status });
    }
    if (url.startsWith('https://api.resend.com/')) {
      calls.push({ url, method });
      const status = opts.resend ?? 200;
      return status < 300 ? Response.json({ id: 'em_1' }) : new Response('{"message":"down"}', { status });
    }
    return real(input, init);
  });
  return calls;
}

// ───────────────────────── 1. recording the expiry ─────────────────────────

describe('cron: orgs.expired_at', () => {
  it('records when each plan ended (trial end, period end, now, ≤ 30 days back) and never for workspaces with a plan', async () => {
    const now = Date.now();
    const trialEnded = await loginAs(env, 'trial-ended@example.com', { plan: 'expired' });
    await setOrg(trialEnded.orgId, { trial_ends_at: now - 2 * DAY });
    const subEnded = await loginAs(env, 'sub-ended@example.com', { plan: 'expired' });
    await setOrg(subEnded.orgId, { trial_ends_at: now - 100 * DAY });
    await addSub(subEnded.orgId, 'canceled', now - 3 * DAY, 1);
    const legacy = await loginAs(env, 'legacy@example.com', { plan: 'expired' });
    await setOrg(legacy.orgId, { trial_ends_at: now - 400 * DAY });
    const revoked = await loginAs(env, 'revoked@example.com', { plan: 'expired' });
    await setOrg(revoked.orgId, { trial_ends_at: now - 100 * DAY });
    await addSub(revoked.orgId, 'revoked', now + 10 * DAY);
    const unpaid = await loginAs(env, 'unpaid@example.com', { plan: 'expired' });
    await setOrg(unpaid.orgId, { trial_ends_at: now - 100 * DAY });
    await addSub(unpaid.orgId, 'unpaid', now - DAY);

    const withPlan: LoginResult[] = [];
    withPlan.push(await loginAs(env, 'override@example.com', { plan: 'expired', planOverride: 'starter' }));
    for (const status of ['active', 'trialing', 'past_due']) {
      const o = await loginAs(env, `${status}@example.com`, { plan: 'expired' });
      await addSub(o.orgId, status, now - DAY); // status wins, whatever the period says
      withPlan.push(o);
    }
    const inPeriod = await loginAs(env, 'in-period@example.com', { plan: 'expired' });
    await addSub(inPeriod.orgId, 'canceled', now + 5 * DAY, 1);
    withPlan.push(inPeriod, await loginAs(env, 'trialing-app@example.com'));

    const r = await runCron(env, now);
    expect(r.errors).toEqual([]);
    expect(r.expiryRecorded).toBe(5);
    expect((await getOrg(env, trialEnded.orgId))!.expired_at).toBe(now - 2 * DAY);
    expect((await getOrg(env, subEnded.orgId))!.expired_at).toBe(now - 3 * DAY);
    expect((await getOrg(env, legacy.orgId))!.expired_at).toBe(now - 30 * DAY);
    expect((await getOrg(env, revoked.orgId))!.expired_at).toBe(now);
    expect((await getOrg(env, unpaid.orgId))!.expired_at).toBe(now - DAY);
    for (const o of withPlan) expect((await getOrg(env, o.orgId))!.expired_at, o.orgId).toBeNull();
    // stage 1 went out with it
    expect(r.planEndedSent).toBe(5);

    // Me shows exactly the recorded date (an estimate: it was backdated), when the retention runs out a year later and
    // its UTC day, which is kept in full.
    const me = (await (await call(env, 'GET', '/api/me', { cookie: legacy.cookie })).json()) as {
      plan: { expiredAt: number; expiredAtExact: boolean; dataKeptUntil: number; dataDeletionAt: number };
    };
    expect(me.plan.expiredAt).toBe(now - 30 * DAY);
    expect(me.plan.expiredAtExact).toBe(false);
    expect(me.plan.dataKeptUntil).toBe(startOfUtcDay(dataDeletionTime(now - 30 * DAY)));
    expect(me.plan.dataDeletionAt).toBe(dataDeletionTime(now - 30 * DAY));
    expect((await getOrg(env, legacy.orgId))!.expired_at_exact).toBe(0);
    expect((await getOrg(env, trialEnded.orgId))!.expired_at_exact).toBe(1);

    // Access comes back without a webhook (e.g. data fixed by hand): the next run clears it.
    await env.DB.prepare(
      "UPDATE subscriptions SET status = 'active', current_period_end = ? WHERE org_id = ?",
    )
      .bind(now + 30 * DAY, subEnded.orgId)
      .run();
    const next = await runCron(env, now + DAY);
    expect(next.expiryCleared).toBe(1);
    expect(await getOrg(env, subEnded.orgId)).toMatchObject({ expired_at: null, expiry_notice: 0 });
    expect(next.expiryRecorded).toBe(0);
  });

  it('admin changes: giving access back resets it, taking it away records "now" (never an old trial end)', async () => {
    const staff = await loginAs(env, 'admin@example.com');
    const org = await loginAs(env, 'x@example.com', { plan: 'expired' });
    await setOrg(org.orgId, {
      trial_ends_at: Date.now() - 200 * DAY,
      expired_at: Date.now() - 200 * DAY,
      expiry_notice: 1,
    });

    let res = await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, {
      cookie: staff.cookie,
      json: { planOverride: 'starter' },
    });
    expect(res.status).toBe(200);
    expect(await getOrg(env, org.orgId)).toMatchObject({ expired_at: null, expiry_notice: 0 });

    const before = Date.now();
    res = await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, {
      cookie: staff.cookie,
      json: { planOverride: null },
    });
    const detail = (await res.json()) as AdminOrgDetail;
    const row = (await getOrg(env, org.orgId))!;
    expect(row.expired_at).toBeGreaterThanOrEqual(before);
    expect(row.expiry_notice).toBe(0);
    expect(row.expired_at_exact).toBe(1); // the admin change is the real end
    expect(detail).toMatchObject({
      plan: 'none',
      expiredAt: row.expired_at,
      expiredAtExact: true,
      dataKeptUntil: dataKeptUntilDay(row.expired_at!),
      dataDeletionAt: dataDeletionTime(row.expired_at!),
    });

    // a new trial end in the future gives access back too
    res = await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, {
      cookie: staff.cookie,
      json: { trialEndsAt: Date.now() + 5 * DAY },
    });
    expect(((await res.json()) as AdminOrgDetail).expiredAt).toBeNull();
    expect((await getOrg(env, org.orgId))!.expired_at).toBeNull();
  });
});

// ───────────────────────── 2. the three emails ─────────────────────────

describe('cron: expiry emails', () => {
  it('"plan ended", "deleted in 30 days", "deleted in 7 days": each exactly once, to owners and admins', async () => {
    const now = Date.now();
    const owner = await loginAs(env, 'owner@example.com', { plan: 'expired', orgName: 'Cafe Aurora' });
    await loginAs(env, 'boss@example.com', { orgId: owner.orgId, role: 'admin' });
    await loginAs(env, 'editor@example.com', { orgId: owner.orgId, role: 'editor' });
    await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    const ended = now - DAY;
    await setOrg(owner.orgId, { trial_ends_at: ended });
    // The last UTC day the data is kept; every email states it, and the cron's 09:00 runs count days to it.
    const lastDay = dataKeptUntilDay(ended);

    // Stage 1 when the plan has ended.
    let r = await runCron(env, now);
    expect(r).toMatchObject({
      expiryRecorded: 1,
      planEndedSent: 1,
      deletionWarningSent: 0,
      deletionFinalSent: 0,
    });
    expect(devOutbox).toHaveLength(1);
    const first = devOutbox[0];
    expect(toList(first)).toEqual(['owner@example.com', 'boss@example.com']);
    expect(first.subject).toBe('Your QRForge plan has ended');
    expect(first.text).toContain(
      'The plan for Cafe Aurora has ended, so its QR codes now show an expired page',
    );
    expect(first.text).toContain('Renew your plan to switch everything back on right away.');
    expect(first.text).toContain(
      `Your data is kept until the end of ${formatEmailDate(lastDay)} (UTC). Renew before then to keep everything.`,
    );
    expect(first.text).toContain(`http://localhost:4321/app/billing?org=${owner.orgId}`);
    expect(first.text).toContain('Static codes, like WiFi codes, keep working');
    expect(first.html).toContain(`href="http://localhost:4321/app/billing?org=${owner.orgId}"`);
    expect(first.priority).toBe('low');
    expect(await getOrg(env, owner.orgId)).toMatchObject({ expiry_notice: 1, data_kept_until: lastDay });
    expect((await runCron(env, now + HOUR)).planEndedSent).toBe(0);

    // Stage 2 at the 09:00 run 30 days before the last day kept (not the day before).
    const t2 = lastDay - 30 * DAY + 9 * HOUR;
    expect(noticeStageFor(ended, t2)).toBe(2);
    expect(noticeStageFor(ended, t2 - DAY)).toBe(1);
    expect((await runCron(env, t2 - DAY)).deletionWarningSent).toBe(0); // not yet
    r = await runCron(env, t2);
    expect(r.deletionWarningSent).toBe(1);
    const second = devOutbox[1];
    expect(second.subject).toBe('Your QRForge workspace will be deleted in 30 days');
    expect(second.text).toContain(`ended on ${formatEmailDate(ended)} (UTC)`);
    expect(second.text).toContain(`Your data is kept until the end of ${formatEmailDate(lastDay)} (UTC).`);
    expect(second.text).toContain(`http://localhost:4321/app/settings?tab=privacy&org=${owner.orgId}`);
    expect((await runCron(env, t2 + HOUR)).deletionWarningSent).toBe(0);

    // Stage 3, 7 days before.
    const t3 = lastDay - 7 * DAY + 9 * HOUR;
    r = await runCron(env, t3);
    expect(r.deletionFinalSent).toBe(1);
    expect(devOutbox[2].subject).toBe('Your QRForge workspace will be deleted in 7 days');
    expect((await runCron(env, t3 + HOUR)).deletionFinalSent).toBe(0);

    expect(devOutbox).toHaveLength(3);
    expect(new Set(devOutbox.map((m) => m.idempotencyKey)).size).toBe(3);
    expect(await getOrg(env, owner.orgId)).toMatchObject({
      expiry_notice: EXPIRY_NOTICE.FINAL,
      final_notice_sent_at: t3,
      data_kept_until: lastDay,
    });
    expect(await exists(owner.orgId)).toBe(true);

    // The last day itself is kept in full; the deletion comes with the first run after it.
    r = await runCron(env, lastDay + 9 * HOUR);
    expect(r.orgsWiped).toBe(0);
    r = await runCron(env, lastDay + DAY + 9 * HOUR);
    expect(r.orgsWiped).toBe(1);
    expect(await exists(owner.orgId)).toBe(false);
    expect(devOutbox).toHaveLength(3);
  });

  it('a late run sends only the most urgent email; a failed send is retried next run', async () => {
    const now = Date.now();
    const late = await loginAs(env, 'late@example.com', { plan: 'expired' });
    await setOrg(late.orgId, { trial_ends_at: now - 400 * DAY, expired_at: now - 360 * DAY });

    stubExternal({ resend: 500 });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = await runCron({ ...env, RESEND_API_KEY: 're_test' }, now);
    expect(failing.emailFailures).toBe(1);
    expect(failing.deletionFinalSent).toBe(0);
    expect((await getOrg(env, late.orgId))!.expiry_notice).toBe(0); // claim released
    vi.unstubAllGlobals();

    const retry = await runCron(env, now + HOUR);
    expect(retry).toMatchObject({ planEndedSent: 0, deletionWarningSent: 0, deletionFinalSent: 1 });
    expect(devOutbox).toHaveLength(1);
    // 5 days were left on schedule, but a late final warning always gives 7 full days.
    expect(devOutbox[0].subject).toBe('Your QRForge workspace will be deleted in 7 days');
    expect(await getOrg(env, late.orgId)).toMatchObject({
      expiry_notice: 3,
      data_kept_until: startOfUtcDay(now + HOUR) + 7 * DAY,
    });
  });

  it('no emails for workspaces that have a plan again or never lost it', async () => {
    const now = Date.now();
    const renewed = await loginAs(env, 'renewed@example.com', { plan: 'expired' });
    await addSub(renewed.orgId, 'active', now + 20 * DAY);
    await loginAs(env, 'paying@example.com', { plan: 'professional' });
    const r = await runCron(env, now);
    expect(r).toMatchObject({ expiryRecorded: 0, planEndedSent: 0 });
    expect(devOutbox).toHaveLength(0);
  });
});

// ───────────────────────── 3. the wipe ─────────────────────────

describe('cron: data deletion 365 days after the plan ended', () => {
  it('deletes everything of the workspace (rows, R2, custom hostname, tickets) and the people only in it', async () => {
    const now = Date.now();
    const W = await dueWorkspace('wipe-owner@example.com', now);
    const orgId = W.orgId;
    const multi = await loginAs(env, 'multi@example.com'); // own workspace X…
    await loginAs(env, 'multi@example.com', { orgId, role: 'editor' }); // …and a member of W
    const staff = await loginAs(env, 'admin@example.com', { orgId, role: 'admin' }); // staff (ADMIN_EMAILS)
    const onlyHere = await loginAs(env, 'only-here@example.com', { orgId, role: 'viewer' });

    const code = await insertCode(env, { orgId, slug: 'wipeme1', content: { url: 'https://example.com' } });
    await insertCode(env, { orgId, mode: 'static', slug: null, type: 'text', content: { text: 'hi' } });
    await insertCode(env, { orgId, deletedAt: now - DAY });
    const db = env.DB;
    await batch(db, [
      db
        .prepare('INSERT INTO scans (code_id, org_id, ts, is_unique) VALUES (?, ?, ?, 1)')
        .bind(code.id, orgId, now - 380 * DAY),
      db
        .prepare('INSERT INTO scan_daily (code_id, org_id, day, total, uniq) VALUES (?, ?, ?, 3, 2)')
        .bind(code.id, orgId, 20_000),
      db.prepare("INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, '2025-09', 3)").bind(orgId),
      db
        .prepare('INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES (?, ?, ?, 5, ?)')
        .bind(newId(), code.id, orgId, now),
      db
        .prepare('INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, ?, ?)')
        .bind(newId(), orgId, 'Menus', now),
      db
        .prepare(
          `INSERT INTO design_templates (id, org_id, name, design, created_at) VALUES (?, ?, 'Brand', '{}', ?)`,
        )
        .bind(newId(), orgId, now),
      db
        .prepare(
          `INSERT INTO domains (id, org_id, hostname, cf_custom_hostname_id, status, created_at, updated_at, verified_at)
           VALUES ('dom_w', ?, 'qr.oldcafe.test', 'cf_host_1', 'active', ?, ?, ?)`,
        )
        .bind(orgId, now - 500 * DAY, now - 500 * DAY, now - 500 * DAY),
      db
        .prepare(
          `INSERT INTO invites (id, public_id, org_id, email, role, invited_by, expires_at, created_at)
           VALUES (?, ?, ?, 'invitee@example.com', 'editor', ?, ?, ?)`,
        )
        .bind(newId(), newId(), orgId, W.userId, now + DAY, now),
      db
        .prepare(
          `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
           VALUES ('sub_old', ?, 'starter', 'month', 'canceled', ?, 1, ?, ?)`,
        )
        .bind(orgId, now - 400 * DAY, now - 500 * DAY, now - 400 * DAY),
      // tickets: the owner's (with a screenshot), the multi-member's, one from an account that no longer exists
      db
        .prepare(
          `INSERT INTO tickets (id, org_id, user_id, name, email, topic, message, attachment_key, created_at, updated_at)
           VALUES ('tk_owner', ?, ?, 'Owner', 'wipe-owner@example.com', 'billing', 'help', 't/tk_owner/a.png', ?, ?)`,
        )
        .bind(orgId, W.userId, now, now),
      db
        .prepare(
          `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('m1', 'tk_owner', 'customer', 'help', ?)`,
        )
        .bind(now),
      db
        .prepare(
          `INSERT INTO tickets (id, org_id, user_id, name, email, topic, message, created_at, updated_at)
           VALUES ('tk_multi', ?, ?, 'Multi', 'multi@example.com', 'other', 'hi', ?, ?)`,
        )
        .bind(orgId, multi.userId, now, now),
      db
        .prepare(
          `INSERT INTO tickets (id, org_id, user_id, name, email, topic, message, attachment_key, created_at, updated_at)
           VALUES ('tk_ghost', ?, 'deleted-user', 'Ghost', 'ghost@example.com', 'other', 'boo', 't/tk_ghost/b.png', ?, ?)`,
        )
        .bind(orgId, now, now),
      db
        .prepare(
          `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('m2', 'tk_ghost', 'customer', 'boo', ?)`,
        )
        .bind(now),
      db
        .prepare(
          `INSERT INTO auth_tokens (id, email, expires_at, created_at) VALUES ('tok1', 'wipe-owner@example.com', ?, ?)`,
        )
        .bind(now + HOUR, now),
    ]);
    for (const key of [
      `o/${orgId}/logo0001.png`,
      `o/${orgId}/menu0001.pdf`,
      `q/${orgId}/bad00001.pdf`,
      't/tk_owner/a.png',
      't/tk_ghost/b.png',
      `o/${multi.orgId}/keep0001.png`,
    ]) {
      await env.FILES.put(key, new Uint8Array([1, 2, 3]));
    }

    const calls = stubExternal();
    const cronEnv: Env = { ...env, CF_API_TOKEN: 'cf_token', CF_ZONE_ID: 'zone1' };
    const r = await runCron(cronEnv, now);
    expect(r.errors).toEqual([]);
    expect(r).toMatchObject({ orgsWiped: 1, usersWiped: 2, wipeSkipped: 0, wipePending: 0 });
    expect(r.wipeFilesDeleted).toBe(5); // 3 uploads/quarantined + 2 screenshots

    // workspace rows
    expect(await exists(orgId)).toBe(false);
    for (const table of [
      'qr_codes',
      'scans',
      'scan_daily',
      'usage_monthly',
      'feedback',
      'folders',
      'design_templates',
      'domains',
      'invites',
      'memberships',
      'subscriptions',
    ]) {
      expect(await n(`SELECT COUNT(*) AS n FROM ${table} WHERE org_id = ?`, orgId), table).toBe(0);
    }
    // files: the workspace's uploads, quarantined files and the deleted tickets' screenshots; the other workspace's stay
    const left = (await env.FILES.list()).objects.map((o) => o.key);
    expect(left).toEqual([`o/${multi.orgId}/keep0001.png`]);
    // Cloudflare custom hostname
    expect(calls).toContainEqual({
      url: 'https://api.cloudflare.com/client/v4/zones/zone1/custom_hostnames/cf_host_1',
      method: 'DELETE',
    });
    // people: only-in-W accounts are gone with their sessions, sign-in tokens and tickets; others stay
    expect(await n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', W.userId, onlyHere.userId)).toBe(0);
    expect(
      await n('SELECT COUNT(*) AS n FROM sessions WHERE user_id IN (?, ?)', W.userId, onlyHere.userId),
    ).toBe(0);
    expect(await n(`SELECT COUNT(*) AS n FROM auth_tokens WHERE email = 'wipe-owner@example.com'`)).toBe(0);
    expect(await n('SELECT COUNT(*) AS n FROM users WHERE id IN (?, ?)', multi.userId, staff.userId)).toBe(2);
    expect(await n('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', multi.userId)).toBe(1);
    expect(await n(`SELECT COUNT(*) AS n FROM tickets WHERE id IN ('tk_owner', 'tk_ghost')`)).toBe(0);
    expect(
      await n(`SELECT COUNT(*) AS n FROM ticket_messages WHERE ticket_id IN ('tk_owner', 'tk_ghost')`),
    ).toBe(0);
    const kept = await env.DB.prepare(`SELECT org_id FROM tickets WHERE id = 'tk_multi'`).first<{
      org_id: string | null;
    }>();
    expect(kept).toEqual({ org_id: null });
    // the short link is gone for good
    const scan = await call(env, 'GET', '/wipeme1', { headers: { 'User-Agent': IPHONE } });
    expect(scan.status).toBe(404);
    expect(await pendingWipeCleanups(env.DB)).toEqual([]);

    // safe to re-run
    const again = await runCron(cronEnv, now + HOUR);
    expect(again).toMatchObject({ orgsWiped: 0, usersWiped: 0, wipePending: 0 });
    expect(await exists(multi.orgId)).toBe(true);
  });

  it('waits for the final warning: no deletion before the "7 days" email was delivered, and 7 full days after it', async () => {
    const now = Date.now();
    const w = await dueWorkspace('warn-me@example.com', now, {
      expiry_notice: EXPIRY_NOTICE.WARNING,
      final_notice_sent_at: null,
    });
    let r = await runCron(env, now);
    expect(r).toMatchObject({ orgsWiped: 0, deletionFinalSent: 1 });
    expect(devOutbox[0].subject).toBe('Your QRForge workspace will be deleted in 7 days');
    expect(await exists(w.orgId)).toBe(true);
    const lastDay = startOfUtcDay(now) + 7 * DAY;
    expect(devOutbox[0].text).toContain(`Your data is kept until the end of ${formatEmailDate(lastDay)} (UTC).`);
    r = await runCron(env, now + DAY);
    expect(r.orgsWiped).toBe(0);
    r = await runCron(env, lastDay + 9 * HOUR);
    expect(r.orgsWiped).toBe(0);
    r = await runCron(env, lastDay + DAY + 9 * HOUR);
    expect(r.orgsWiped).toBe(1);
    expect(await exists(w.orgId)).toBe(false);
  });

  it('never touches a workspace with an override or an access-granting subscription (even with a stale expiry)', async () => {
    const now = Date.now();
    const cases: Record<string, LoginResult> = {};
    cases.override = await dueWorkspace('ov@example.com', now, { plan_override: 'starter' });
    for (const status of ['active', 'trialing', 'past_due']) {
      cases[status] = await dueWorkspace(`${status}@example.com`, now);
      await addSub(cases[status].orgId, status, now - DAY);
    }
    cases.canceledInPeriod = await dueWorkspace('cip@example.com', now);
    await addSub(cases.canceledInPeriod.orgId, 'canceled', now + 5 * DAY, 1);
    cases.trialRunning = await dueWorkspace('tr@example.com', now, { trial_ends_at: now + 3 * DAY });
    for (const c of Object.values(cases)) await insertCode(env, { orgId: c.orgId });

    // The wipe on its own (stale expired_at left in place on purpose): nothing qualifies.
    const direct = await wipeExpiredOrgs(env, now);
    expect(direct).toMatchObject({ orgs: 0, users: 0 });
    // Even the deleting transaction refuses them on its own (the guard re-checks inside the batch).
    for (const [name, c] of Object.entries(cases)) {
      const results = await batch(
        env.DB,
        orgDeletionStatements(env.DB, c.orgId, { guard: wipeGuard(now), deleteDanglingTickets: true }),
      );
      expect(
        results.reduce((sum, res) => sum + changes(res), 0),
        name,
      ).toBe(0);
    }
    // The cron clears their stale expiry and deletes nothing.
    const r = await runCron(env, now);
    expect(r.orgsWiped).toBe(0);
    expect(r.expiryCleared).toBe(Object.keys(cases).length);
    for (const [name, c] of Object.entries(cases)) {
      expect(await exists(c.orgId), name).toBe(true);
      expect(await n('SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ?', c.orgId), name).toBe(1);
    }
  });

  it('a workspace renewed on day 364 is kept, and its codes work with the same short links', async () => {
    const now = Date.now();
    const auth = await loginAs(env, 'day364@example.com', { plan: 'expired' });
    await setOrg(auth.orgId, {
      trial_ends_at: now - 400 * DAY,
      expired_at: now - 364 * DAY,
      expiry_notice: 3,
    });
    await insertCode(env, {
      orgId: auth.orgId,
      slug: 'day0364',
      content: { url: 'https://example.com/day364' },
    });

    const iso = (ms: number) => new Date(ms).toISOString();
    const body = JSON.stringify({
      type: 'subscription.active',
      timestamp: iso(now),
      data: {
        id: 'sub_day364',
        status: 'active',
        amount: 1999,
        currency: 'usd',
        recurring_interval: 'month',
        current_period_start: iso(now),
        current_period_end: iso(now + 30 * DAY),
        cancel_at_period_end: false,
        canceled_at: null,
        started_at: iso(now),
        ends_at: null,
        ended_at: null,
        created_at: iso(now),
        modified_at: iso(now),
        customer_id: 'cus_day364',
        product_id: 'prod_adv_m',
        metadata: { org_id: auth.orgId },
        customer: { id: 'cus_day364', external_id: auth.orgId, email: 'day364@example.com', metadata: {} },
        product: { id: 'prod_adv_m', name: 'QRForge Advanced (Monthly)', recurring_interval: 'month' },
      },
    });
    const ts = Math.floor(now / 1000);
    const hook = await call(env, 'POST', '/api/webhooks/polar', {
      body,
      headers: {
        'Content-Type': 'application/json',
        'webhook-id': 'msg_day364',
        'webhook-timestamp': String(ts),
        'webhook-signature': await signWebhook(SECRET, 'msg_day364', ts, body),
      },
    });
    expect(hook.status).toBe(200);
    expect(await getOrg(env, auth.orgId)).toMatchObject({ expired_at: null, expiry_notice: 0 });

    const r = await runCron(env, now + 2 * DAY); // past the original deletion date
    expect(r.orgsWiped).toBe(0);
    expect(await exists(auth.orgId)).toBe(true);
    const scan = await call(env, 'GET', '/day0364', { headers: { 'User-Agent': IPHONE } });
    expect(scan.status).toBe(302);
    expect(scan.headers.get('Location')).toBe('https://example.com/day364');
  });

  it('revokes a still-billing (unpaid) Polar subscription first; Polar down → retried next run', async () => {
    const now = Date.now();
    const w = await dueWorkspace('unpaid@example.com', now);
    const subId = await addSub(w.orgId, 'unpaid', now - 200 * DAY);
    const polarEnv: Env = { ...env, POLAR_ACCESS_TOKEN: 'polar_test' };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    let calls = stubExternal({ polar: 500 });
    let r = await wipeExpiredOrgs(polarEnv, now);
    expect(r).toMatchObject({ orgs: 0, skipped: 1 });
    // Polar is asked for the subscription's current state first; unreachable → nothing revoked, retried next run
    expect(calls.filter((c) => c.url.includes(subId)).map((c) => c.method)).toEqual(['GET']);
    expect(
      (
        await env.DB.prepare('SELECT status FROM subscriptions WHERE id = ?')
          .bind(subId)
          .first<{ status: string }>()
      )?.status,
    ).toBe('unpaid');
    expect(await exists(w.orgId)).toBe(true);
    vi.unstubAllGlobals();

    calls = stubExternal({ polar: 204 });
    r = await wipeExpiredOrgs(polarEnv, now + DAY);
    expect(r).toMatchObject({ orgs: 1, skipped: 0 });
    expect(calls.filter((c) => c.url.includes(subId)).map((c) => c.method)).toEqual(['GET', 'DELETE']);
    expect(await exists(w.orgId)).toBe(false);
  });

  it('clean-up outside D1 that fails is queued and finished by a later run', async () => {
    const now = Date.now();
    const w = await dueWorkspace('retry@example.com', now);
    await env.FILES.put(`o/${w.orgId}/file0001.png`, new Uint8Array([1]));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // R2 listing fails once (the Miniflare bucket is a remote proxy, so it is wrapped rather than spied on).
    const real = env.FILES;
    let failures = 1;
    const flaky = {
      list: async (options?: R2ListOptions) => {
        if (failures-- > 0) throw new Error('R2 unavailable');
        return real.list(options);
      },
      delete: (keys: string | string[]) => real.delete(keys),
      head: (key: string) => real.head(key),
      get: (key: string) => real.get(key),
      put: (...args: Parameters<R2Bucket['put']>) => real.put(...args),
    } as unknown as R2Bucket;

    let r = await wipeExpiredOrgs({ ...env, FILES: flaky }, now);
    expect(r).toMatchObject({ orgs: 1, users: 1, pending: 1 });
    expect(await exists(w.orgId)).toBe(false);
    expect(await env.FILES.head(`o/${w.orgId}/file0001.png`)).not.toBeNull();
    expect(await pendingWipeCleanups(env.DB)).toEqual([
      { orgId: w.orgId, hostnames: [], files: true, users: [], attachments: [] },
    ]);

    r = await wipeExpiredOrgs({ ...env, FILES: flaky }, now + DAY);
    expect(r).toMatchObject({ orgs: 0, files: 1, pending: 0 });
    expect(await env.FILES.head(`o/${w.orgId}/file0001.png`)).toBeNull();
    expect(await pendingWipeCleanups(env.DB)).toEqual([]);
  });

  it('a queued clean-up whose workspace still exists (interrupted run) is dropped without touching anything', async () => {
    const now = Date.now();
    const alive = await loginAs(env, 'alive@example.com', { plan: 'advanced' });
    await env.FILES.put(`o/${alive.orgId}/keep0001.png`, new Uint8Array([1]));
    await env.DB.prepare(`INSERT INTO cron_state (key, value, updated_at) VALUES ('wipe_cleanup', ?, ?)`)
      .bind(
        JSON.stringify([
          { orgId: alive.orgId, hostnames: [], files: true, users: [alive.userId], attachments: [] },
        ]),
        now,
      )
      .run();
    const r = await wipeExpiredOrgs(env, now);
    expect(r).toMatchObject({ orgs: 0, users: 0, files: 0, pending: 0 });
    expect(await env.FILES.head(`o/${alive.orgId}/keep0001.png`)).not.toBeNull();
    expect(await n('SELECT COUNT(*) AS n FROM users WHERE id = ?', alive.userId)).toBe(1);
    expect(await pendingWipeCleanups(env.DB)).toEqual([]);
  });
});

// ───────────────────────── admin ─────────────────────────

describe('admin: expired workspaces', () => {
  it('stats count expired workspaces and deletions due within 30 days; orgs show both dates', async () => {
    const now = Date.now();
    const staff = await loginAs(env, 'admin@example.com');
    const due = await loginAs(env, 'due@example.com', { plan: 'expired' });
    await setOrg(due.orgId, { expired_at: now - 340 * DAY });
    const recent = await loginAs(env, 'recent@example.com', { plan: 'expired' });
    await setOrg(recent.orgId, { expired_at: now - 10 * DAY });
    await loginAs(env, 'unrecorded@example.com', { plan: 'expired' }); // trial ended yesterday
    const stale = await loginAs(env, 'stale@example.com', { planOverride: 'starter' });
    await setOrg(stale.orgId, { expired_at: now - 360 * DAY }); // override: not expired, never due
    await loginAs(env, 'paying@example.com', { plan: 'advanced' });

    const stats = (await (
      await call(env, 'GET', '/api/admin/stats', { cookie: staff.cookie, query: { fresh: 1 } })
    ).json()) as AdminStats;
    expect(stats.expiredOrgs).toBe(3);
    expect(stats.deletionsDue30d).toBe(1);

    const list = (await (
      await call(env, 'GET', '/api/admin/orgs', { cookie: staff.cookie })
    ).json()) as AdminOrgsResponse;
    const byId = new Map(list.items.map((o) => [o.id, o]));
    expect(byId.get(due.orgId)).toMatchObject({
      plan: 'none',
      expiredAt: now - 340 * DAY,
      dataKeptUntil: startOfUtcDay(now - 340 * DAY + RETENTION),
      dataDeletionAt: now - 340 * DAY + RETENTION,
    });
    expect(byId.get(stale.orgId)).toMatchObject({ plan: 'starter', expiredAt: null, dataDeletionAt: null });

    const detail = (await (
      await call(env, 'GET', `/api/admin/orgs/${recent.orgId}`, { cookie: staff.cookie })
    ).json()) as AdminOrgDetail;
    expect(detail).toMatchObject({
      plan: 'none',
      expiredAt: now - 10 * DAY,
      dataKeptUntil: startOfUtcDay(now - 10 * DAY + RETENTION),
      dataDeletionAt: now - 10 * DAY + RETENTION,
    });
  });
});
