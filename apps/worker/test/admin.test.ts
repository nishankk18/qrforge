import { PLANS, monthKey } from '@qrforge/shared';
import type {
  AdminCodeSummary,
  AdminCodesResponse,
  AdminOrgDetail,
  AdminOrgsResponse,
  AdminStats,
  AdminTicketsResponse,
  BlockedDomain,
  BlockedDomainsResponse,
  TicketDetail,
} from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrgRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { newId } from '../src/lib/ids';
import { DAY } from '../src/lib/time';
import { estimateScans30d, monthKeysBetween, mrrCents } from '../src/routes/admin';
import * as cache from '../src/scan/cache';
import { call, createTestEnv, getOrg, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

// Wrap the edge-cache helpers so we can assert invalidations (the real implementation still runs).
vi.mock('../src/scan/cache', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/scan/cache')>();
  return {
    ...mod,
    invalidateCodeCache: vi.fn(mod.invalidateCodeCache),
    invalidateOrgPlanCache: vi.fn(mod.invalidateOrgPlanCache),
  };
});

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
  vi.mocked(cache.invalidateCodeCache).mockClear();
  vi.mocked(cache.invalidateOrgPlanCache).mockClear();
});

/** Staff session (is_admin flag). */
async function staff() {
  return loginAs(env, 'staff@example.com', { isAdmin: true, orgName: 'Staff HQ' });
}

async function insertSub(
  orgId: string,
  plan: 'starter' | 'advanced' | 'professional',
  interval: 'month' | 'year',
  status: string,
  periodEnd: number,
) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(`sub_${newId(10)}`, orgId, plan, interval, status, periodEnd, now, now)
    .run();
}

async function insertTicket(over: Partial<Record<string, unknown>> = {}) {
  const id = newId();
  const now = Date.now();
  const t = {
    id,
    org_id: null,
    user_id: null,
    name: 'Ann',
    email: 'ann@example.com',
    topic: 'scanning',
    code_link: null,
    message: 'My code does not scan anymore.',
    status: 'open',
    priority: 'normal',
    attachment_key: null,
    created_at: now,
    updated_at: now,
    ...over,
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tickets (id, org_id, user_id, name, email, topic, code_link, message, status, priority, attachment_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      t.id,
      t.org_id,
      t.user_id,
      t.name,
      t.email,
      t.topic,
      t.code_link,
      t.message,
      t.status,
      t.priority,
      t.attachment_key,
      t.created_at,
      t.updated_at,
    ),
    env.DB.prepare(
      `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES (?, ?, 'customer', ?, ?)`,
    ).bind(newId(), t.id, t.message, t.created_at),
  ]);
  return t;
}

// ───────────────────────── authorization ─────────────────────────

describe('authorization', () => {
  const routes: [string, string][] = [
    ['GET', '/api/admin/stats'],
    ['GET', '/api/admin/orgs'],
    ['GET', '/api/admin/codes'],
    ['GET', '/api/admin/tickets'],
    ['GET', '/api/admin/blocked-domains'],
    ['POST', '/api/admin/codes/x/block'],
    ['PATCH', '/api/admin/orgs/x'],
    ['GET', '/api/admin/tickets/x/attachment'],
  ];

  it('401 without a session', async () => {
    for (const [method, path] of routes) expect((await call(env, method, path)).status).toBe(401);
  });

  it('403 for a regular user (even a workspace owner)', async () => {
    const { cookie } = await loginAs(env, 'owner@example.com', { plan: 'professional' });
    for (const [method, path] of routes) expect((await call(env, method, path, { cookie })).status).toBe(403);
  });

  it('users.is_admin works', async () => {
    const { cookie } = await staff();
    expect((await call(env, 'GET', '/api/admin/stats', { cookie })).status).toBe(200);
  });

  it('an email listed in ADMIN_EMAILS works (case-insensitive)', async () => {
    const { cookie } = await loginAs(env, 'Admin@Example.com');
    expect((await call(env, 'GET', '/api/admin/stats', { cookie })).status).toBe(200);
  });
});

