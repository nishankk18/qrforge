/**
 * Auth routes (owner: W-AUTH), mounted at `/api/auth`. SPEC §7 "Auth & me", §9 Google OAuth.
 *
 *   POST /magic-link        {email, redirect?} → {ok:true, devLink?}   rate limited per IP and per email
 *   GET  /verify?token=     confirm page ("Sign in as an***@example.com" + button); never uses the token
 *   POST /verify            form token= from that page → uses the one-time token → session cookie → 302 APP_URL +
 *                           redirect. Origin/Referer must be the API origin (login CSRF).
 *   GET  /providers         → {google:boolean}
 *   GET  /google/start      → 302 to Google (state + PKCE verifier + nonce in a signed, short-lived cookie)
 *   GET  /google/callback   → session cookie → 302 APP_URL + redirect (errors → /app/login?error=google_failed)
 *   POST /logout            → {ok:true}
 *
 * Passwordless only (SPEC §1: no password hashing within the 10 ms CPU budget). Tokens are random 32-byte values;
 * the database only ever stores their SHA-256.
 */
import {
  MAGIC_LINK_TTL_MS,
  MagicLinkInputSchema,
  TRIAL_DAYS,
  VerifyFormSchema,
  VerifyQuerySchema,
  GoogleStartQuerySchema,
  GoogleCallbackQuerySchema,
  isSafeRedirectPath,
  type LoginErrorCode,
  type MagicLinkResponse,
  type ProvidersResponse,
} from '@qrforge/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { magicLinkEmail, welcomeEmail } from '../emails';
import { isDev, type AppEnv, type Env } from '../env';
import { sha256Hex, signPayload, timingSafeEqual, verifyPayload } from '../lib/crypto';
import { all, batch, first, run, stmt, type InviteRow, type UserRow } from '../lib/db';
import { sendEmail, sendEmailOrThrow } from '../lib/email';
import { readJson } from '../lib/http';
import { newId, randomToken } from '../lib/ids';
import {
  OAUTH_COOKIE,
  OAUTH_COOKIE_PATH,
  OAUTH_STATE_TTL_MS,
  OAuthError,
  buildGoogleAuthUrl,
  createPkcePair,
  exchangeGoogleCode,
  googleEnabled,
  verifyGoogleIdToken,
} from '../lib/oauth';
import { confirmPageHeaders, newPageNonce, renderConfirmPage } from '../lib/confirm-page';
import { enforceDailyIpCap } from '../lib/daily';
import { clientIp, enforceRateLimit, ipKey } from '../lib/ratelimit';
import { destroySession, getSessionTokens, serializeCookie, startSession } from '../lib/session';
import { assertTurnstile } from '../lib/turnstile';
import { DAY } from '../lib/time';
import { maskEmail } from './team';

export const authRoutes = new Hono<AppEnv>();

// ───────────────────────── URL helpers ─────────────────────────

/** Where the app lands after sign-in when no (valid) redirect was requested. */
export const DEFAULT_APP_PATH = '/app';

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Absolute URL inside the web app. `path` must start with '/'. */
export function appUrl(env: Pick<Env, 'APP_URL'>, path: string): string {
  return `${trimSlash(env.APP_URL)}${path}`;
}

/** `APP_URL/app/login?error=<code>` */
export function loginErrorUrl(env: Pick<Env, 'APP_URL'>, error: LoginErrorCode): string {
  return appUrl(env, `/app/login?error=${encodeURIComponent(error)}`);
}

/**
 * Sanitises a post-login redirect: only same-origin, relative paths inside the dashboard (`/app`, `/app/…`,
 * `/app?…`) survive; everything else (absolute URLs, `//host`, backslashes, `/app/../x`, `/application`) falls
 * back to `/app`. The path is resolved against APP_URL so dot-segments cannot escape `/app`.
 */
export function safeAppRedirect(env: Pick<Env, 'APP_URL'>, raw: string | null | undefined): string {
  if (!raw || !isSafeRedirectPath(raw)) return DEFAULT_APP_PATH;
  try {
    const origin = new URL(env.APP_URL).origin;
    const url = new URL(raw, origin);
    if (url.origin !== origin) return DEFAULT_APP_PATH;
    if (url.pathname !== '/app' && !url.pathname.startsWith('/app/')) return DEFAULT_APP_PATH;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return DEFAULT_APP_PATH;
  }
}

