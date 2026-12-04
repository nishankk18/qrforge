/**
 * Abuse & cost limits (review findings SA-2/COST-4, COST-5, COST-6, SEC-5, SA-4): the global daily email budget,
 * per-client daily caps, Turnstile, ticket identity, the screenshot byte budget, IPv6-/64 keys on public forms,
 * duplicate session cookies after a COOKIE_DOMAIN change, and the cron clean-up of old support data and counters.
 */
import { dayKey } from '@qrforge/shared';
import type { ListTicketsResponse } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, RateLimitBinding } from '../src/env';
import { purgeOldTickets, runCron } from '../src/cron';
import { dailyCount, takeDaily } from '../src/lib/daily';
import { DEFAULT_EMAIL_DAILY_LIMIT, devOutbox, sendEmail, sendEmailOrThrow } from '../src/lib/email';
import { SESSION_COOKIE, createSession } from '../src/lib/session';
import { DAY } from '../src/lib/time';
import { MAGIC_LINKS_PER_IP_PER_DAY } from '../src/routes/auth';
import { TICKET_ATTACHMENT_BYTES_PER_DAY, TICKETS_PER_IP_PER_DAY } from '../src/routes/support';
import { call, createTestEnv, loginAs, resetDb, type TestEnv } from './helpers';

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
afterEach(() => {
  vi.restoreAllMocks();
});

const MAIL = { subject: 'Hi', html: '<p>x</p>', text: 'x' };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const TICKET = { name: 'Ann Lee', email: 'ann@example.com', topic: 'scanning', message: 'My code opens the wrong page.' };

function recorder(): RateLimitBinding & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      return { success: true };
    },
  };
}

// ───────────────────────── daily counters ─────────────────────────

describe('takeDaily', () => {
  it('counts atomically up to the limit and resets per UTC day', async () => {
    const now = Date.UTC(2026, 8, 26, 12);
    expect(await takeDaily(env.DB, 'k', 3, 1, now)).toBe(true);
    expect(await takeDaily(env.DB, 'k', 3, 2, now)).toBe(true);
    expect(await takeDaily(env.DB, 'k', 3, 1, now)).toBe(false);
    expect(await dailyCount(env.DB, 'k', now)).toBe(3);
    expect(await takeDaily(env.DB, 'k', 3, 1, now + DAY)).toBe(true);
    expect(await takeDaily(env.DB, 'other', 0, 1, now)).toBe(false);
  });

  it('old days are deleted by the cron', async () => {
    await takeDaily(env.DB, 'x', 5, 1, Date.now() - 5 * DAY);
    await takeDaily(env.DB, 'x', 5, 1, Date.now());
    const r = await runCron(env, Date.now());
    expect(r.rateCountersDeleted).toBe(1);
    expect(await env.DB.prepare('SELECT day FROM rate_daily').all()).toMatchObject({ results: [{ day: dayKey(Date.now()) }] });
  });
});

// ───────────────────────── email budget (SA-2 / COST-4) ─────────────────────────

describe('daily email budget', () => {
  it('lower priorities stop first; sign-in links get the whole cap', async () => {
    const e = { ...env, ENVIRONMENT: 'production', EMAIL_DAILY_LIMIT: '10' };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const send = (priority: 'auth' | 'standard' | 'low') => sendEmail(e, { to: 'a@example.com', ...MAIL, priority });
    const low: boolean[] = [];
    for (let i = 0; i < 7; i++) low.push((await send('low')).ok);
    expect(low).toEqual([true, true, true, true, true, false, false]); // 55 % of 10
    expect((await send('standard')).ok).toBe(true); // 6
    expect((await send('standard')).ok).toBe(true); // 7
    expect((await send('standard')).ok).toBe(true); // 8
    const over = await send('standard');
    expect(over).toEqual({ ok: false, error: 'budget' });
    expect((await send('auth')).ok).toBe(true); // 9
    expect((await send('auth')).ok).toBe(true); // 10
    expect((await send('auth')).ok).toBe(false);
    expect(devOutbox).toHaveLength(10);
    await expect(sendEmailOrThrow(e, { to: 'a@example.com', ...MAIL, priority: 'auth' })).rejects.toMatchObject({
      status: 503,
    });
    expect(DEFAULT_EMAIL_DAILY_LIMIT).toBeLessThan(100); // Resend free: 100/day
  });

  it('local development without a Resend key is not budgeted', async () => {
    const e = { ...env, EMAIL_DAILY_LIMIT: '1' };
    for (let i = 0; i < 3; i++) expect((await sendEmail(e, { to: 'a@example.com', ...MAIL, priority: 'low' })).ok).toBe(true);
  });

  it('messages to several recipients count every recipient', async () => {
    const e = { ...env, ENVIRONMENT: 'production', EMAIL_DAILY_LIMIT: '4' };
    expect((await sendEmail(e, { to: ['a@example.com', 'b@example.com', 'c@example.com'], ...MAIL, priority: 'auth' })).ok).toBe(true);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await sendEmail(e, { to: ['d@example.com', 'e@example.com'], ...MAIL, priority: 'auth' })).ok).toBe(false);
  });

  it('once the budget is gone the magic-link endpoint answers 503 instead of burning the provider quota', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const e = { ...env, ENVIRONMENT: 'production', EMAIL_DAILY_LIMIT: '1' };
    expect((await call(e, 'POST', '/api/auth/magic-link', { json: { email: 'a@example.com' } })).status).toBe(200);
    const res = await call(e, 'POST', '/api/auth/magic-link', { json: { email: 'b@example.com' } });
    expect(res.status).toBe(503);
    // the unusable token was dropped
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM auth_tokens WHERE email = 'b@example.com'").first('n')).toBe(0);
  });
});

