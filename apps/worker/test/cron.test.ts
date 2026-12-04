import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codeFileKeys,
  purgeOldScans,
  runCron,
  SCAN_DELETE_CHUNK,
  scanRetentionCutoff,
} from '../src/cron';
import { devOutbox } from '../src/lib/email';
import { DAY } from '../src/lib/time';
import { createTestEnv, getOrg, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  devOutbox.splice(0);
  await env.FILES.list().then((l) => Promise.all(l.objects.map((o) => env.FILES.delete(o.key))));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** `to` of a devOutbox message as an array (sendEmail stores a single recipient as a string). */
const toList = (m: { to: string | string[] }) => [m.to].flat();

const quiet = () => vi.spyOn(console, 'log').mockImplementation(() => undefined);

async function setTrial(orgId: string, trialEndsAt: number, sent = 0) {
  await env.DB.prepare('UPDATE orgs SET trial_ends_at = ?, trial_reminder_sent = ? WHERE id = ?')
    .bind(trialEndsAt, sent, orgId)
    .run();
}

// ───────────────────────── trial reminders ─────────────────────────

describe('trial reminders', () => {
  it('"ends soon" goes to owners only, once', async () => {
    quiet();
    const now = Date.now();
    const owner = await loginAs(env, 'owner@example.com', { orgName: 'Café Aurora' });
    await loginAs(env, 'admin@example.com', { orgId: owner.orgId, role: 'admin' });
    await loginAs(env, 'editor@example.com', { orgId: owner.orgId, role: 'editor' });
    await setTrial(owner.orgId, now + 1.5 * DAY);
    // not yet due: 5 days left
    const later = await loginAs(env, 'later@example.com');
    await setTrial(later.orgId, now + 5 * DAY);

    const first = await runCron(env, now);
    expect(first.trialEndingSent).toBe(1);
    expect(devOutbox).toHaveLength(1);
    expect(toList(devOutbox[0])).toEqual(['owner@example.com']);
    expect(devOutbox[0].idempotencyKey).toBe(`trial-ending-${owner.orgId}`);
    expect(devOutbox[0].subject).toMatch(/ends in 2 days/);
    expect(devOutbox[0].html).toContain('Café Aurora');
    expect(devOutbox[0].text).toContain('http://localhost:4321/app/billing');
    expect((await getOrg(env, owner.orgId))!.trial_reminder_sent).toBe(1);

    const second = await runCron(env, now + 60_000);
    expect(second.trialEndingSent).toBe(0);
    expect(devOutbox).toHaveLength(1);
  });

  it('the end of a trial is announced once by the "plan ended" expiry email (no separate trial-ended email)', async () => {
    quiet();
    const now = Date.now();
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    await setTrial(a.orgId, now - DAY, 0);
    await setTrial(b.orgId, now - 2 * DAY, 1); // already got "ends in 2 days"

    const r = await runCron(env, now);
    expect(r.trialEndingSent).toBe(0);
    expect(r.expiryRecorded).toBe(2);
    expect(r.planEndedSent).toBe(2);
    expect(devOutbox.flatMap(toList).sort()).toEqual(['a@example.com', 'b@example.com']);
    expect(devOutbox.every((m) => m.subject === 'Your QRForge plan has ended')).toBe(true);
    expect((await getOrg(env, a.orgId))!.expired_at).toBe(now - DAY);
    expect((await getOrg(env, b.orgId))!.expiry_notice).toBe(1);

    expect((await runCron(env, now + 1000)).planEndedSent).toBe(0);
    expect(devOutbox).toHaveLength(2);
  });

  it('skips orgs with an active subscription, a plan override or a paid-up canceled subscription', async () => {
    quiet();
    const now = Date.now();
    const subscribed = await loginAs(env, 'paid@example.com', { plan: 'starter' });
    const overridden = await loginAs(env, 'vip@example.com', { planOverride: 'professional' });
    const canceled = await loginAs(env, 'leaving@example.com', { plan: 'advanced' });
    await env.DB.prepare("UPDATE subscriptions SET status = 'canceled', current_period_end = ? WHERE org_id = ?")
      .bind(now + 3 * DAY, canceled.orgId)
      .run();
    const lapsed = await loginAs(env, 'lapsed@example.com', { plan: 'advanced' });
    await env.DB.prepare("UPDATE subscriptions SET status = 'revoked' WHERE org_id = ?").bind(lapsed.orgId).run();
    for (const o of [subscribed, overridden, canceled, lapsed]) await setTrial(o.orgId, now + DAY);

    const r = await runCron(env, now);
    // only the org whose subscription was revoked is back on its (ending) trial
    expect(r.trialEndingSent).toBe(1);
    expect(devOutbox.map(toList)).toEqual([['lapsed@example.com']]);
  });

  it('releases the claim when sending fails so the next run retries', async () => {
    quiet();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const now = Date.now();
    const { orgId } = await loginAs(env, 'owner@example.com');
    await setTrial(orgId, now + DAY);

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.resend.com/')) return new Response('{"message":"down"}', { status: 500 });
      return realFetch(input, init);
    });
    const failing = await runCron({ ...env, RESEND_API_KEY: 're_test_key' }, now);
    expect(failing.trialEndingSent).toBe(0);
    expect(failing.emailFailures).toBe(1);
    expect((await getOrg(env, orgId))!.trial_reminder_sent).toBe(0);
    vi.unstubAllGlobals();

    const retry = await runCron(env, now + 1000);
    expect(retry.trialEndingSent).toBe(1);
    expect(devOutbox).toHaveLength(1);
  });
});