/**
 * Runs non-critical work (welcome email, …) after the response. Failures are logged, never surfaced.
 * Without an execution context (plain unit tests) the promise simply runs detached.
 */
export function runInBackground(c: Context<AppEnv>, task: Promise<unknown>, label: string): void {
  const guarded = task.catch((err) => console.error(`[background] ${label} failed`, err));
  try {
    c.executionCtx.waitUntil(guarded);
  } catch {
    // no ExecutionContext available
  }
}

// ───────────────────────── sign-in core (magic link + Google) ─────────────────────────

export interface SignInProfile {
  email: string;
  name?: string | null;
  avatarUrl?: string | null;
  /** Google account id; when given, an existing user with this sub wins over the email match. */
  googleSub?: string | null;
}

export interface SignInResult {
  user: UserRow;
  isNewUser: boolean;
  /** Personal workspace created during this sign-in (first login, or a user left without any workspace). */
  createdOrgId: string | null;
  /**
   * Orgs joined by accepting pending invites for this email. Their memberships carry `join_notice = 1` until the
   * user has seen the "You were added to …" notice (GET /me `joinedNotices`, POST /me/join-notices/dismiss).
   */
  acceptedOrgIds: string[];
}

/** Daily sign-in emails one client (IP, IPv6 /64) may request. */
export const MAGIC_LINKS_PER_IP_PER_DAY = 20;

/** "<name or email local-part>'s workspace", within the 80-char workspace-name limit. */
export function defaultWorkspaceName(name: string | null | undefined, email: string): string {
  const base = (name?.trim() || email.split('@')[0] || 'My').slice(0, 80 - "'s workspace".length);
  return `${base}'s workspace`;
}

/**
 * Finds or creates the user for a verified email, accepts every pending invite addressed to it, and makes sure
 * the user has at least one workspace (the first login creates "<name>'s workspace" with a TRIAL_DAYS trial).
 * All writes after the user row happen in one D1 batch (atomic).
 */