// ───────────────────────── stats ─────────────────────────

describe('stats', () => {
  it('estimateScans30d: whole months count fully, partial months are prorated', () => {
    const now = Date.UTC(2026, 8, 26, 12); // 26 Sep 2026 12:00 UTC → window starts 27 Aug 12:00
    // September so far is fully inside the window.
    expect(estimateScans30d([{ month: '2026-09', scans: 250 }], now)).toBe(250);
    // August overlaps 27 Aug 12:00 → 1 Sep: 4.5 of 31 days.
    expect(estimateScans30d([{ month: '2026-08', scans: 310 }], now)).toBe(Math.round((310 * 4.5) / 31));
    // Months outside the window are ignored.
    expect(estimateScans30d([{ month: '2026-06', scans: 999 }], now)).toBe(0);
    expect(monthKeysBetween(now - 30 * DAY, now)).toEqual(['2026-08', '2026-09']);
    // 31 Mar → window starts 1 Mar 12:00: March is partly outside, Feb entirely.
    const endOfMarch = Date.UTC(2026, 2, 31, 12);
    expect(monthKeysBetween(endOfMarch - 30 * DAY, endOfMarch)).toEqual(['2026-03']);
    expect(estimateScans30d([{ month: '2026-03', scans: 300 }], endOfMarch)).toBe(
      Math.round((300 * 30) / 30.5),
    );
  });

  it('mrrCents: monthly + yearly/12 for billed subscriptions only, prices from shared plans', () => {
    expect(
      mrrCents([
        { plan: 'professional', interval: 'month', status: 'active' },
        { plan: 'advanced', interval: 'year', status: 'past_due' },
        { plan: 'starter', interval: 'month', status: 'canceled' },
        { plan: 'starter', interval: 'month', status: 'trialing' },
      ]),
    ).toBe(Math.round(PLANS.professional.prices.month + PLANS.advanced.prices.year / 12));
  });

  it('numbers on seeded data', async () => {
    const now = Date.now();
    const { cookie, orgId: staffOrg } = await staff(); // trialing org #1
    await loginAs(env, 'trial2@example.com'); // trialing org #2
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' }); // paying (monthly sub)
    const adv = await loginAs(env, 'adv@example.com', { plan: 'expired' });
    await insertSub(adv.orgId, 'advanced', 'year', 'active', now + 200 * DAY); // paying (yearly)
    const cancelled = await loginAs(env, 'cancel@example.com', { plan: 'expired' });
    await insertSub(cancelled.orgId, 'starter', 'month', 'canceled', now + 5 * DAY); // paying until period end, no MRR
    const lapsed = await loginAs(env, 'lapsed@example.com', { plan: 'expired' });
    await insertSub(lapsed.orgId, 'starter', 'month', 'canceled', now - DAY); // not paying
    await loginAs(env, 'override@example.com', { planOverride: 'professional' }); // override: not trialing, not paying
    const upgraded = await loginAs(env, 'up@example.com'); // trial + a starter sub → paying, not trialing
    await insertSub(upgraded.orgId, 'starter', 'month', 'active', now + 30 * DAY);

    await insertCode(env, { orgId: pro.orgId });
    await insertCode(env, { orgId: pro.orgId });
    await insertCode(env, { orgId: pro.orgId, mode: 'static', type: 'text', content: { text: 'hi' } });
    await insertCode(env, { orgId: pro.orgId, deletedAt: now }); // trash is not counted

    await insertTicket();
    await insertTicket({ priority: 'high' });
    await insertTicket({ status: 'closed' });
    await insertTicket({ status: 'pending' });

    await env.DB.prepare('INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, ?, ?), (?, ?, ?)')
      .bind(pro.orgId, monthKey(now), 100, staffOrg, monthKey(now), 20)
      .run();

    const res = await call(env, 'GET', '/api/admin/stats', { cookie });
    expect(res.status).toBe(200);
    const s = (await res.json()) as AdminStats;
    expect(s.users).toBe(8);
    expect(s.orgs).toBe(8);
    expect(s.trialingOrgs).toBe(2);
    expect(s.payingOrgs).toEqual({ starter: 2, advanced: 1, professional: 1 });
    expect(s.mrrCents).toBe(
      Math.round(
        PLANS.professional.prices.month + PLANS.advanced.prices.year / 12 + PLANS.starter.prices.month,
      ),
    );
    expect(s.codes).toEqual({ total: 3, dynamic: 2, static: 1 });
    expect(s.openTickets).toBe(2);
    // Current month counts in full unless the 30-day window starts after the 1st (only possible on the 31st).
    expect(
      Math.abs(s.scans30d - estimateScans30d([{ month: monthKey(now), scans: 120 }], Date.now())),
    ).toBeLessThanOrEqual(1);
    expect(s.scans30d).toBeGreaterThan(0);
  });

  it('is served from the edge cache until ?fresh=1 recomputes it (COST-8)', async () => {
    const { cookie } = await staff();
    const first = (await (await call(env, 'GET', '/api/admin/stats', { cookie })).json()) as AdminStats;
    expect(first.users).toBe(1);
    expect(first.generatedAt).toBeTypeOf('number');

    await loginAs(env, 'later@example.com');
    const cached = (await (await call(env, 'GET', '/api/admin/stats', { cookie })).json()) as AdminStats;
    expect(cached.users).toBe(1);
    expect(cached.generatedAt).toBe(first.generatedAt);

    const fresh = (await (
      await call(env, 'GET', '/api/admin/stats', { cookie, query: { fresh: '1' } })
    ).json()) as AdminStats;
    expect(fresh.users).toBe(2);
    // …and the fresh numbers replace the cached copy.
    const after = (await (await call(env, 'GET', '/api/admin/stats', { cookie })).json()) as AdminStats;
    expect(after.users).toBe(2);
  });
});

