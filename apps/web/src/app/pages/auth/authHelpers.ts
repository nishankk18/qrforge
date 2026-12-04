/**
 * Sign-in helpers: `?redirect=` handling and `?error=` copy. Pure — unit-tested in apps/web/test/auth-helpers.test.ts.
 *
 * `redirect` values are full site paths including the SPA basename (e.g. `/app/codes/abc?tab=rules`), because the
 * worker redirects to `APP_URL + redirect` after the magic link / Google sign-in.
 */
import { isSafeRedirectPath } from '@qrforge/shared';
import { LOGIN_ERRORS, type LoginErrorCode } from '@qrforge/shared/api';

export const APP_BASENAME = '/app';

/** A safe same-site path, or undefined (drops `//evil.com`, `https://…`, backslashes, control chars). */
export function sanitizeRedirect(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (!isSafeRedirectPath(value)) return undefined;
  // never bounce back into the login page itself
  if (/^\/app\/login(?:[/?#]|$)/.test(value)) return undefined;
  return value;
}

/**
 * Where to go once signed in: an in-app router path (`/codes/abc`) or a full-page site path (`/help`).
 * Defaults to the dashboard.
 */
export function resolvePostLogin(
  redirect: string | undefined,
): { kind: 'spa'; to: string } | { kind: 'site'; href: string } {
  if (!redirect) return { kind: 'spa', to: '/' };
  if (
    redirect === APP_BASENAME ||
    redirect.startsWith(`${APP_BASENAME}/`) ||
    redirect.startsWith(`${APP_BASENAME}?`)
  ) {
    const rest = redirect.slice(APP_BASENAME.length);
    return { kind: 'spa', to: rest.startsWith('/') ? rest : `/${rest}` };
  }
  return { kind: 'site', href: redirect };
}

/** Friendly message for `?error=` (unknown codes get a generic line; never echo the raw value). */
export function loginErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code in LOGIN_ERRORS) return LOGIN_ERRORS[code as LoginErrorCode];
  return 'Sign-in did not complete. Please try again.';
}

/** Seconds a user waits before they can resend the magic link. */
export const RESEND_COOLDOWN_S = 30;