export async function signInUser(env: Env, profile: SignInProfile, now = Date.now()): Promise<SignInResult> {
  const db = env.DB;
  const email = profile.email.trim().toLowerCase();
  const name = profile.name?.trim().slice(0, 80) || null;
  const avatarUrl = profile.avatarUrl ?? null;
  const googleSub = profile.googleSub ?? null;

  // 1. Existing user: Google account id first (the Google email may have changed), then the verified email.
  let user: UserRow | null = null;
  if (googleSub) user = await first<UserRow>(db, 'SELECT * FROM users WHERE google_sub = ?', googleSub);
  if (!user) user = await first<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email);

  let isNewUser = false;
  if (!user) {
    const id = newId();
    // ON CONFLICT DO NOTHING: two first logins racing for the same email end up with one row.
    await run(
      db,
      `INSERT INTO users (id, email, name, avatar_url, google_sub, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      id,
      email,
      name,
      avatarUrl,
      googleSub,
      now,
      now,
    );
    user = await first<UserRow>(db, 'SELECT * FROM users WHERE email = ?', email);
    if (!user) throw new Error('user row missing after insert');
    isNewUser = user.id === id;
  } else {
    await run(
      db,
      `UPDATE users SET last_login_at = ?, name = COALESCE(name, ?), avatar_url = COALESCE(avatar_url, ?)
        WHERE id = ?`,
      now,
      name,
      avatarUrl,
      user.id,
    );
    // Link the Google account on first Google sign-in (never overwrite an existing link or steal another's).
    if (googleSub && !user.google_sub) {
      await run(
        db,
        `UPDATE users SET google_sub = ?1 WHERE id = ?2 AND google_sub IS NULL
           AND NOT EXISTS (SELECT 1 FROM users WHERE google_sub = ?1)`,
        googleSub,
        user.id,
      );
    }
    user = (await first<UserRow>(db, 'SELECT * FROM users WHERE id = ?', user.id)) ?? user;
  }
  const userId = user.id;

  // 2. Pending invites for this email (all orgs). The seat was reserved when the invite was created.
  const invites = await all<InviteRow>(
    db,
    'SELECT * FROM invites WHERE email = ? AND accepted_at IS NULL AND expires_at > ?',
    email,
    now,
  );
  // SPEC §7: pending invites are accepted at sign-in. The memberships are stamped AFTER the personal workspace
  // (below), so the user's own workspace stays the default (the active org falls back to the oldest membership) and
  // nobody lands in an inviter's workspace that merely looks like theirs; join_notice = 1 makes the app tell them
  // "You were added to <org> by <inviter>" once, with a way to leave.
  const joinedAt = now + 1;
  const statements: D1PreparedStatement[] = [];
  for (const inv of invites) {
    statements.push(
      stmt(
        db,
        `INSERT INTO memberships (org_id, user_id, role, created_at, invited_by, join_notice) VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        inv.org_id,
        userId,
        inv.role,
        joinedAt,
        inv.invited_by,
      ),
      stmt(db, 'UPDATE invites SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL', now, inv.id),
    );
  }

  // 3. Personal workspace on first login (or when the user has no workspace left at all).
  let createdOrgId: string | null = null;
  const memberships = isNewUser
    ? 0
    : ((await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', userId))?.n ?? 0);
  if (isNewUser || (memberships === 0 && invites.length === 0)) {
    createdOrgId = newId();
    statements.push(
      stmt(
        db,
        `INSERT INTO orgs (id, name, trial_ends_at, onboarding, created_at) VALUES (?, ?, ?, '{}', ?)`,
        createdOrgId,
        defaultWorkspaceName(user.name ?? name, email),
        now + TRIAL_DAYS * DAY,
        now,
      ),
      // Stamped before any invite membership: the personal workspace is the default one.
      stmt(
        db,
        `INSERT INTO memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)`,
        createdOrgId,
        userId,
        now,
      ),
    );
  }
  await batch(db, statements);

  return { user, isNewUser, createdOrgId, acceptedOrgIds: [...new Set(invites.map((i) => i.org_id))] };
}

/**
 * Replaces any session this browser already had (prevents session fixation / leftover sessions) and starts a
 * fresh one for `userId`.
 */
async function rotateSession(c: Context<AppEnv>, userId: string): Promise<void> {
  // Every qf_session value the browser sent (a host-only and a Domain= cookie can coexist after COOKIE_DOMAIN changed).
  for (const previous of getSessionTokens(c)) {
    await run(c.env.DB, 'DELETE FROM sessions WHERE id = ?', await sha256Hex(previous));
  }
  await startSession(c, userId);
}

/** Session + welcome mail + redirect: the common tail of every successful sign-in. */
async function finishSignIn(c: Context<AppEnv>, result: SignInResult, redirect: string | null | undefined) {
  if (result.isNewUser) {
    const mail = welcomeEmail({ name: result.user.name, appUrl: appUrl(c.env, '/app/codes/new') });
    runInBackground(
      c,
      sendEmail(c.env, {
        ...mail,
        to: result.user.email,
        tags: [{ name: 'category', value: 'welcome' }],
        priority: 'low',
      }),
      'welcome email',
    );
  }
  await rotateSession(c, result.user.id);
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(appUrl(c.env, safeAppRedirect(c.env, redirect)), 302);
}

// ───────────────────────── magic link ─────────────────────────

authRoutes.post('/magic-link', async (c) => {
  // Per-IP limit first (cheap, before parsing), then per-email so one address cannot be flooded from many IPs.
  await enforceRateLimit(c, 'auth', `magic:ip:${ipKey(clientIp(c))}`);
  const input = await readJson(c, MagicLinkInputSchema);
  await enforceRateLimit(c, 'auth', `magic:email:${input.email}`);
  // Every accepted request sends an email: bot check (when configured) and a daily cap per client on top of the
  // per-minute limits, so one client cannot drain the daily email budget (lib/email.ts) that everyone's sign-in needs.
  await assertTurnstile(c.env, input.turnstileToken, clientIp(c));
  await enforceDailyIpCap(
    c,
    'magic',
    MAGIC_LINKS_PER_IP_PER_DAY,
    'Too many sign-in emails were requested from your network today. Please try again tomorrow, or sign in with Google.',
  );

  const redirect = input.redirect ? safeAppRedirect(c.env, input.redirect) : null;
  const token = randomToken();
  const tokenId = await sha256Hex(token);
  const now = Date.now();
  await run(
    c.env.DB,
    'INSERT INTO auth_tokens (id, email, redirect, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    tokenId,
    input.email,
    redirect,
    now + MAGIC_LINK_TTL_MS,
    now,
  );

  const link = `${trimSlash(c.env.API_URL)}/api/auth/verify?token=${encodeURIComponent(token)}`;
  try {
    await sendEmailOrThrow(c.env, {
      ...magicLinkEmail({ url: link }),
      to: input.email,
      tags: [{ name: 'category', value: 'magic_link' }],
      priority: 'auth',
    });
  } catch (err) {
    // The user never got the link: drop the token so it cannot linger.
    await run(c.env.DB, 'DELETE FROM auth_tokens WHERE id = ?', tokenId).catch(() => undefined);
    throw err;
  }

  // Same answer whether or not an account exists (no user enumeration).
  const body: MagicLinkResponse = { ok: true };
  if (isDev(c.env)) body.devLink = link;
  return c.json(body);
});

/**
 * Magic-link landing. Only SHOWS a confirm page: email security scanners open links (GET/HEAD) but don't submit
 * forms, so they can no longer burn the single-use token. The token is looked up read-only; unknown, used or
 * expired tokens go straight to the login page with the usual "link expired" message.
 */
authRoutes.get('/verify', async (c) => {
  // HEAD (link scanners): never touch the database, never use the token.
  if (c.req.method === 'HEAD') return c.body(null, 200);

  const expired = () => c.redirect(loginErrorUrl(c.env, 'link_expired'), 302);
  const parsed = VerifyQuerySchema.safeParse(c.req.query());
  if (!parsed.success) return expired();

  const row = await first<{ email: string; expires_at: number; used_at: number | null }>(
    c.env.DB,
    'SELECT email, expires_at, used_at FROM auth_tokens WHERE id = ?',
    await sha256Hex(parsed.data.token),
  );
  if (!row || row.used_at !== null || row.expires_at <= Date.now()) return expired();

  const nonce = newPageNonce();
  const html = renderConfirmPage(c.env, { maskedEmail: maskEmail(row.email), token: parsed.data.token }, nonce);
  return c.html(html, 200, confirmPageHeaders(c.env, nonce));
});

/**
 * True when the request comes from a page on the API origin itself (the confirm page): `Origin` must equal it, or,
 * for browsers that omit Origin, the `Referer` must be on it. Anything else (another site, the web app, no header)
 * is refused, so nobody can sign a visitor into the attacker's account (login CSRF).
 */
export function fromApiOrigin(
  env: Pick<Env, 'API_URL'>,
  origin?: string | null,
  referer?: string | null,
): boolean {
  const api = new URL(env.API_URL).origin;
  if (origin) return origin === api;
  if (!referer) return false;
  try {
    return new URL(referer).origin === api;
  } catch {
    return false;
  }
}

/** The confirm page's button: uses the token (atomically, once), signs in and redirects into the app. */
authRoutes.post('/verify', async (c) => {
  c.header('Referrer-Policy', 'no-referrer');
  if (!fromApiOrigin(c.env, c.req.header('Origin'), c.req.header('Referer'))) {
    return c.redirect(loginErrorUrl(c.env, 'link_blocked'), 302);
  }
  const expired = () => c.redirect(loginErrorUrl(c.env, 'link_expired'), 302);

  let token: unknown;
  try {
    const body = await c.req.parseBody();
    token = body.token;
  } catch {
    return expired();
  }
  const parsed = VerifyFormSchema.safeParse({ token });
  if (!parsed.success) return expired();

  const now = Date.now();
  // Atomic single use: only one request can flip used_at, and only while the token is still valid.
  const row = await first<{ email: string; redirect: string | null }>(
    c.env.DB,
    `UPDATE auth_tokens SET used_at = ?1
      WHERE id = ?2 AND used_at IS NULL AND expires_at > ?1
      RETURNING email, redirect`,
    now,
    await sha256Hex(parsed.data.token),
  );
  if (!row) return expired();

  const result = await signInUser(c.env, { email: row.email }, now);
  return finishSignIn(c, result, row.redirect);
});

// ───────────────────────── Google ─────────────────────────

authRoutes.get('/providers', (c) => {
  const body: ProvidersResponse = { google: googleEnabled(c.env) };
  return c.json(body);
});

interface OAuthState extends Record<string, unknown> {
  /** state */
  s: string;
  /** PKCE verifier */
  v: string;
  /** OIDC nonce */
  n: string;
  /** sanitised redirect path */
  r: string;
}

function oauthCookie(env: Env, value: string, maxAgeSec: number): string {
  return serializeCookie(env, OAUTH_COOKIE, value, { maxAgeSec, path: OAUTH_COOKIE_PATH, sameSite: 'Lax' });
}

authRoutes.get('/google/start', async (c) => {
  if (!googleEnabled(c.env)) return c.redirect(loginErrorUrl(c.env, 'google_failed'), 302);
  try {
    await enforceRateLimit(c, 'auth', `google:ip:${ipKey(clientIp(c))}`);
  } catch {
    // This is a browser navigation: show the login page with a message instead of a JSON 429.
    return c.redirect(loginErrorUrl(c.env, 'google_failed'), 302);
  }

  const q = GoogleStartQuerySchema.safeParse(c.req.query());
  const redirect = safeAppRedirect(c.env, q.success ? q.data.redirect : undefined);
  const { verifier, challenge } = await createPkcePair();
  const state = randomToken(24);
  const nonce = randomToken(24);
  const payload: OAuthState = { s: state, v: verifier, n: nonce, r: redirect };
  const signed = await signPayload(c.env.SESSION_SECRET, payload, OAUTH_STATE_TTL_MS);

  // SameSite=Lax is required: the callback is a top-level cross-site GET navigation from accounts.google.com.
  c.header('Set-Cookie', oauthCookie(c.env, signed, OAUTH_STATE_TTL_MS / 1000), { append: true });
  c.header('Referrer-Policy', 'no-referrer');
  return c.redirect(buildGoogleAuthUrl(c.env, { state, codeChallenge: challenge, nonce }), 302);
});

authRoutes.get('/google/callback', async (c) => {
  if (c.req.method === 'HEAD') return c.body(null, 200);
  const saved = getCookie(c, OAUTH_COOKIE);
  // The state cookie is single use: clear it whatever happens next.
  c.header('Set-Cookie', oauthCookie(c.env, '', 0), { append: true });

  try {
    if (!googleEnabled(c.env)) throw new OAuthError('not_configured');
    const q = GoogleCallbackQuerySchema.safeParse(c.req.query());
    if (!q.success) throw new OAuthError('state', 'invalid callback query');
    if (q.data.error) throw new OAuthError('denied', `Google returned error=${q.data.error}`);

    const state = await verifyPayload<OAuthState>(c.env.SESSION_SECRET, saved);
    if (
      !state ||
      typeof state.s !== 'string' ||
      typeof state.v !== 'string' ||
      typeof state.n !== 'string' ||
      !q.data.state ||
      !q.data.code ||
      !timingSafeEqual(state.s, q.data.state)
    ) {
      throw new OAuthError('state', 'missing or mismatched state');
    }

    const tokens = await exchangeGoogleCode(c.env, q.data.code, state.v);
    const profile = verifyGoogleIdToken(c.env, tokens.id_token ?? '', { nonce: state.n });
    const result = await signInUser(c.env, {
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
      googleSub: profile.sub,
    });
    return await finishSignIn(c, result, typeof state.r === 'string' ? state.r : null);
  } catch (err) {
    if (err instanceof OAuthError) {
      console.warn(`[auth] Google sign-in failed: ${err.reason}: ${err.message}`);
      return c.redirect(loginErrorUrl(c.env, err.reason === 'unverified' ? 'google_unverified' : 'google_failed'), 302);
    }
    // Unexpected (e.g. database) errors: still a browser navigation, so land on the login page.
    console.error('[auth] Google callback error', err);
    return c.redirect(loginErrorUrl(c.env, 'google_failed'), 302);
  }
});

// ───────────────────────── logout ─────────────────────────

/** Idempotent: deletes the current session row (if any) and clears the cookie. */
authRoutes.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true as const });
});
