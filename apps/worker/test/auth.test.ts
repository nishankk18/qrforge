/**
 * W-AUTH: magic-link sign-in, first-login workspace + trial, invites accepted at sign-in, redirects, logout,
 * rate limits and email failure handling.
 */
import type { Me } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, RateLimitBinding } from '../src/env';
import { sha256Hex } from '../src/lib/crypto';
import type { AuthTokenRow, OrgRow, UserRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { DAY } from '../src/lib/time';
import { defaultWorkspaceName, safeAppRedirect, signInUser } from '../src/routes/auth';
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const APP = 'http://localhost:4321';

async function requestLink(e: Env, email: string, redirect?: string, headers?: Record<string, string>) {
  const res = await call(e, 'POST', '/api/auth/magic-link', { json: { email, redirect }, headers });
  return res;
}

/** Requests a magic link and returns the raw token (read from devLink). */
async function linkToken(email: string, redirect?: string): Promise<string> {
  const res = await requestLink(env, email, redirect);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { ok: boolean; devLink?: string };
  expect(body.ok).toBe(true);
  expect(body.devLink).toBeTruthy();
  return new URL(body.devLink!).searchParams.get('token')!;
}

const API_ORIGIN = 'http://localhost:8787';

/** Opening the emailed link (what people AND email scanners do): GET/HEAD never use the token. */
function openLink(token: string, method = 'GET', e: Env = env) {
  return call(e, method, '/api/auth/verify', { query: { token } });
}

/** Pressing "Sign in" on the confirm page: a form POST from the API origin. */
function verify(
  token: string,
  opts: { cookie?: string; headers?: Record<string, string>; env?: Env; origin?: string | null } = {},
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const origin = opts.origin === undefined ? API_ORIGIN : opts.origin;
  if (origin) headers.Origin = origin;
  return call(opts.env ?? env, 'POST', '/api/auth/verify', {
    body: new URLSearchParams({ token }).toString(),
    cookie: opts.cookie,
    headers: { ...headers, ...opts.headers },
  });
}

async function tokenRow(token: string) {
  return env.DB.prepare('SELECT * FROM auth_tokens WHERE id = ?').bind(await sha256Hex(token)).first<AuthTokenRow>();
}

async function getUser(email: string) {
  return env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
}

/** Rate limiter double: allows `limit` calls per key. */
function fakeLimiter(limit: number): RateLimitBinding & { counts: Map<string, number> } {
  const counts = new Map<string, number>();
  return {
    counts,
    async limit({ key }) {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

describe('POST /api/auth/magic-link', () => {
  it('stores only a hash of the token, emails the link and returns devLink in development', async () => {
    const res = await requestLink(env, '  New.User@Example.com ', '/app/codes');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; devLink: string };
    expect(body.ok).toBe(true);
    const link = new URL(body.devLink);
    expect(`${link.origin}${link.pathname}`).toBe('http://localhost:8787/api/auth/verify');
    const token = link.searchParams.get('token')!;
    expect(token.length).toBeGreaterThanOrEqual(40);

    const rows = await env.DB.prepare('SELECT * FROM auth_tokens').all<AuthTokenRow>();
    expect(rows.results).toHaveLength(1);
    const row = rows.results[0];
    expect(row.id).toBe(await sha256Hex(token));
    expect(row.id).not.toContain(token);
    expect(row.email).toBe('new.user@example.com');
    expect(row.redirect).toBe('/app/codes');
    expect(row.expires_at - row.created_at).toBe(15 * 60 * 1000);
    expect(row.used_at).toBeNull();

    expect(devOutbox).toHaveLength(1);
    const mail = devOutbox[0];
    expect(mail.to).toBe('new.user@example.com');
    expect(mail.subject).toMatch(/sign-in link/i);
    expect(mail.text).toContain(body.devLink);
    expect(mail.text).toMatch(/press "Sign in" on the page that opens/i);
    expect(mail.html).toContain(body.devLink.replace(/&/g, '&amp;'));
  });

  it('answers the same for unknown and existing accounts (no enumeration)', async () => {
    await loginAs(env, 'known@example.com');
    const a = await requestLink(env, 'known@example.com');
    const b = await requestLink(env, 'unknown@example.com');
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(Object.keys((await a.json()) as object).sort()).toEqual(
      Object.keys((await b.json()) as object).sort(),
    );
  });

  it('rejects invalid emails with a validation error', async () => {
    const res = await requestLink(env, 'not-an-email');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; fields: Record<string, string> } };
    expect(body.error.code).toBe('validation');
    expect(body.error.fields.email).toBeTruthy();
    expect(devOutbox).toHaveLength(0);
  });

  it('never returns devLink outside development', async () => {
    const prod = { ...env, ENVIRONMENT: 'production' } as Env;
    const res = await call(prod, 'POST', '/api/auth/magic-link', { json: { email: 'p@example.com' } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(devOutbox).toHaveLength(1);
  });

  it('rate limits per IP and per email', async () => {
    const limiter = fakeLimiter(2);
    const limited = { ...env, RL_AUTH: limiter } as Env;
    const ip = { 'CF-Connecting-IP': '203.0.113.9' };
    expect((await requestLink(limited, 'a@example.com', undefined, ip)).status).toBe(200);
    expect((await requestLink(limited, 'b@example.com', undefined, ip)).status).toBe(200);
    const third = await requestLink(limited, 'c@example.com', undefined, ip);
    expect(third.status).toBe(429);
    expect(third.headers.get('Retry-After')).toBe('60');
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe('rate_limited');

    // Same email from many IPs is capped too.
    const other = fakeLimiter(2);
    const perEmail = { ...env, RL_AUTH: other } as Env;
    for (const [i, expected] of [
      [1, 200],
      [2, 200],
      [3, 429],
    ] as const) {
      const res = await requestLink(perEmail, 'target@example.com', undefined, {
        'CF-Connecting-IP': `198.51.100.${i}`,
      });
      expect(res.status).toBe(expected);
    }
    expect([...other.counts.keys()]).toContain('auth:magic:email:target@example.com');
  });

  it('a failing email provider gives a generic 500 and leaves no usable token', async () => {
    const withResend = { ...env, RESEND_API_KEY: 're_test_key' } as Env;
    const realFetch = globalThis.fetch;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('https://api.resend.com/')) {
        return new Response('{"message":"domain not verified"}', { status: 403 });
      }
      return realFetch(input, init); // Miniflare internals
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call(withResend, 'POST', '/api/auth/magic-link', { json: { email: 'x@example.com' } });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('internal');
    expect(body.error.message).not.toMatch(/resend|domain|403/i);
    expect(fetchMock).toHaveBeenCalledTimes(1); // 4xx is permanent: no retry
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM auth_tokens').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});

describe('GET /api/auth/verify (confirm page)', () => {
  it('shows a branded confirm page with the masked email and never uses the token', async () => {
    const token = await linkToken('grace.hopper@example.com');
    for (let i = 0; i < 2; i++) {
      const res = await openLink(token);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toMatch(/^text\/html/);
      expect(res.sessionCookie).toBeNull();
      const html = await res.text();
      expect(html).toContain('Sign in to QRForge');
      expect(html).toContain('gr***@example.com');
      expect(html).not.toContain('grace.hopper@example.com');
      expect(html).toMatch(/<form method="post" action="http:\/\/localhost:8787\/api\/auth\/verify">/);
      expect(html).toContain(`<input type="hidden" name="token" value="${token}">`);
      expect(html).toMatch(/<button type="submit">Sign in<\/button>/);
      expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
      expect(html).not.toMatch(/<script/i);

      const csp = res.headers.get('Content-Security-Policy')!;
      expect(csp).toContain("default-src 'none'");
      expect(csp).toMatch(/style-src 'nonce-[A-Za-z0-9+/=]+'/);
      expect(csp).toContain('form-action http://localhost:8787 http://localhost:4321');
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain('script-src');
      const nonce = /'nonce-([^']+)'/.exec(csp)![1];
      expect(html).toContain(`<style nonce="${nonce}">`);
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
      expect(res.headers.get('Referrer-Policy')).toBe('same-origin');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
    const head = await openLink(token, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.sessionCookie).toBeNull();

    expect((await tokenRow(token))!.used_at).toBeNull();
    expect(await getUser('grace.hopper@example.com')).toBeNull();

    // The real click still works afterwards.
    const res = await verify(token);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${APP}/app`);
    expect(res.sessionCookie).toBeTruthy();
  });

  it('unknown, malformed, used and expired links go to the login page', async () => {
    for (const token of ['A'.repeat(43), 'short', '']) {
      const res = await openLink(token);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);
    }
    const used = await linkToken('used@example.com');
    expect((await verify(used)).status).toBe(302);
    expect((await openLink(used)).headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);

    const late = await linkToken('late-page@example.com');
    await env.DB.prepare('UPDATE auth_tokens SET expires_at = ?').bind(Date.now() - 1).run();
    expect((await openLink(late)).headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);
  });
});

describe('POST /api/auth/verify (login CSRF)', () => {
  it('refuses a POST without Origin and Referer, and leaves the token usable', async () => {
    const token = await linkToken('csrf@example.com');
    const res = await verify(token, { origin: null });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${APP}/app/login?error=link_blocked`);
    expect(res.sessionCookie).toBeNull();
    expect((await tokenRow(token))!.used_at).toBeNull();
  });

  it('refuses other origins: foreign sites (global guard) and the web app itself', async () => {
    const token = await linkToken('csrf2@example.com');
    const evil = await verify(token, { origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(evil.sessionCookie).toBeNull();

    const app = await verify(token, { origin: APP });
    expect(app.status).toBe(302);
    expect(app.headers.get('Location')).toBe(`${APP}/app/login?error=link_blocked`);

    const nullOrigin = await verify(token, { origin: 'null' });
    // `Origin: null` (e.g. a sandboxed or no-referrer page) is not an allowed origin either.
    expect(nullOrigin.status).toBe(403);
    expect((await tokenRow(token))!.used_at).toBeNull();
  });

  it('accepts a Referer on the API origin when the browser sends no Origin', async () => {
    const token = await linkToken('referer@example.com');
    const res = await verify(token, {
      origin: null,
      headers: { Referer: `${API_ORIGIN}/api/auth/verify?token=${token}` },
    });
    expect(res.headers.get('Location')).toBe(`${APP}/app`);
    expect(res.sessionCookie).toBeTruthy();
    const bad = await linkToken('referer2@example.com');
    const other = await verify(bad, { origin: null, headers: { Referer: 'https://evil.example/x' } });
    expect(other.headers.get('Location')).toBe(`${APP}/app/login?error=link_blocked`);
  });

  it('production: the API origin passes the global origin guard', async () => {
    const prod = {
      ...env,
      ENVIRONMENT: 'production',
      APP_URL: 'https://qrforge.example',
      API_URL: 'https://api.qrforge.example',
    } as Env;
    const res = await call(prod, 'POST', '/api/auth/magic-link', { json: { email: 'prod@example.com' } });
    expect(res.status).toBe(200);
    const link = /https:\/\/api\.qrforge\.example\/api\/auth\/verify\?token=([A-Za-z0-9_-]+)/.exec(
      devOutbox[devOutbox.length - 1].text,
    );
    const token = decodeURIComponent(link![1]);
    const page = await openLink(token, 'GET', prod);
    expect(page.status).toBe(200);
    expect(page.headers.get('Content-Security-Policy')).toContain(
      'form-action https://api.qrforge.example https://qrforge.example',
    );
    const ok = await verify(token, { env: prod, origin: 'https://api.qrforge.example' });
    expect(ok.status).toBe(302);
    expect(ok.headers.get('Location')).toBe('https://qrforge.example/app');
    expect(ok.sessionCookie).toBeTruthy();
    // The web app origin may call the API, but not this form.
    const again = await linkToken('prod2@example.com');
    const fromApp = await verify(again, { env: prod, origin: 'https://qrforge.example' });
    expect(fromApp.headers.get('Location')).toBe('https://qrforge.example/app/login?error=link_blocked');
  });
});

describe('POST /api/auth/verify', () => {
  it('first login: creates user, workspace with trial, owner membership, session, welcome email once', async () => {
    const before = Date.now();
    const token = await linkToken('Grace.Hopper@Example.com', '/app/codes/new?type=url');
    devOutbox.length = 0;

    const res = await verify(token);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${APP}/app/codes/new?type=url`);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.sessionCookie).toMatch(/^qf_session=/);
    await res.flush();

    const user = (await getUser('grace.hopper@example.com'))!;
    expect(user).toBeTruthy();
    expect(user.email).toBe('grace.hopper@example.com');
    expect(user.last_login_at).toBeGreaterThanOrEqual(before);

    const orgs = await env.DB.prepare(
      `SELECT o.*, m.role FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ?`,
    )
      .bind(user.id)
      .all<OrgRow & { role: string }>();
    expect(orgs.results).toHaveLength(1);
    const org = orgs.results[0];
    expect(org.name).toBe("grace.hopper's workspace");
    expect(org.role).toBe('owner');
    expect(org.trial_ends_at! - org.created_at).toBe(7 * DAY);

    const me = await call(env, 'GET', '/api/me', { cookie: res.sessionCookie! });
    expect(me.status).toBe(200);
    const body = (await me.json()) as Me;
    expect(body.user.email).toBe('grace.hopper@example.com');
    expect(body.role).toBe('owner');
    expect(body.plan.source).toBe('trial');
    expect(body.plan.plan).toBe('advanced');

    // welcome email sent exactly once
    const welcome = devOutbox.filter((m) => /welcome/i.test(m.subject));
    expect(welcome).toHaveLength(1);
    expect(welcome[0].to).toBe('grace.hopper@example.com');
    expect(welcome[0].text).toContain(`${APP}/app/codes/new`);

    // second login: same user, no new workspace, no second welcome
    devOutbox.length = 0;
    const again = await verify(await linkToken('grace.hopper@example.com'));
    expect(again.status).toBe(302);
    expect(again.headers.get('Location')).toBe(`${APP}/app`);
    await again.flush();
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?')
      .bind(user.id)
      .first<{ n: number }>();
    expect(count!.n).toBe(1);
    expect(devOutbox.filter((m) => /welcome/i.test(m.subject))).toHaveLength(0);
  });

  it('tokens are single use', async () => {
    const token = await linkToken('once@example.com');
    const first = await verify(token);
    expect(first.status).toBe(302);
    expect(first.headers.get('Location')).toBe(`${APP}/app`);
    expect(first.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect((await tokenRow(token))!.used_at).not.toBeNull();

    const second = await verify(token);
    expect(second.status).toBe(302);
    expect(second.headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);
    expect(second.sessionCookie).toBeNull();
  });

  it('expired tokens are rejected', async () => {
    const token = await linkToken('late@example.com');
    await env.DB.prepare('UPDATE auth_tokens SET expires_at = ?').bind(Date.now() - 1).run();
    const res = await verify(token);
    expect(res.headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);
    expect(res.sessionCookie).toBeNull();
    expect(await getUser('late@example.com')).toBeNull();
  });

  it('unknown and malformed tokens are rejected', async () => {
    for (const token of ['A'.repeat(43), 'short', '']) {
      const res = await verify(token);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe(`${APP}/app/login?error=link_expired`);
    }
  });

  it('HEAD requests (link scanners) do not consume the token', async () => {
    const token = await linkToken('scanner@example.com');
    const head = await openLink(token, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.sessionCookie).toBeNull();
    const res = await verify(token);
    expect(res.headers.get('Location')).toBe(`${APP}/app`);
    expect(res.sessionCookie).toBeTruthy();
  });

  it('signing in replaces the session this browser already had', async () => {
    const old = await loginAs(env, 'someone@example.com');
    const res = await verify(await linkToken('someone@example.com'), { cookie: old.cookie });
    expect(res.sessionCookie).toBeTruthy();
    expect(res.sessionCookie).not.toBe(old.cookie);
    const oldRow = await env.DB.prepare('SELECT id FROM sessions WHERE id = ?')
      .bind(await sha256Hex(old.token))
      .first();
    expect(oldRow).toBeNull();
  });

  it('accepts pending invites at sign-in, keeps the personal workspace the default and flags a one-time notice', async () => {
    const owner = await loginAs(env, 'owner@example.com', { plan: 'advanced', orgName: 'Acme' });
    const inv = await call(env, 'POST', '/api/team/invites', {
      cookie: owner.cookie,
      json: { email: 'Invitee@Example.com', role: 'editor' },
    });
    expect(inv.status).toBe(201);

    const res = await verify(await linkToken('invitee@example.com'));
    expect(res.status).toBe(302);
    const user = (await getUser('invitee@example.com'))!;
    const memberships = await env.DB.prepare(
      'SELECT org_id, role, invited_by, join_notice FROM memberships WHERE user_id = ? ORDER BY created_at ASC',
    )
      .bind(user.id)
      .all<{ org_id: string; role: string; invited_by: string | null; join_notice: number }>();
    // personal workspace FIRST (the default), then the team (SPEC: first login creates a workspace and accepts invites)
    expect(memberships.results).toEqual([
      { org_id: expect.any(String), role: 'owner', invited_by: null, join_notice: 0 },
      { org_id: owner.orgId, role: 'editor', invited_by: owner.userId, join_notice: 1 },
    ]);
    const invite = await env.DB.prepare('SELECT accepted_at FROM invites WHERE org_id = ?')
      .bind(owner.orgId)
      .first<{ accepted_at: number | null }>();
    expect(invite!.accepted_at).not.toBeNull();

    // Without X-Org-Id the user lands in their OWN workspace, and the app is told who added them where.
    const me = (await (await call(env, 'GET', '/api/me', { cookie: res.sessionCookie! })).json()) as Me;
    expect(me.org.id).not.toBe(owner.orgId);
    expect(me.org.name).toBe("invitee's workspace");
    expect(me.role).toBe('owner');
    expect(me.orgs.map((o) => o.name)).toEqual(["invitee's workspace", 'Acme']);
    expect(me.joinedNotices).toEqual([
      { orgId: owner.orgId, orgName: 'Acme', role: 'editor', invitedByEmail: 'owner@example.com', joinedAt: expect.any(Number) },
    ]);

    // Acknowledged once → gone (and the team workspace is still one explicit X-Org-Id away).
    const dismiss = await call(env, 'POST', '/api/me/join-notices/dismiss', {
      cookie: res.sessionCookie!,
      json: { orgId: owner.orgId },
    });
    expect(dismiss.status).toBe(200);
    const after = (await (await call(env, 'GET', '/api/me', { cookie: res.sessionCookie! })).json()) as Me;
    expect(after.joinedNotices).toEqual([]);
    const team = (await (
      await call(env, 'GET', '/api/me', { cookie: res.sessionCookie!, orgId: owner.orgId })
    ).json()) as Me;
    expect(team.org.id).toBe(owner.orgId);
    expect(team.role).toBe('editor');
  });

  it('an invite accepted explicitly (invite page) clears the join notice', async () => {
    const owner = await loginAs(env, 'lead@example.com', { plan: 'advanced', orgName: 'Team' });
    const inv = await call(env, 'POST', '/api/team/invites', {
      cookie: owner.cookie,
      json: { email: 'mate@example.com', role: 'viewer' },
    });
    const token = new URL(((await inv.json()) as { devLink: string }).devLink).searchParams.get('token')!;
    const res = await verify(await linkToken('mate@example.com'));
    const accept = await call(env, 'POST', '/api/invites/accept', { cookie: res.sessionCookie!, json: { token } });
    expect(accept.status).toBe(200);
    const me = (await (await call(env, 'GET', '/api/me', { cookie: res.sessionCookie! })).json()) as Me;
    expect(me.joinedNotices).toEqual([]);
  });

  it('expired invites are not accepted at sign-in', async () => {
    const owner = await loginAs(env, 'boss@example.com', { plan: 'advanced' });
    await env.DB.prepare(
      `INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at)
       VALUES ('hash1', 'pub1', ?, 'late-invitee@example.com', 'viewer', ?, ?)`,
    )
      .bind(owner.orgId, Date.now() - 1000, Date.now() - 8 * DAY)
      .run();
    await verify(await linkToken('late-invitee@example.com'));
    const user = (await getUser('late-invitee@example.com'))!;
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ? AND org_id = ?')
      .bind(user.id, owner.orgId)
      .first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});

describe('redirect sanitisation', () => {
  const cases: [string | undefined, string][] = [
    [undefined, '/app'],
    ['/app', '/app'],
    ['/app/codes/abc?tab=design#x', '/app/codes/abc?tab=design#x'],
    ['/app?x=1', '/app?x=1'],
    ['//evil.example/app', '/app'],
    ['https://evil.example/app', '/app'],
    ['/help/getting-started', '/app'],
    ['/application', '/app'],
    ['/app/../admin', '/app'],
    ['/app/%2e%2e/evil', '/app'],
    ['/\\evil.example', '/app'],
    ['javascript:alert(1)', '/app'],
  ];

  it.each(cases)('safeAppRedirect(%j) → %s', (input, expected) => {
    expect(safeAppRedirect({ APP_URL: APP }, input)).toBe(expected);
  });

  it('only safe /app paths survive the round trip through the magic link', async () => {
    for (const [input, expected] of cases) {
      const res = await verify(await linkToken(`r${Math.random().toString(36).slice(2)}@example.com`, input));
      expect(res.headers.get('Location')).toBe(`${APP}${expected}`);
    }
  });
});

describe('signInUser', () => {
  it('gives a returning user without any workspace a new one', async () => {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO users (id, email, name, created_at) VALUES ('u-lonely', 'lonely@example.com', 'Lonely', ?)`,
    )
      .bind(now)
      .run();
    const result = await signInUser(env, { email: 'LONELY@example.com' }, now);
    expect(result.isNewUser).toBe(false);
    expect(result.createdOrgId).toBeTruthy();
    const org = await env.DB.prepare('SELECT name FROM orgs WHERE id = ?')
      .bind(result.createdOrgId)
      .first<{ name: string }>();
    expect(org!.name).toBe("Lonely's workspace");
  });

  it('workspace names stay within 80 characters', () => {
    const name = defaultWorkspaceName('x'.repeat(200), 'a@b.c');
    expect(name.length).toBeLessThanOrEqual(80);
    expect(name.endsWith("'s workspace")).toBe(true);
    expect(defaultWorkspaceName(null, 'jo@example.com')).toBe("jo's workspace");
    expect(defaultWorkspaceName('  Ada  ', 'jo@example.com')).toBe("Ada's workspace");
  });
});

describe('providers & logout', () => {
  it('GET /providers reports Google only when configured', async () => {
    expect(await (await call(env, 'GET', '/api/auth/providers')).json()).toEqual({ google: false });
    const g = { ...env, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' } as Env;
    expect(await (await call(g, 'GET', '/api/auth/providers')).json()).toEqual({ google: true });
  });

  it('POST /logout deletes the session and clears the cookie (idempotent)', async () => {
    const { cookie, token } = await loginAs(env, 'bye@example.com');
    const res = await call(env, 'POST', '/api/auth/logout', { cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.setCookies.some((c) => c.startsWith('qf_session=;') && c.includes('Max-Age=0'))).toBe(true);
    const row = await env.DB.prepare('SELECT id FROM sessions WHERE id = ?').bind(await sha256Hex(token)).first();
    expect(row).toBeNull();
    expect((await call(env, 'GET', '/api/me', { cookie })).status).toBe(401);
    expect((await call(env, 'POST', '/api/auth/logout')).status).toBe(200);
  });
});