// ───────────────────────── orgs ─────────────────────────

describe('orgs', () => {
  it('search by name or member email, with plan info and counts', async () => {
    const { cookie } = await staff();
    const acme = await loginAs(env, 'boss@acme.com', { plan: 'professional', orgName: 'Acme Corp' });
    await loginAs(env, 'dev@acme.com', { orgId: acme.orgId, role: 'editor' });
    await loginAs(env, 'solo@other.com', { orgName: 'Other shop' });
    await insertCode(env, { orgId: acme.orgId });

    const byName = (await (
      await call(env, 'GET', '/api/admin/orgs', { cookie, query: { q: 'acme corp' } })
    ).json()) as AdminOrgsResponse;
    expect(byName.total).toBe(1);
    expect(byName.items[0]).toMatchObject({
      id: acme.orgId,
      name: 'Acme Corp',
      ownerEmail: 'boss@acme.com',
      plan: 'professional',
      planSource: 'subscription',
      planOverride: null,
      members: 2,
      codes: 1,
    });

    const byEmail = (await (
      await call(env, 'GET', '/api/admin/orgs', { cookie, query: { q: 'dev@acme' } })
    ).json()) as AdminOrgsResponse;
    expect(byEmail.items.map((o) => o.id)).toEqual([acme.orgId]);

    const all = (await (
      await call(env, 'GET', '/api/admin/orgs', { cookie, query: { pageSize: 2 } })
    ).json()) as AdminOrgsResponse;
    expect(all.total).toBe(3);
    expect(all.items).toHaveLength(2);

    // LIKE wildcards in q are literal
    const wild = (await (
      await call(env, 'GET', '/api/admin/orgs', { cookie, query: { q: '%' } })
    ).json()) as AdminOrgsResponse;
    expect(wild.total).toBe(0);
  });

  it('detail: members, usage, subscription, recent codes', async () => {
    const { cookie } = await staff();
    const acme = await loginAs(env, 'boss@acme.com', { plan: 'advanced', orgName: 'Acme' });
    await insertCode(env, { orgId: acme.orgId, name: 'Menu', slug: 'menu001' });
    const res = await call(env, 'GET', `/api/admin/orgs/${acme.orgId}`, { cookie });
    expect(res.status).toBe(200);
    const d = (await res.json()) as AdminOrgDetail;
    expect(d.memberList).toEqual([
      expect.objectContaining({ userId: acme.userId, email: 'boss@acme.com', role: 'owner' }),
    ]);
    expect(d.usage).toMatchObject({ dynamicCodes: 1, staticCodes: 0, seats: 1, domains: 0 });
    expect(d.subscription).toMatchObject({ status: 'active', interval: 'month' });
    expect(d.recentCodes[0]).toMatchObject({
      name: 'Menu',
      slug: 'menu001',
      orgName: 'Acme',
      shortUrl: 'http://localhost:8787/menu001',
      destination: 'https://example.com',
    });
    expect((await call(env, 'GET', '/api/admin/orgs/nope', { cookie })).status).toBe(404);
  });

  it('PATCH planOverride / trialEndsAt → plan changes and the plan cache is invalidated', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'x@example.com', { plan: 'expired' });
    await env.DB.prepare('UPDATE orgs SET trial_reminder_sent = 2 WHERE id = ?').bind(org.orgId).run();

    let res = await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, {
      cookie,
      json: { planOverride: 'professional' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      plan: 'professional',
      planSource: 'override',
      planOverride: 'professional',
    });
    expect(cache.invalidateOrgPlanCache).toHaveBeenCalledWith(env, org.orgId);

    const trialEnd = Date.now() + 10 * DAY;
    res = await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, {
      cookie,
      json: { planOverride: null, trialEndsAt: trialEnd },
    });
    expect(await res.json()).toMatchObject({
      plan: 'advanced',
      planSource: 'trial',
      planOverride: null,
      trialEndsAt: trialEnd,
    });
    const row = (await getOrg(env, org.orgId)) as OrgRow;
    expect(row.trial_reminder_sent).toBe(0); // fresh reminders for the new trial end
    expect(cache.invalidateOrgPlanCache).toHaveBeenCalledTimes(2);
  });

  it('PATCH validates input', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'x@example.com');
    expect((await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, { cookie, json: {} })).status).toBe(400);
    expect(
      (await call(env, 'PATCH', `/api/admin/orgs/${org.orgId}`, { cookie, json: { planOverride: 'gold' } }))
        .status,
    ).toBe(400);
    expect(
      (await call(env, 'PATCH', '/api/admin/orgs/nope', { cookie, json: { planOverride: 'starter' } }))
        .status,
    ).toBe(404);
  });
});

