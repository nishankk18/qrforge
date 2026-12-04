/**
 * Password unlock cookie (SPEC §6): after a correct password, a signed cookie scoped to `Path=/<slug>` keeps the
 * code open for UNLOCK_TTL_MS (12 h). The cookie is host-only (never COOKIE_DOMAIN: it must also work on customer
 * custom domains) and bound to the code id and a fingerprint of the current password hash, so changing the
 * password locks everyone out again.
 */
import { UNLOCK_TTL_MS } from '@qrforge/shared/api';
import { sha256Hex, signPayload, verifyPayload } from '../lib/crypto';

export const UNLOCK_COOKIE = 'qf_unlock';

/** Short, non-reversible fingerprint of the stored hash (the hash itself never leaves the server). */
async function fingerprint(passwordHash: string): Promise<string> {
  return (await sha256Hex(`unlock|${passwordHash}`)).slice(0, 16);
}

/** Every value of `name` in a Cookie header (several can exist when paths differ). */
export function cookieValues(header: string | null | undefined, name: string): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim());
  }
  return out;
}

/** Signed token for the cookie value (base64url + '.' + signature → cookie-safe). */
export async function createUnlockToken(
  secret: string,
  codeId: string,
  passwordHash: string,
): Promise<string> {
  return signPayload(secret, { c: codeId, f: await fingerprint(passwordHash) }, UNLOCK_TTL_MS);
}

/** True when the request carries a valid, unexpired unlock cookie for this code and password. */
export async function isUnlocked(
  secret: string,
  cookieHeader: string | null | undefined,
  codeId: string,
  passwordHash: string,
): Promise<boolean> {
  const values = cookieValues(cookieHeader, UNLOCK_COOKIE).slice(0, 5);
  if (!values.length) return false;
  const f = await fingerprint(passwordHash);
  for (const v of values) {
    const data = await verifyPayload<{ c: string; f: string }>(secret, v);
    if (data && data.c === codeId && data.f === f) return true;
  }
  return false;
}

/** `Set-Cookie` value: host-only, HttpOnly, SameSite=Lax, Path=/<slug>, Secure on https. */
export function unlockCookie(token: string, slug: string, secure: boolean): string {
  const maxAge = Math.floor(UNLOCK_TTL_MS / 1000);
  return [
    `${UNLOCK_COOKIE}=${token}`,
    `Path=/${encodeURIComponent(slug)}`,
    `Max-Age=${maxAge}`,
    `Expires=${new Date(Date.now() + UNLOCK_TTL_MS).toUTCString()}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}