// ───────────────────────── trash purge ─────────────────────────

describe('trash purge', () => {
  it('extracts only file keys owned by the code’s org', () => {
    const keys = codeFileKeys({
      org_id: 'org1',
      type: 'mp3',
      content: JSON.stringify({ fileKey: 'o/org1/a.mp3', coverKey: 'o/org2/stolen.png', title: 't' }),
      design: JSON.stringify({ logo: { key: 'o/org1/logo.png', size: 0.2, excavate: true } }),
    });
    expect(keys.sort()).toEqual(['o/org1/a.mp3', 'o/org1/logo.png']);
    expect(codeFileKeys({ org_id: 'org1', type: 'pdf', content: 'not json', design: '{}' })).toEqual([]);
  });

  it('purges codes trashed > 30 days ago, their feedback and unreferenced files', async () => {
    quiet();
    const now = Date.now();
    const { orgId } = await loginAs(env, 'owner@example.com');
    const other = await loginAs(env, 'other@example.com');
    const k = (name: string, org = orgId) => `o/${org}/${name}`;
    for (const key of [k('old.pdf'), k('logo_1.png'), k('shared.pdf'), k('recent.pdf'), k('brand.png'), k('x.png', other.orgId)]) {
      await env.FILES.put(key, 'data');
    }

    const old = await insertCode(env, {
      orgId,
      type: 'pdf',
      name: 'Old brochure',
      content: { fileKey: k('old.pdf'), fileName: 'old.pdf' },
      design: { logo: { key: k('logo_1.png'), size: 0.2, excavate: true } },
      deletedAt: now - 31 * DAY,
    });
    const oldShared = await insertCode(env, {
      orgId,
      type: 'images',
      content: { title: 'Gallery', imageKeys: [k('shared.pdf'), k('brand.png'), k('x.png', other.orgId)] },
      deletedAt: now - 40 * DAY,
    });
    const recentTrash = await insertCode(env, {
      orgId,
      type: 'pdf',
      content: { fileKey: k('recent.pdf'), fileName: 'r.pdf' },
      deletedAt: now - 10 * DAY,
    });
    const active = await insertCode(env, {
      orgId,
      type: 'pdf',
      content: { fileKey: k('shared.pdf'), fileName: 'shared.pdf' },
    });
    await env.DB.prepare('UPDATE orgs SET brand_design = ? WHERE id = ?')
      .bind(JSON.stringify({ logo: { key: k('brand.png'), size: 0.2, excavate: true } }), orgId)
      .run();
    await env.DB.prepare(
      "INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES ('fb1', ?, ?, 5, ?)",
    )
      .bind(old.id, orgId, now)
      .run();

    const r = await runCron(env, now);
    expect(r.codesPurged).toBe(2);
    const ids = (await env.DB.prepare('SELECT id FROM qr_codes').all<{ id: string }>()).results.map((x) => x.id);
    expect(ids.sort()).toEqual([recentTrash.id, active.id].sort());
    expect(ids).not.toContain(oldShared.id);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM feedback').first('n')).toBe(0);

    const left = (await env.FILES.list()).objects.map((o) => o.key).sort();
    expect(left).toEqual(
      [k('shared.pdf'), k('recent.pdf'), k('brand.png'), k('x.png', other.orgId)].sort(),
    );
    expect(r.filesDeleted).toBe(2);

    // idempotent
    const again = await runCron(env, now + 1000);
    expect(again.codesPurged).toBe(0);
    expect(again.filesDeleted).toBe(0);
  });
});

// ───────────────────────── expired rows ─────────────────────────