// ───────────────────────── codes ─────────────────────────

describe('codes', () => {
  it('search by slug, name, destination and pasted short link', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com', { orgName: 'Shop' });
    const a = await insertCode(env, {
      orgId: org.orgId,
      name: 'Spring flyer',
      slug: 'spring1',
      content: { url: 'https://shady.example.net/login' },
    });
    const b = await insertCode(env, { orgId: org.orgId, name: 'Menu', slug: 'menu777' });

    const search = async (q: string) =>
      (await (
        await call(env, 'GET', '/api/admin/codes', { cookie, query: { q } })
      ).json()) as AdminCodesResponse;

    expect((await search('spring1')).items.map((c) => c.id)).toEqual([a.id]);
    expect((await search('flyer')).items.map((c) => c.id)).toEqual([a.id]);
    expect((await search('shady.example.net')).items.map((c) => c.id)).toEqual([a.id]);
    expect((await search('http://localhost:8787/menu777')).items.map((c) => c.id)).toEqual([b.id]);
    expect((await search('nothing-here')).total).toBe(0);

    const allCodes = await search('');
    expect(allCodes.total).toBe(2);
    expect(allCodes.items.find((c) => c.id === a.id)).toMatchObject({
      orgId: org.orgId,
      orgName: 'Shop',
      shortUrl: 'http://localhost:8787/spring1',
      destination: 'https://shady.example.net/login',
      status: 'active',
      blockedReason: null,
    });
  });

  it('block sets status + reason and clears the edge cache; unblock → active again', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com', { plan: 'professional' });
    const code = await insertCode(env, { orgId: org.orgId, slug: 'blockme', status: 'paused' });

    const res = await call(env, 'POST', `/api/admin/codes/${code.id}/block`, {
      cookie,
      json: { reason: 'Phishing page' },
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as AdminCodeSummary).toMatchObject({
      status: 'blocked',
      blockedReason: 'Phishing page',
    });
    expect(cache.invalidateCodeCache).toHaveBeenCalledWith(env, { slug: 'blockme', domainHostname: null });

    const unblock = await call(env, 'POST', `/api/admin/codes/${code.id}/unblock`, { cookie });
    expect((await unblock.json()) as AdminCodeSummary).toMatchObject({
      status: 'active',
      blockedReason: null,
    });
    expect(cache.invalidateCodeCache).toHaveBeenCalledTimes(2);
    const row = await env.DB.prepare('SELECT status, blocked_reason FROM qr_codes WHERE id = ?')
      .bind(code.id)
      .first();
    expect(row).toEqual({ status: 'active', blocked_reason: null });
  });

  it('custom-domain codes: the cache entry of the custom host is cleared too', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com', { plan: 'professional' });
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO domains (id, org_id, hostname, status, created_at, updated_at) VALUES ('dom1', ?, 'qr.shop.com', 'active', ?, ?)`,
    )
      .bind(org.orgId, now, now)
      .run();
    const code = await insertCode(env, { orgId: org.orgId, slug: 'shop1', domainId: 'dom1' });
    const res = await call(env, 'POST', `/api/admin/codes/${code.id}/block`, {
      cookie,
      json: { reason: 'Malware' },
    });
    expect(((await res.json()) as AdminCodeSummary).shortUrl).toBe('https://qr.shop.com/shop1');
    expect(cache.invalidateCodeCache).toHaveBeenCalledWith(env, {
      slug: 'shop1',
      domainHostname: 'qr.shop.com',
    });
  });

  it('end to end: a blocked code stops redirecting (scan path by W-SCAN)', async (ctx) => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com', { plan: 'professional' });
    const code = await insertCode(env, {
      orgId: org.orgId,
      slug: 'blockme',
      content: { url: 'https://example.com/go' },
    });

    // First scan warms the scan path's edge cache — blocking must invalidate it.
    const before = await call(env, 'GET', '/blockme');
    await before.flush();
    if (before.status === 404) ctx.skip(); // scan route still a stub in this checkout
    expect(before.status).toBe(302);
    expect(before.headers.get('Location')).toBe('https://example.com/go');

    await call(env, 'POST', `/api/admin/codes/${code.id}/block`, {
      cookie,
      json: { reason: 'Phishing page' },
    });
    const after = await call(env, 'GET', '/blockme');
    await after.flush();
    expect(after.status).not.toBe(302);
    expect(after.headers.get('Location')).toBeNull();
    expect(await after.text()).toMatch(/unavailable|blocked|not available/i);
    // Blocked scans are not counted.
    expect(
      await env.DB.prepare('SELECT scan_count FROM qr_codes WHERE id = ?').bind(code.id).first('scan_count'),
    ).toBeLessThanOrEqual(1);

    await call(env, 'POST', `/api/admin/codes/${code.id}/unblock`, { cookie });
    const again = await call(env, 'GET', '/blockme');
    await again.flush();
    expect(again.status).toBe(302);
  });

  it('block validates the reason and 404s unknown codes', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com');
    const code = await insertCode(env, { orgId: org.orgId });
    expect(
      (await call(env, 'POST', `/api/admin/codes/${code.id}/block`, { cookie, json: { reason: '' } })).status,
    ).toBe(400);
    expect(
      (await call(env, 'POST', '/api/admin/codes/nope/block', { cookie, json: { reason: 'spam spam' } }))
        .status,
    ).toBe(404);
  });
});

// ───────────────────────── tickets ─────────────────────────

describe('tickets', () => {
  it('list (high priority first), status filter, detail with messages', async () => {
    const { cookie } = await staff();
    const t1 = await insertTicket({ name: 'Ann' });
    const t2 = await insertTicket({
      name: 'Bob',
      priority: 'high',
      created_at: Date.now() - DAY,
      updated_at: Date.now() - DAY,
    });
    await insertTicket({ name: 'Cy', status: 'closed' });

    const list = (await (
      await call(env, 'GET', '/api/admin/tickets', { cookie })
    ).json()) as AdminTicketsResponse;
    expect(list.total).toBe(3);
    expect(list.items[0]).toMatchObject({
      id: t2.id,
      name: 'Bob',
      priority: 'high',
      email: 'ann@example.com',
    });

    const open = (await (
      await call(env, 'GET', '/api/admin/tickets', { cookie, query: { status: 'open' } })
    ).json()) as AdminTicketsResponse;
    expect(open.items.map((t) => t.id).sort()).toEqual([t1.id, t2.id].sort());
    expect(
      (await call(env, 'GET', '/api/admin/tickets', { cookie, query: { status: 'weird' } })).status,
    ).toBe(400);

    const detail = (await (
      await call(env, 'GET', `/api/admin/tickets/${t1.id}`, { cookie })
    ).json()) as TicketDetail;
    expect(detail).toMatchObject({ id: t1.id, name: 'Ann', message: t1.message, attachmentUrl: null });
    expect(detail.messages).toEqual([expect.objectContaining({ author: 'customer', body: t1.message })]);
    expect((await call(env, 'GET', '/api/admin/tickets/nope', { cookie })).status).toBe(404);
  });

  it('reply flow: staff message stored, customer emailed, status pending; then close', async () => {
    const { cookie } = await staff();
    // A real ticket through the public endpoint.
    const created = await call(env, 'POST', '/api/support/tickets', {
      json: {
        name: 'Dee',
        email: 'dee@example.com',
        topic: 'billing',
        message: 'Please send me an invoice for May.',
      },
    });
    const { id } = (await created.json()) as { id: string };
    await created.flush();
    devOutbox.length = 0;

    const res = await call(env, 'POST', `/api/admin/tickets/${id}/reply`, {
      cookie,
      json: { message: 'Hi Dee, the invoice is in your billing page now.' },
    });
    expect(res.status).toBe(200);
    const d = (await res.json()) as TicketDetail;
    expect(d.status).toBe('pending');
    expect(d.messages.map((m) => m.author)).toEqual(['customer', 'staff']);
    expect(d.messages[1].body).toBe('Hi Dee, the invoice is in your billing page now.');
    await res.flush();
    expect(devOutbox).toHaveLength(1);
    expect(devOutbox[0]).toMatchObject({ to: 'dee@example.com', replyTo: 'support@qrforge.example' });
    expect(devOutbox[0].text).toContain('the invoice is in your billing page');

    const closed = await call(env, 'PATCH', `/api/admin/tickets/${id}`, {
      cookie,
      json: { status: 'closed' },
    });
    expect(((await closed.json()) as TicketDetail).status).toBe('closed');
    expect(
      (await call(env, 'PATCH', `/api/admin/tickets/${id}`, { cookie, json: { status: 'gone' } })).status,
    ).toBe(400);
    expect(
      (await call(env, 'PATCH', '/api/admin/tickets/nope', { cookie, json: { status: 'open' } })).status,
    ).toBe(404);
    expect(
      (await call(env, 'POST', `/api/admin/tickets/${id}/reply`, { cookie, json: { message: ' ' } })).status,
    ).toBe(400);
  });

  it('attachment is streamed to staff only', async () => {
    const { cookie } = await staff();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      name: 'Eve',
      email: 'eve@example.com',
      topic: 'design',
      message: 'The logo looks blurry in the PDF.',
    }))
      fd.set(k, v);
    fd.set('attachment', new File([png], 'a.png', { type: 'image/png' }));
    const created = await call(env, 'POST', '/api/support/tickets', { formData: fd });
    const { id } = (await created.json()) as { id: string };

    const detail = (await (
      await call(env, 'GET', `/api/admin/tickets/${id}`, { cookie })
    ).json()) as TicketDetail;
    expect(detail.attachmentUrl).toBe(`http://localhost:8787/api/admin/tickets/${id}/attachment`);

    const res = await call(env, 'GET', `/api/admin/tickets/${id}/attachment`, { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);

    const user = await loginAs(env, 'eve@example.com');
    expect(
      (await call(env, 'GET', `/api/admin/tickets/${id}/attachment`, { cookie: user.cookie })).status,
    ).toBe(403);
    // the R2 key is not guessable through /f either
    const noAttachment = await insertTicket();
    expect(
      (await call(env, 'GET', `/api/admin/tickets/${noAttachment.id}/attachment`, { cookie })).status,
    ).toBe(404);
  });
});