// ───────────────────────── magic links: per-IP daily cap + Turnstile ─────────────────────────

describe('magic-link abuse limits', () => {
  it('caps sign-in emails per client (IPv6 /64) per day', async () => {
    const ip = (i: number) => ({ 'X-Forwarded-For': `2001:db8:5:6::${i}` });
    for (let i = 0; i < MAGIC_LINKS_PER_IP_PER_DAY; i++) {
      const res = await call(env, 'POST', '/api/auth/magic-link', { json: { email: `u${i}@example.com` }, headers: ip(i) });
      expect(res.status).toBe(200);
    }
    const blocked = await call(env, 'POST', '/api/auth/magic-link', { json: { email: 'late@example.com' }, headers: ip(999) });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
    // another network is not affected
    const other = await call(env, 'POST', '/api/auth/magic-link', {
      json: { email: 'late@example.com' },
      headers: { 'X-Forwarded-For': '198.51.100.7' },
    });
    expect(other.status).toBe(200);
  });

  it('requires a valid Turnstile token when TURNSTILE_SECRET_KEY is set', async () => {
    const e = { ...env, TURNSTILE_SECRET_KEY: 'secret' };
    const verify = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = new URLSearchParams(String(init?.body));
      return Response.json({ success: body.get('response') === 'good-token' });
    });
    expect((await call(e, 'POST', '/api/auth/magic-link', { json: { email: 'a@example.com' } })).status).toBe(403);
    expect(
      (await call(e, 'POST', '/api/auth/magic-link', { json: { email: 'a@example.com', turnstileToken: 'bad' } })).status,
    ).toBe(403);
    expect(
      (await call(e, 'POST', '/api/auth/magic-link', { json: { email: 'a@example.com', turnstileToken: 'good-token' } }))
        .status,
    ).toBe(200);
    expect(String(verify.mock.calls[0][0])).toContain('challenges.cloudflare.com/turnstile/v0/siteverify');
    // not configured → no check at all
    expect((await call(env, 'POST', '/api/auth/magic-link', { json: { email: 'b@example.com' } })).status).toBe(200);
  });
});

// ───────────────────────── support tickets (COST-5, SEC-5) ─────────────────────────