describe('expired rows', () => {
  it('deletes expired sessions, magic-link tokens, invites (after a grace week) and old webhook ids', async () => {
    quiet();
    const now = Date.now();
    const { userId, orgId } = await loginAs(env, 'owner@example.com'); // valid session
    const db = env.DB;
    await db.batch([
      db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind('s_old', userId, now - 1, now - 40 * DAY),
      db.prepare('INSERT INTO auth_tokens (id, email, expires_at, created_at) VALUES (?, ?, ?, ?)').bind('t_old', 'a@example.com', now - 1, now - DAY),
      db.prepare('INSERT INTO auth_tokens (id, email, expires_at, created_at) VALUES (?, ?, ?, ?)').bind('t_new', 'a@example.com', now + 60_000, now),
      db.prepare("INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at) VALUES ('i_old', 'p1', ?, 'x@example.com', 'editor', ?, ?)").bind(orgId, now - 8 * DAY, now - 15 * DAY),
      db.prepare("INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at) VALUES ('i_grace', 'p2', ?, 'y@example.com', 'editor', ?, ?)").bind(orgId, now - 2 * DAY, now - 9 * DAY),
      db.prepare("INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at) VALUES ('i_live', 'p3', ?, 'z@example.com', 'viewer', ?, ?)").bind(orgId, now + 5 * DAY, now),
      db.prepare("INSERT INTO webhook_events (id, type, received_at) VALUES ('w_old', 'subscription.created', ?)").bind(now - 31 * DAY),
      db.prepare("INSERT INTO webhook_events (id, type, received_at) VALUES ('w_new', 'subscription.created', ?)").bind(now - DAY),
    ]);

    const r = await runCron(env, now);
    expect(r).toMatchObject({ sessionsDeleted: 1, authTokensDeleted: 1, invitesDeleted: 1, webhookEventsDeleted: 1 });
    const ids = async (table: string) =>
      (await db.prepare(`SELECT id FROM ${table} ORDER BY id`).all<{ id: string }>()).results.map((x) => x.id);
    expect(await ids('sessions')).toHaveLength(1);
    expect(await ids('auth_tokens')).toEqual(['t_new']);
    expect(await ids('invites')).toEqual(['i_grace', 'i_live']);
    expect(await ids('webhook_events')).toEqual(['w_new']);
    expect(r.errors).toEqual([]);
  });
});

// ───────────────────────── scan retention ─────────────────────────

describe('scan retention', () => {
  it('cutoff is the start of the UTC day 13 months back', () => {
    expect(new Date(scanRetentionCutoff(Date.UTC(2026, 8, 26, 9, 0))).toISOString()).toBe('2025-08-26T00:00:00.000Z');
    expect(new Date(scanRetentionCutoff(Date.UTC(2026, 0, 15, 9))).toISOString()).toBe('2024-12-15T00:00:00.000Z');
  });

  async function seed(orgId: string, codeId: string, timestamps: number[]) {
    const stmts = timestamps.map((ts) =>
      env.DB.prepare('INSERT INTO scans (code_id, org_id, ts, is_unique) VALUES (?, ?, ?, 1)').bind(codeId, orgId, ts),
    );
    await env.DB.batch(stmts);
  }

  it('deletes scans older than 13 months and keeps newer ones (and out-of-order newer rows)', async () => {
    quiet();
    const now = Date.now();
    const cutoff = scanRetentionCutoff(now);
    const { orgId } = await loginAs(env, 'owner@example.com');
    const code = await insertCode(env, { orgId });
    // chronological inserts, plus a newer row sitting between old ones
    await seed(orgId, code.id, [cutoff - 90 * DAY, cutoff - 60 * DAY, now - DAY, cutoff - 1, cutoff, now]);

    const r = await runCron(env, now);
    expect(r.scansDeleted).toBe(3);
    const left = (await env.DB.prepare('SELECT ts FROM scans ORDER BY id').all<{ ts: number }>()).results.map((x) => x.ts);
    expect(left).toEqual([now - DAY, cutoff, now]);
    expect((await runCron(env, now)).scansDeleted).toBe(0);
  });

  it('deletes in chunks through the ts index and stops at the newer rows', async () => {
    const now = Date.now();
    const cutoff = scanRetentionCutoff(now);
    const { orgId } = await loginAs(env, 'owner@example.com');
    const code = await insertCode(env, { orgId });
    const oldCount = SCAN_DELETE_CHUNK * 2 + 123;
    await env.DB.prepare(
      `WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM seq WHERE i + 1 < ?1)
       INSERT INTO scans (code_id, org_id, ts, is_unique) SELECT ?2, ?3, ?4 + i, 1 FROM seq`,
    )
      .bind(oldCount, code.id, orgId, cutoff - 10 * DAY)
      .run();
    await seed(orgId, code.id, [now - 2 * DAY, now - DAY]);

    expect(await purgeOldScans(env.DB, cutoff)).toBe(oldCount);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM scans').first('n')).toBe(2);
    expect(await purgeOldScans(env.DB, cutoff)).toBe(0);
  });
});

describe('runCron', () => {
  it('logs a one-line summary and keeps going when a task fails', async () => {
    const log = quiet();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = {
      ...env,
      FILES: env.FILES,
      DB: new Proxy(env.DB, {
        get(target, prop, receiver) {
          // make the scans purge fail, everything else works
          if (prop === 'prepare') {
            return (sql: string) => {
              if (sql.startsWith('DELETE FROM scans WHERE id IN')) throw new Error('boom');
              return target.prepare(sql);
            };
          }
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      }),
    };
    const r = await runCron(broken, Date.now());
    expect(r.errors).toEqual(['purgeScans']);
    expect(err).toHaveBeenCalled();
    expect(log.mock.calls.some(([line]) => String(line).startsWith('[cron] ') && String(line).includes('errors=purgeScans'))).toBe(true);
  });
});
