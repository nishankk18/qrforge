/**
 * Cloudflare Turnstile (free bot check) for the anonymous forms that send email: magic-link sign-in and the public
 * support form. Enabled only when TURNSTILE_SECRET_KEY is set; the web forms then render the widget and send its
 * token as `turnstileToken` (or the widget's default form field `cf-turnstile-response`).
 *
 * Fails CLOSED on a missing/invalid token and OPEN (logged) when Cloudflare's siteverify endpoint itself cannot be
 * reached — the per-IP limits and the global email budget still apply then.
 */
import type { Env } from '../env';
import { HttpError } from './http';

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5_000;

export function turnstileEnabled(env: Pick<Env, 'TURNSTILE_SECRET_KEY'>): boolean {
  return !!env.TURNSTILE_SECRET_KEY;
}

/** Throws 403 `forbidden` unless `token` is a valid Turnstile token (no-op when Turnstile is not configured). */
export async function assertTurnstile(
  env: Pick<Env, 'TURNSTILE_SECRET_KEY'>,
  token: string | null | undefined,
  ip: string | null,
): Promise<void> {
  if (!env.TURNSTILE_SECRET_KEY) return;
  const fail = () =>
    new HttpError('forbidden', 'Please complete the "I am human" check and try again.', {
      fields: { turnstileToken: 'Complete the check.' },
    });
  if (!token || token.length > 4096) throw fail();
  const body = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
  if (ip && ip !== 'unknown') body.set('remoteip', ip);
  let data: { success?: boolean; 'error-codes'?: string[] };
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = (await res.json()) as typeof data;
  } catch (err) {
    console.error('[turnstile] siteverify unreachable; allowing the request', err instanceof Error ? err.message : err);
    return;
  }
  if (data.success !== true) {
    console.warn('[turnstile] token rejected', (data['error-codes'] ?? []).join(','));
    throw fail();
  }
}
