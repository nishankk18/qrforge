/**
 * W-AUTH: Google OAuth (PKCE S256 + signed state cookie) with a stubbed token endpoint (no network).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';
import { bytesToBase64Url, utf8, verifyPayload } from '../src/lib/crypto';
import type { UserRow } from '../src/lib/db';
import { devOutbox } from '../src/lib/email';
import { GOOGLE_TOKEN_URL, OAUTH_COOKIE, pkceChallenge } from '../src/lib/oauth';
import { call, createTestEnv, loginAs, resetDb, type TestEnv } from './helpers';

const CLIENT_ID = 'test-client.apps.googleusercontent.com';
const APP = 'http://localhost:4321';
const FAILED = `${APP}/app/login?error=google_failed`;

let base: TestEnv;
let env: Env;
beforeAll(async () => {
  base = await createTestEnv({ GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'test-secret' });
  env = base;
});
afterAll(async () => {
  await base?.dispose();
});
beforeEach(async () => {
  await resetDb(base);
  devOutbox.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Unsigned JWT with the given payload (the worker only reads the payload; see oauth.ts). */
function makeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) => bytesToBase64Url(utf8(JSON.stringify(o)));
  return `${enc({ alg: 'RS256', kid: 'test' })}.${enc(payload)}.${bytesToBase64Url(utf8('sig'))}`;
}

interface Started {
  state: string;
  nonce: string;
  cookieValue: string;
  location: URL;
}

async function start(redirect?: string, e: Env = env): Promise<Started> {
  const res = await call(e, 'GET', '/api/auth/google/start', { query: { redirect } });
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get('Location')!);
  const cookie = res.setCookies.find((c) => c.startsWith(`${OAUTH_COOKIE}=`))!;
  expect(cookie).toBeTruthy();
  const cookieValue = cookie.split(';')[0].slice(OAUTH_COOKIE.length + 1);
  return {
    state: location.searchParams.get('state')!,
    nonce: location.searchParams.get('nonce')!,
    cookieValue,
    location,
  };
}

interface GoogleStub {
  claims?: Record<string, unknown>;
  status?: number;
  onRequest?: (body: URLSearchParams) => void;
}

/** Stubs fetch for the Google token endpoint only; everything else (Miniflare internals) passes through. */
function stubGoogle(s: Started, stub: GoogleStub = {}) {
  const realFetch = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: 'google-sub-123',
    email: 'Grace@Example.com',
    email_verified: true,
    name: 'Grace Hopper',
    picture: 'https://lh3.googleusercontent.com/a/photo.jpg',
    nonce: s.nonce,
    iat: now,
    exp: now + 3600,
    ...stub.claims,
  };
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === GOOGLE_TOKEN_URL) {
      stub.onRequest?.(new URLSearchParams(String(init?.body ?? '')));
      if (stub.status && stub.status !== 200) {
        return new Response('{"error":"invalid_grant"}', { status: stub.status });
      }
      return Response.json({ access_token: 'at', id_token: makeJwt(claims), expires_in: 3599, token_type: 'Bearer' });
    }
    if (url.startsWith('https://')) throw new Error(`unexpected network call in test: ${url}`);
    return realFetch(input, init);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function callback(s: Started, query: Record<string, string>, cookieValue: string | null = s.cookieValue) {
  return call(env, 'GET', '/api/auth/google/callback', {
    query,
    headers: cookieValue ? { Cookie: `${OAUTH_COOKIE}=${cookieValue}` } : {},
  });
}

async function userByEmail(email: string) {
  return base.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
}