describe('support tickets', () => {
  it('rate-limit key uses the IPv6 /64; a daily cap per client applies', async () => {
    const rl = recorder();
    const e = { ...env, RL_PUBLIC: rl };
    for (let i = 0; i < TICKETS_PER_IP_PER_DAY; i++) {
      const res = await call(e, 'POST', '/api/support/tickets', {
        json: { ...TICKET, email: `p${i}@example.com` },
        headers: { 'X-Forwarded-For': `2001:db8:7:8::${i}` },
      });
      expect(res.status).toBe(201);
    }
    expect(new Set(rl.keys)).toEqual(new Set(['public:ticket:2001:db8:7:8::/64']));
    const over = await call(e, 'POST', '/api/support/tickets', {
      json: TICKET,
      headers: { 'X-Forwarded-For': '2001:db8:7:8::99' },
    });
    expect(over.status).toBe(429);
  });

  it('anonymous tickets need Turnstile when configured; signed-in customers do not', async () => {
    const e = { ...env, TURNSTILE_SECRET_KEY: 'secret' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
      Response.json({ success: new URLSearchParams(String(init?.body)).get('response') === 'ok' }),
    );
    expect((await call(e, 'POST', '/api/support/tickets', { json: TICKET })).status).toBe(403);
    // multipart forms can send the widget's own field name
    const fd = new FormData();
    for (const [k, v] of Object.entries(TICKET)) fd.set(k, v);
    fd.set('cf-turnstile-response', 'ok');
    expect((await call(e, 'POST', '/api/support/tickets', { formData: fd })).status).toBe(201);
    const { cookie } = await loginAs(env, 'member@example.com');
    expect((await call(e, 'POST', '/api/support/tickets', { json: TICKET, cookie })).status).toBe(201);
  });

  it('screenshots share a global daily byte budget', async () => {
    await takeDaily(env.DB, 'ticket:attachment-bytes', TICKET_ATTACHMENT_BYTES_PER_DAY, TICKET_ATTACHMENT_BYTES_PER_DAY - 4);
    const fd = new FormData();
    for (const [k, v] of Object.entries(TICKET)) fd.set(k, v);
    fd.set('attachment', new File([PNG], 'shot.png', { type: 'image/png' }));
    const res = await call(env, 'POST', '/api/support/tickets', { formData: fd });
    expect(res.status).toBe(429);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets').first('n')).toBe(0);
    expect((await env.FILES.list({ prefix: 't/' })).objects).toHaveLength(0);
  });

  it('a signed-in sender cannot file a ticket under someone else’s email (SEC-5)', async () => {
    const mallory = await loginAs(env, 'mallory@example.com');
    const victim = await loginAs(env, 'victim@corp.com');
    const res = await call(env, 'POST', '/api/support/tickets', {
      cookie: mallory.cookie,
      json: { ...TICKET, email: 'victim@corp.com', message: 'I lost access, which workspaces do I have?' },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = await env.DB.prepare('SELECT email, user_id FROM tickets WHERE id = ?').bind(id).first();
    expect(row).toEqual({ email: 'mallory@example.com', user_id: mallory.userId });
    // The victim does not see it; staff see it as verified for mallory's account.
    const list = (await (await call(env, 'GET', '/api/support/tickets', { cookie: victim.cookie })).json()) as ListTicketsResponse;
    expect(list.total).toBe(0);
    const admin = await loginAs(env, 'admin@example.com');
    const detail = (await (await call(env, 'GET', `/api/admin/tickets/${id}`, { cookie: admin.cookie })).json()) as {
      email: string;
      emailVerified: boolean;
      userId: string;
    };
    expect(detail).toMatchObject({ email: 'mallory@example.com', emailVerified: true, userId: mallory.userId });
  });

  it('customers see tickets of their account plus anonymous ones from their email — not another account’s', async () => {
    const ann = await loginAs(env, 'ann@example.com');
    const other = await loginAs(env, 'other@example.com');
    // anonymous, from ann's address (e.g. sent while signed out)
    await call(env, 'POST', '/api/support/tickets', { json: TICKET });
    // other account's ticket (its email is forced to other@example.com)
    await call(env, 'POST', '/api/support/tickets', { cookie: other.cookie, json: TICKET });
    // legacy row: linked to another account but typed ann's address
    await env.DB.prepare(
      `INSERT INTO tickets (id, org_id, user_id, name, email, topic, message, created_at, updated_at)
       VALUES ('legacy1', NULL, ?, 'X', 'ann@example.com', 'other', 'spoofed', 1, 1)`,
    )
      .bind(other.userId)
      .run();
    const list = (await (await call(env, 'GET', '/api/support/tickets', { cookie: ann.cookie })).json()) as ListTicketsResponse;
    expect(list.total).toBe(1);
    expect((await call(env, 'GET', '/api/support/tickets/legacy1', { cookie: ann.cookie })).status).toBe(404);
    const admin = await loginAs(env, 'admin@example.com');
    const anon = (await (await call(env, 'GET', '/api/admin/tickets', { cookie: admin.cookie })).json()) as {
      items: { email: string; emailVerified: boolean; userId: string | null }[];
    };
    const unverified = anon.items.find((t) => t.userId === null);
    expect(unverified).toMatchObject({ email: 'ann@example.com', emailVerified: false });
  });

  it('votes and tickets are keyed on the IPv6 /64', async () => {
    const rl = recorder();
    await call({ ...env, RL_PUBLIC: rl }, 'POST', '/api/support/votes', {
      json: { slug: 'billing/plans', helpful: true },
      headers: { 'X-Forwarded-For': '2001:db8:9:9:1:2:3:4' },
    });
    expect(rl.keys).toEqual(['public:vote:2001:db8:9:9::/64']);
  });

  it('cron deletes old screenshots and old closed tickets', async () => {
    const now = Date.now();
    await env.FILES.put('t/old1/a.png', PNG);
    await env.FILES.put('t/new1/b.png', PNG);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO tickets (id, name, email, topic, message, status, attachment_key, created_at, updated_at)
         VALUES ('old1', 'A', 'a@example.com', 'other', 'm', 'open', 't/old1/a.png', ?1, ?1)`,
      ).bind(now - 200 * DAY),
      env.DB.prepare(
        `INSERT INTO tickets (id, name, email, topic, message, status, attachment_key, created_at, updated_at)
         VALUES ('new1', 'B', 'b@example.com', 'other', 'm', 'open', 't/new1/b.png', ?1, ?1)`,
      ).bind(now - DAY),
      env.DB.prepare(
        `INSERT INTO tickets (id, name, email, topic, message, status, created_at, updated_at)
         VALUES ('closed1', 'C', 'c@example.com', 'other', 'm', 'closed', ?1, ?1)`,
      ).bind(now - 400 * DAY),
      env.DB.prepare(`INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES ('m1', 'closed1', 'customer', 'm', 1)`),
    ]);
    const r = await purgeOldTickets(env, now);
    expect(r).toEqual({ attachments: 1, tickets: 1 });
    expect(await env.FILES.head('t/old1/a.png')).toBeNull();
    expect(await env.FILES.head('t/new1/b.png')).not.toBeNull();
    expect(await env.DB.prepare("SELECT attachment_key FROM tickets WHERE id = 'old1'").first('attachment_key')).toBeNull();
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM tickets WHERE id = 'closed1'").first('n')).toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM ticket_messages WHERE id = 'm1'").first('n')).toBe(0);
  });

  it('the per-address auto-reply count uses an index, not a table scan', async () => {
    const plan = await env.DB.prepare(
      'EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM tickets WHERE email = ? AND created_at > ?',
    )
      .bind('a@example.com', 0)
      .all<{ detail: string }>();
    expect(plan.results.map((r) => r.detail).join(' ')).toContain('idx_tickets_email');
  });
});

// ───────────────────────── duplicate session cookies (SA-4) ─────────────────────────

describe('COOKIE_DOMAIN changes', () => {
  const withDomain = (e: Env) => ({ ...e, COOKIE_DOMAIN: '.qrforge.example' });

  it('a stale host-only cookie sent first does not shadow the live Domain cookie; it is cleared', async () => {
    const { userId } = await loginAs(env, 'cookies@example.com');
    const stale = 'A'.repeat(43); // a token whose session no longer exists
    const { token: live } = await createSession(env, userId, 'vitest');
    const e = withDomain(env);
    const res = await call(e, 'GET', '/api/me', { cookie: `${SESSION_COOKIE}=${stale}; ${SESSION_COOKIE}=${live}` });
    expect(res.status).toBe(200);
    // the host-only variant is cleared and the live session re-issued on the Domain variant
    expect(res.setCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=;`) && !/Domain=/i.test(c))).toBe(true);
    expect(res.setCookies.some((c) => c.startsWith(`${SESSION_COOKIE}=${live}`) && /Domain=\.qrforge\.example/.test(c))).toBe(true);
  });

  it('logout and failed lookups clear both variants; sign-in deletes every presented session', async () => {
    const { userId } = await loginAs(env, 'bye@example.com');
    const { token: a } = await createSession(env, userId, 'vitest');
    const { token: b } = await createSession(env, userId, 'vitest');
    const e = withDomain(env);
    const out = await call(e, 'POST', '/api/auth/logout', {
      cookie: `${SESSION_COOKIE}=${a}; ${SESSION_COOKIE}=${b}`,
      headers: { Origin: 'http://localhost:4321' },
    });
    expect(out.status).toBe(200);
    const clears = out.setCookies.filter((c) => c.startsWith(`${SESSION_COOKIE}=;`));
    expect(clears).toHaveLength(2);
    expect(clears.filter((c) => /Domain=\.qrforge\.example/.test(c))).toHaveLength(1);
    // both presented sessions are gone (only the unrelated one from loginAs remains)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(userId).first('n')).toBe(1);

    const dead = await call(e, 'GET', '/api/me', { cookie: `${SESSION_COOKIE}=${'Z'.repeat(43)}` });
    expect(dead.status).toBe(401);
    expect(dead.setCookies.filter((c) => c.startsWith(`${SESSION_COOKIE}=;`))).toHaveLength(2);
  });
});
