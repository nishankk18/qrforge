/**
 * Session cookies (SPEC §7): `qf_session` = random 32-byte token; DB stores only SHA-256(token).
 * HttpOnly, SameSite=Lax, Secure (except development), Domain=COOKIE_DOMAIN when set, 30-day expiry,
 * sliding refresh when fewer than 15 days are left.
 *
 * Changing COOKIE_DOMAIN: a host-only and a Domain=… cookie with the same name are two different cookies, and the
 * browser sends both (older first). So every value of qf_session is tried (the first live one wins), logout and
 * failed lookups clear BOTH variants, and when both are present the live session is moved onto the current variant.
 */
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { sha256Hex } from './crypto';
import { first, run, type SessionRow, type UserRow } from './db';
import { randomToken } from './ids';
import { DAY, now as nowMs } from './time';

export const SESSION_COOKIE = 'qf_session';
export const SESSION_TTL_MS = 30 * DAY;
export const SESSION_REFRESH_BELOW_MS = 15 * DAY;

export interface SessionContext {
  session: SessionRow;
  user: UserRow;
}

/** Secure is dropped in development or when the API itself is served over plain http. */
function isSecure(env: Pick<Env, 'ENVIRONMENT' | 'API_URL'>): boolean {
  if (env.ENVIRONMENT === 'development') return false;
  return !env.API_URL?.startsWith('http://');
}

/** Generic cookie serializer with our standard attributes (HttpOnly, Lax, Path=/, Domain, Secure). */
export function serializeCookie(
  env: Pick<Env, 'ENVIRONMENT' | 'API_URL' | 'COOKIE_DOMAIN'>,
  name: string,
  value: string,
  opts: { maxAgeSec: number; path?: string; httpOnly?: boolean; sameSite?: 'Lax' | 'Strict' | 'None' },
): string {
  const parts = [`${name}=${value}`, `Path=${opts.path ?? '/'}`];
  if (opts.maxAgeSec <= 0) {
    parts.push('Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  } else {
    parts.push(
      `Max-Age=${Math.floor(opts.maxAgeSec)}`,
      `Expires=${new Date(Date.now() + opts.maxAgeSec * 1000).toUTCString()}`,
    );
  }
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${opts.sameSite ?? 'Lax'}`);
  if (env.COOKIE_DOMAIN) parts.push(`Domain=${env.COOKIE_DOMAIN}`);
  if (isSecure(env)) parts.push('Secure');
  return parts.join('; ');
}

/** `Set-Cookie` value for a session token expiring at `expiresAt`. */
export function buildSessionCookie(env: Env, token: string, expiresAt: number): string {
  return serializeCookie(env, SESSION_COOKIE, token, {
    maxAgeSec: Math.max(1, (expiresAt - Date.now()) / 1000),
  });
}

/** `Set-Cookie` value that clears the session cookie (the currently configured variant). */
export function buildClearSessionCookie(env: Env): string {
  return serializeCookie(env, SESSION_COOKIE, '', { maxAgeSec: 0 });
}

/** Clears the host-only variant (no Domain attribute), whatever COOKIE_DOMAIN says. */
export function buildClearHostOnlySessionCookie(env: Env): string {
  return serializeCookie({ ...env, COOKIE_DOMAIN: '' }, SESSION_COOKIE, '', { maxAgeSec: 0 });
}

/** Every clear cookie needed: the host-only variant, plus the Domain=COOKIE_DOMAIN variant when one is configured. */
export function buildClearSessionCookies(env: Env): string[] {
  const hostOnly = buildClearHostOnlySessionCookie(env);
  return env.COOKIE_DOMAIN ? [hostOnly, buildClearSessionCookie(env)] : [hostOnly];
}

function appendClearCookies(c: Context<AppEnv>): void {
  for (const v of buildClearSessionCookies(c.env)) c.header('Set-Cookie', v, { append: true });
}

/**
 * Creates a session row for `userId`. Returns the raw token (only ever stored in the cookie) and the
 * ready-to-send `Set-Cookie` header value.
 */
export async function createSession(
  env: Env,
  userId: string,
  userAgent?: string | null,
): Promise<{ token: string; setCookie: string; expiresAt: number; sessionId: string }> {
  const token = randomToken();
  const sessionId = await sha256Hex(token);
  const created = nowMs();
  const expiresAt = created + SESSION_TTL_MS;
  await run(
    env.DB,
    'INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    sessionId,
    userId,
    expiresAt,
    created,
    userAgent ? userAgent.slice(0, 300) : null,
  );
  return { token, setCookie: buildSessionCookie(env, token, expiresAt), expiresAt, sessionId };
}

/** Hono convenience: creates the session and appends its Set-Cookie to the response. Returns the raw token. */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<string> {
  const { token, setCookie } = await createSession(c.env, userId, c.req.header('User-Agent'));
  c.header('Set-Cookie', setCookie, { append: true });
  return token;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{20,100}$/;

/** Every well-formed qf_session value in the Cookie header, in the order the browser sent them (at most 4). */
export function getSessionTokens(c: Context<AppEnv>): string[] {
  const header = c.req.header('Cookie');
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== SESSION_COOKIE) continue;
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    if (TOKEN_RE.test(v) && !out.includes(v)) out.push(v);
    if (out.length >= 4) break;
  }
  return out;
}

/** First session token from the request cookie (or null). Prefer getSessionTokens when a stale duplicate matters. */
export function getSessionToken(c: Context<AppEnv>): string | null {
  return getSessionTokens(c)[0] ?? null;
}

type JoinedRow = UserRow & {
  s_id: string;
  s_user_id: string;
  s_expires_at: number;
  s_created_at: number;
  s_user_agent: string | null;
};

/** Looks a raw token up (no refresh, no cookie handling). Expired sessions are deleted and return null. */
export async function lookupSession(env: Env, token: string, now = nowMs()): Promise<SessionContext | null> {
  const id = await sha256Hex(token);
  const row = await first<JoinedRow>(
    env.DB,
    `SELECT s.id AS s_id, s.user_id AS s_user_id, s.expires_at AS s_expires_at, s.created_at AS s_created_at,
            s.user_agent AS s_user_agent, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
    id,
  );
  if (!row) return null;
  if (row.s_expires_at <= now) {
    await run(env.DB, 'DELETE FROM sessions WHERE id = ?', id);
    return null;
  }
  const { s_id, s_user_id, s_expires_at, s_created_at, s_user_agent, ...user } = row;
  return {
    session: {
      id: s_id,
      user_id: s_user_id,
      expires_at: s_expires_at,
      created_at: s_created_at,
      user_agent: s_user_agent,
    },
    user: user as UserRow,
  };
}