describe('GET /api/auth/google/start', () => {
  it('redirects to Google with PKCE S256, state and nonce in a signed HttpOnly cookie', async () => {
    const res = await call(env, 'GET', '/api/auth/google/start', { query: { redirect: '/app/team' } });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('Location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(loc.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(loc.searchParams.get('redirect_uri')).toBe('http://localhost:8787/api/auth/google/callback');
    expect(loc.searchParams.get('response_type')).toBe('code');
    expect(loc.searchParams.get('scope')).toBe('openid email profile');
    expect(loc.searchParams.get('code_challenge_method')).toBe('S256');

    const cookie = res.setCookies.find((c) => c.startsWith(`${OAUTH_COOKIE}=`))!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/auth/google');
    expect(cookie).toMatch(/Max-Age=600/);

    const value = cookie.split(';')[0].slice(OAUTH_COOKIE.length + 1);
    const payload = await verifyPayload<{ s: string; v: string; n: string; r: string }>(
      base.SESSION_SECRET,
      value,
    );
    expect(payload).toBeTruthy();
    expect(payload!.s).toBe(loc.searchParams.get('state'));
    expect(payload!.n).toBe(loc.searchParams.get('nonce'));
    expect(payload!.r).toBe('/app/team');
    expect(loc.searchParams.get('code_challenge')).toBe(await pkceChallenge(payload!.v));
    expect(payload!.v.length).toBeGreaterThanOrEqual(43);
  });

  it('drops unsafe redirects', async () => {
    const s = await start('https://evil.example/');
    const payload = await verifyPayload<{ r: string }>(base.SESSION_SECRET, s.cookieValue);
    expect(payload!.r).toBe('/app');
  });

  it('is disabled when Google is not configured', async () => {
    const off = { ...base, GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined } as Env;
    const res = await call(off, 'GET', '/api/auth/google/start');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(FAILED);
  });
});

describe('GET /api/auth/google/callback', () => {
  it('happy path: exchanges the code with the PKCE verifier, creates the user and signs in', async () => {
    const s = await start('/app/codes');
    const payload = await verifyPayload<{ v: string }>(base.SESSION_SECRET, s.cookieValue);
    let sent: URLSearchParams | null = null;
    const mock = stubGoogle(s, { onRequest: (b) => (sent = b) });

    const res = await callback(s, { code: 'auth-code-1', state: s.state });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${APP}/app/codes`);
    expect(res.sessionCookie).toBeTruthy();
    // state cookie cleared
    expect(res.setCookies.some((c) => c.startsWith(`${OAUTH_COOKIE}=;`) && c.includes('Max-Age=0'))).toBe(true);
    await res.flush();

    expect(mock).toHaveBeenCalledTimes(1);
    expect(sent!.get('code')).toBe('auth-code-1');
    expect(sent!.get('code_verifier')).toBe(payload!.v);
    expect(sent!.get('client_id')).toBe(CLIENT_ID);
    expect(sent!.get('client_secret')).toBe('test-secret');
    expect(sent!.get('grant_type')).toBe('authorization_code');
    expect(sent!.get('redirect_uri')).toBe('http://localhost:8787/api/auth/google/callback');

    const user = (await userByEmail('grace@example.com'))!;
    expect(user.google_sub).toBe('google-sub-123');
    expect(user.name).toBe('Grace Hopper');
    expect(user.avatar_url).toBe('https://lh3.googleusercontent.com/a/photo.jpg');
    const org = await base.DB.prepare(
      'SELECT o.name, o.trial_ends_at FROM memberships m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ?',
    )
      .bind(user.id)
      .first<{ name: string; trial_ends_at: number }>();
    expect(org!.name).toBe("Grace Hopper's workspace");
    expect(org!.trial_ends_at).toBeGreaterThan(Date.now());
    expect(devOutbox.filter((m) => /welcome/i.test(m.subject))).toHaveLength(1);
  });

  it('links to an existing account by verified email', async () => {
    const existing = await loginAs(env, 'grace@example.com', { name: 'G' });
    const s = await start();
    stubGoogle(s);
    const res = await callback(s, { code: 'c', state: s.state });
    expect(res.headers.get('Location')).toBe(`${APP}/app`);
    const user = (await userByEmail('grace@example.com'))!;
    expect(user.id).toBe(existing.userId);
    expect(user.google_sub).toBe('google-sub-123');
    expect(user.name).toBe('G'); // existing name kept
    const n = await base.DB.prepare('SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?')
      .bind(user.id)
      .first<{ n: number }>();
    expect(n!.n).toBe(1); // no extra workspace
  });

  it('prefers the linked Google account (sub) even when the Google email changed', async () => {
    const existing = await loginAs(env, 'old-address@example.com');
    await base.DB.prepare('UPDATE users SET google_sub = ? WHERE id = ?').bind('google-sub-123', existing.userId).run();
    const s = await start();
    stubGoogle(s, { claims: { email: 'new-address@example.com' } });
    const res = await callback(s, { code: 'c', state: s.state });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${APP}/app`);
    expect(await userByEmail('new-address@example.com')).toBeNull();
    const me = await call(env, 'GET', '/api/me', { cookie: res.sessionCookie! });
    expect(((await me.json()) as { user: { id: string } }).user.id).toBe(existing.userId);
  });

  it('rejects a state that does not match the cookie (CSRF) without calling Google', async () => {
    const s = await start();
    const mock = stubGoogle(s);
    const res = await callback(s, { code: 'c', state: 'forged-state' });
    expect(res.headers.get('Location')).toBe(FAILED);
    expect(res.sessionCookie).toBeNull();
    expect(mock).not.toHaveBeenCalled();
  });

  it('rejects a missing or tampered state cookie', async () => {
    const s = await start();
    const mock = stubGoogle(s);
    expect((await callback(s, { code: 'c', state: s.state }, null)).headers.get('Location')).toBe(FAILED);
    const tampered = `${s.cookieValue.slice(0, -2)}xx`;
    expect((await callback(s, { code: 'c', state: s.state }, tampered)).headers.get('Location')).toBe(FAILED);
    expect(mock).not.toHaveBeenCalled();
  });

  it('handles the user cancelling on Google', async () => {
    const s = await start();
    const res = await callback(s, { error: 'access_denied', state: s.state });
    expect(res.headers.get('Location')).toBe(FAILED);
  });

  it('handles a failing token endpoint', async () => {
    const s = await start();
    stubGoogle(s, { status: 400 });
    const res = await callback(s, { code: 'bad', state: s.state });
    expect(res.headers.get('Location')).toBe(FAILED);
    expect(res.sessionCookie).toBeNull();
  });

  it.each([
    ['wrong audience', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['wrong issuer', { iss: 'https://evil.example' }],
    ['expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ['wrong nonce', { nonce: 'replayed' }],
    ['missing sub', { sub: '' }],
  ])('rejects an id_token with %s', async (_label, claims) => {
    const s = await start();
    stubGoogle(s, { claims });
    const res = await callback(s, { code: 'c', state: s.state });
    expect(res.headers.get('Location')).toBe(FAILED);
    expect(res.sessionCookie).toBeNull();
    expect(await userByEmail('grace@example.com')).toBeNull();
  });

  it('rejects unverified Google emails with their own message', async () => {
    const s = await start();
    stubGoogle(s, { claims: { email_verified: false } });
    const res = await callback(s, { code: 'c', state: s.state });
    expect(res.headers.get('Location')).toBe(`${APP}/app/login?error=google_unverified`);
    expect(await userByEmail('grace@example.com')).toBeNull();
  });

  it('the state cookie cannot be replayed after use', async () => {
    const s = await start();
    stubGoogle(s);
    const ok = await callback(s, { code: 'c', state: s.state });
    expect(ok.sessionCookie).toBeTruthy();
    // A replay would need the cookie again; the browser dropped it, so a second callback has no cookie.
    const replay = await callback(s, { code: 'c', state: s.state }, null);
    expect(replay.headers.get('Location')).toBe(FAILED);
  });
});
