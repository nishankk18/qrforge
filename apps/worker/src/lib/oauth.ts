/**
 * Google OAuth 2.0 / OpenID Connect (authorization code + PKCE S256). SPEC §9.
 *
 * Flow (routes/auth.ts):
 *   /google/start    → createPkcePair() + random state/nonce, stored in a short-lived signed HttpOnly cookie,
 *                      302 to buildGoogleAuthUrl()
 *   /google/callback → check state against the cookie, exchangeGoogleCode() (sends the PKCE verifier),
 *                      verifyGoogleIdToken() → GoogleProfile
 *
 * Only `fetch` + Web Crypto; no SDK.
 */
import { trimTrailingSlashes } from '@qrforge/shared';
import type { Env } from '../env';
import { bytesToBase64Url, fromUtf8, base64UrlToBytes, timingSafeEqual, utf8 } from './crypto';
import { randomToken } from './ids';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
/** Both spellings are documented by Google for the `iss` claim. */
export const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'] as const;
export const GOOGLE_SCOPES = 'openid email profile';

/** Name of the short-lived cookie holding state + PKCE verifier + nonce (signed with SESSION_SECRET). */
export const OAUTH_COOKIE = 'qf_oauth';
/** Path the OAuth cookie is scoped to (start + callback live under it). */
export const OAUTH_COOKIE_PATH = '/api/auth/google';
/** How long the user has to finish the Google consent screen. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** Clock skew tolerated when checking `exp` / `iat`. */
const CLOCK_SKEW_MS = 60 * 1000;

/** Google sign-in is offered only when both client id and secret are configured. */
export function googleEnabled(env: Pick<Env, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): boolean {
  return !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET;
}

/** Redirect URI registered in the Google console: `${API_URL}/api/auth/google/callback`. */
export function googleRedirectUri(env: Pick<Env, 'API_URL'>): string {
  return `${trimTrailingSlashes(env.API_URL)}/api/auth/google/callback`;
}

/** Why a Google sign-in failed. `unverified` maps to its own login error message; everything else is generic. */
export type OAuthErrorReason =
  | 'not_configured'
  | 'denied'
  | 'state'
  | 'exchange'
  | 'id_token'
  | 'issuer'
  | 'audience'
  | 'expired'
  | 'nonce'
  | 'unverified';

export class OAuthError extends Error {
  constructor(
    readonly reason: OAuthErrorReason,
    message?: string,
  ) {
    super(message ?? `Google sign-in failed (${reason})`);
    this.name = 'OAuthError';
  }
}

// ───────────────────────── PKCE ─────────────────────────

/** RFC 7636 S256 challenge for a verifier: base64url(SHA-256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(verifier))));
}

/** New PKCE pair. The verifier is 43 chars of base64url (32 random bytes) — within RFC 7636's 43–128. */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomToken(32);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

/** Authorization URL for the consent screen. */
export function buildGoogleAuthUrl(
  env: Pick<Env, 'GOOGLE_CLIENT_ID' | 'API_URL'>,
  p: { state: string; codeChallenge: string; nonce: string; loginHint?: string },
): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID ?? '');
  url.searchParams.set('redirect_uri', googleRedirectUri(env));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_SCOPES);
  url.searchParams.set('state', p.state);
  url.searchParams.set('nonce', p.nonce);
  url.searchParams.set('code_challenge', p.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('prompt', 'select_account');
  if (p.loginHint) url.searchParams.set('login_hint', p.loginHint);
  return url.toString();
}

// ───────────────────────── token exchange ─────────────────────────