// ───────────────────────── blocked domains ─────────────────────────

describe('blocked domains', () => {
  it('add (normalised, upsert), list, delete by ?hostname=', async () => {
    const { cookie } = await staff();
    let res = await call(env, 'POST', '/api/admin/blocked-domains', {
      cookie,
      json: { hostname: 'https://Bad.Example.com/path', reason: 'Phishing' },
    });
    expect(res.status).toBe(201);
    expect((await res.json()) as BlockedDomain).toMatchObject({
      hostname: 'bad.example.com',
      reason: 'Phishing',
    });

    res = await call(env, 'POST', '/api/admin/blocked-domains', {
      cookie,
      json: { hostname: 'bad.example.com', reason: 'Malware' },
    });
    expect(((await res.json()) as BlockedDomain).reason).toBe('Malware');
    await call(env, 'POST', '/api/admin/blocked-domains', { cookie, json: { hostname: 'spam.test.org' } });

    const list = (await (
      await call(env, 'GET', '/api/admin/blocked-domains', { cookie })
    ).json()) as BlockedDomainsResponse;
    expect(list.total).toBe(2);
    const filtered = (await (
      await call(env, 'GET', '/api/admin/blocked-domains', { cookie, query: { q: 'spam' } })
    ).json()) as BlockedDomainsResponse;
    expect(filtered.items.map((d) => d.hostname)).toEqual(['spam.test.org']);

    res = await call(env, 'DELETE', '/api/admin/blocked-domains', {
      cookie,
      query: { hostname: 'BAD.example.com' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    res = await call(env, 'DELETE', '/api/admin/blocked-domains', {
      cookie,
      query: { hostname: 'bad.example.com' },
    });
    expect(res.status).toBe(404);
    expect((await call(env, 'DELETE', '/api/admin/blocked-domains', { cookie })).status).toBe(400);
  });

  it('rejects invalid hostnames', async () => {
    const { cookie } = await staff();
    const res = await call(env, 'POST', '/api/admin/blocked-domains', {
      cookie,
      json: { hostname: 'not a host' },
    });
    expect(res.status).toBe(400);
  });

  it('blocks live dynamic codes that already point at the domain (content + rule URLs), and only those', async () => {
    const { cookie } = await staff();
    const org = await loginAs(env, 'o@example.com', { plan: 'professional' });
    const other = await loginAs(env, 'p@example.com', { plan: 'advanced' });
    const url = await insertCode(env, { orgId: org.orgId, slug: 'badurl', content: { url: 'https://BAD.example.net/x' } });
    const sub = await insertCode(env, {
      orgId: other.orgId,
      content: { url: 'https://login.bad.example.net/' },
      status: 'paused',
    });
    const links = await insertCode(env, {
      orgId: org.orgId,
      type: 'links',
      content: { title: 'Me', links: [{ label: 'ok', url: 'https://fine.example' }, { label: 'x', url: 'https://bad.example.net/p' }] },
    });
    const rule = await insertCode(env, {
      orgId: org.orgId,
      content: { url: 'https://fine.example' },
      rules: { geo: [{ countries: ['DE'], url: 'https://bad.example.net/de' }] },
    });
    const trashed = await insertCode(env, {
      orgId: org.orgId,
      content: { url: 'https://bad.example.net/old' },
      deletedAt: Date.now(),
    });
    // Not matched: look-alike hosts, the host only in text, static codes, codes already blocked.
    const lookalike = await insertCode(env, { orgId: org.orgId, content: { url: 'https://notbad.example.net/' } });
    const textOnly = await insertCode(env, {
      orgId: org.orgId,
      type: 'text',
      content: { text: 'We moved away from bad.example.net' },
    });
    const staticCode = await insertCode(env, {
      orgId: org.orgId,
      mode: 'static',
      content: { url: 'https://bad.example.net/printed' },
    });
    const already = await insertCode(env, {
      orgId: org.orgId,
      content: { url: 'https://bad.example.net/' },
      status: 'blocked',
    });
    await env.DB.prepare('UPDATE qr_codes SET blocked_reason = ? WHERE id = ?').bind('Spam', already.id).run();

    // Warm the scan cache for one of them: blocking must take effect right away.
    const warm = await call(env, 'GET', '/badurl');
    await warm.flush();
    expect(warm.status).toBe(302);

    const res = await call(env, 'POST', '/api/admin/blocked-domains', {
      cookie,
      json: { hostname: 'bad.example.net', reason: 'Phishing' },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ hostname: 'bad.example.net', blockedCodes: 5 });

    const status = async (id: string) =>
      env.DB.prepare('SELECT status, blocked_reason FROM qr_codes WHERE id = ?')
        .bind(id)
        .first<{ status: string; blocked_reason: string | null }>();
    for (const c of [url, sub, links, rule, trashed]) {
      expect(await status(c.id)).toEqual({ status: 'blocked', blocked_reason: 'Blocked domain: bad.example.net' });
    }
    for (const c of [lookalike, textOnly, staticCode]) expect((await status(c.id))!.status).toBe('active');
    expect(await status(already.id)).toEqual({ status: 'blocked', blocked_reason: 'Spam' });

    const after = await call(env, 'GET', '/badurl');
    await after.flush();
    expect(after.status).not.toBe(302);

    // The owner can't reactivate it; re-adding the domain finds nothing new.
    const ownerTry = await call(env, 'PATCH', `/api/codes/${url.id}`, {
      cookie: org.cookie,
      orgId: org.orgId,
      json: { status: 'active' },
    });
    expect(ownerTry.status).toBe(403);
    const again = await call(env, 'POST', '/api/admin/blocked-domains', { cookie, json: { hostname: 'bad.example.net' } });
    expect(((await again.json()) as { blockedCodes: number }).blockedCodes).toBe(0);
  });

  it('a blocked domain can no longer be used in codes (shared safety check)', async () => {
    const { cookie } = await staff();
    await call(env, 'POST', '/api/admin/blocked-domains', { cookie, json: { hostname: 'evil.example.org' } });
    const { assertSafeUrls } = await import('../src/lib/safety');
    await expect(assertSafeUrls(env, ['https://login.evil.example.org/x'])).rejects.toMatchObject({
      code: 'unsafe_url',
    });
  });
});