/**
 * Reads the session for this request (memoised in c.var). Applies the sliding refresh: when fewer than
 * 15 days are left, the expiry is pushed to now + 30 days and a fresh Set-Cookie is appended.
 */
export async function readSession(c: Context<AppEnv>): Promise<SessionContext | null> {
  const cachedUser = c.get('user');
  const cachedSession = c.get('session');
  if (cachedUser && cachedSession) return { user: cachedUser, session: cachedSession };

  const tokens = getSessionTokens(c);
  if (tokens.length === 0) return null;
  const now = nowMs();
  let ctx: SessionContext | null = null;
  let token = '';
  for (const t of tokens) {
    ctx = await lookupSession(c.env, t, now);
    if (ctx) {
      token = t;
      break;
    }
  }
  if (!ctx) {
    appendClearCookies(c);
    return null;
  }
  // Two cookies (host-only + Domain=): keep only the current variant, carrying the live session.
  const duplicate = tokens.length > 1 && !!c.env.COOKIE_DOMAIN;
  if (duplicate) c.header('Set-Cookie', buildClearHostOnlySessionCookie(c.env), { append: true });
  if (ctx.session.expires_at - now < SESSION_REFRESH_BELOW_MS) {
    const expiresAt = now + SESSION_TTL_MS;
    await run(c.env.DB, 'UPDATE sessions SET expires_at = ? WHERE id = ?', expiresAt, ctx.session.id);
    ctx.session.expires_at = expiresAt;
    c.header('Set-Cookie', buildSessionCookie(c.env, token, expiresAt), { append: true });
  } else if (duplicate) {
    c.header('Set-Cookie', buildSessionCookie(c.env, token, ctx.session.expires_at), { append: true });
  }
  c.set('user', ctx.user);
  c.set('session', ctx.session);
  return ctx;
}

/** Logs out the current request's session(s) (deletes the rows, clears both cookie variants). */
export async function destroySession(c: Context<AppEnv>): Promise<void> {
  for (const token of getSessionTokens(c)) {
    await run(c.env.DB, 'DELETE FROM sessions WHERE id = ?', await sha256Hex(token));
  }
  appendClearCookies(c);
}

/** Deletes every session of a user (account deletion, "log out everywhere"). */
export async function destroyAllSessions(env: Env, userId: string): Promise<void> {
  await run(env.DB, 'DELETE FROM sessions WHERE user_id = ?', userId);
}