export interface GoogleTokenResponse {
  access_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

/** Exchanges the authorization code (with the PKCE verifier) for tokens. Throws OAuthError('exchange'). */
export async function exchangeGoogleCode(
  env: Pick<Env, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET' | 'API_URL'>,
  code: string,
  codeVerifier: string,
): Promise<GoogleTokenResponse> {
  let res: Response;
  try {
    res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID ?? '',
        client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
        redirect_uri: googleRedirectUri(env),
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new OAuthError('exchange', `token request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    // Google returns {error, error_description}; never contains secrets, safe to log.
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    throw new OAuthError('exchange', `token endpoint returned ${res.status}: ${detail}`);
  }
  const data = (await res.json().catch(() => null)) as GoogleTokenResponse | null;
  if (!data || typeof data.id_token !== 'string') throw new OAuthError('exchange', 'no id_token in token response');
  return data;
}

// ───────────────────────── id_token ─────────────────────────

export interface GoogleIdTokenClaims {
  iss?: string;
  aud?: string | string[];
  azp?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  given_name?: string;
  picture?: string;
  nonce?: string;
  exp?: number;
  iat?: number;
}

/** Decodes a JWT payload WITHOUT verifying the signature (see verifyGoogleIdToken for why that is OK here). */
export function decodeJwtPayload<T = Record<string, unknown>>(jwt: string): T {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[1]) throw new OAuthError('id_token', 'malformed JWT');
  try {
    const payload = JSON.parse(fromUtf8(base64UrlToBytes(parts[1]))) as unknown;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('not an object');
    return payload as T;
  } catch {
    throw new OAuthError('id_token', 'undecodable JWT payload');
  }
}

export interface GoogleProfile {
  /** Stable Google account id (`sub`). */
  sub: string;
  /** Lower-cased, verified email address. */
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

/**
 * Validates the id_token claims and returns the profile.
 *
 * Signature verification is intentionally skipped: the token was received directly from Google's token endpoint
 * over TLS in exchange for a one-time code bound to our client secret and PKCE verifier (OpenID Connect Core
 * §3.1.3.7, item 6: "the TLS server validation MAY be used to validate the issuer in place of checking the token
 * signature"). Fetching Google's JWKS on every login would cost a sub-request and CPU for no extra assurance.
 * We still check iss, aud, exp/iat, nonce and email_verified, as the spec requires.
 */
export function verifyGoogleIdToken(
  env: Pick<Env, 'GOOGLE_CLIENT_ID'>,
  idToken: string,
  opts: { nonce: string; now?: number },
): GoogleProfile {
  const claims = decodeJwtPayload<GoogleIdTokenClaims>(idToken);
  const now = opts.now ?? Date.now();

  if (!claims.iss || !(GOOGLE_ISSUERS as readonly string[]).includes(claims.iss)) {
    throw new OAuthError('issuer', `unexpected issuer ${String(claims.iss)}`);
  }
  const clientId = env.GOOGLE_CLIENT_ID ?? '';
  const aud = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!clientId || !aud.includes(clientId)) throw new OAuthError('audience', 'id_token audience mismatch');
  // With several audiences the authorized party must be us (OIDC Core §3.1.3.7 items 4–5).
  if (aud.length > 1 && claims.azp !== clientId) throw new OAuthError('audience', 'id_token azp mismatch');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 + CLOCK_SKEW_MS <= now) {
    throw new OAuthError('expired', 'id_token expired');
  }
  if (typeof claims.iat === 'number' && claims.iat * 1000 - CLOCK_SKEW_MS > now) {
    throw new OAuthError('expired', 'id_token issued in the future');
  }
  if (!claims.nonce || !timingSafeEqual(claims.nonce, opts.nonce)) throw new OAuthError('nonce', 'nonce mismatch');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) {
    throw new OAuthError('id_token', 'missing sub');
  }
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !email.includes('@')) throw new OAuthError('id_token', 'missing email');
  // Google historically sent "true" as a string in some tokens.
  if (claims.email_verified !== true && claims.email_verified !== 'true') {
    throw new OAuthError('unverified', 'email not verified by Google');
  }

  const name = typeof claims.name === 'string' ? claims.name.trim().slice(0, 80) : '';
  const picture =
    typeof claims.picture === 'string' && /^https:\/\//i.test(claims.picture) && claims.picture.length <= 1000
      ? claims.picture
      : null;
  return { sub: claims.sub, email, name: name || null, avatarUrl: picture };
}
