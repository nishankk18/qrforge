/**
 * Auth endpoints (owner: W-AUTH). Base path `/api/auth`.
 *
 * - POST /auth/magic-link        MagicLinkInput → MagicLinkResponse   (rate limited; always ok — no user enumeration)
 * - GET  /auth/verify?token=     → small confirm page ("Sign in as an***@example.com" + button). Never uses the token,
 *                                  so email security scanners that open links can't burn it. HEAD → 200, no body.
 *                                  bad/expired/used → 302 APP_URL/app/login?error=link_expired
 * - POST /auth/verify            form `token=` from that page (Origin/Referer must be the API origin: login CSRF)
 *                                  → uses the token, sets `qf_session`, 302 to APP_URL + (redirect || '/app');
 *                                  bad/expired → 302 …?error=link_expired · wrong origin → 302 …?error=link_blocked
 * - GET  /auth/google/start?redirect=  → 302 to Google (state + PKCE in a short-lived signed cookie)
 * - GET  /auth/google/callback   → sets cookie, 302 like /verify (errors → /app/login?error=google_failed)
 * - GET  /auth/providers         → ProvidersResponse
 * - POST /auth/logout            → OkResponse
 */
import * as z from 'zod';
import { isSafeRedirectPath } from '../utils';

/** Relative path inside the web app, e.g. "/app/codes/abc". Anything unsafe is dropped. */
export const RedirectPathSchema = z
  .string()
  .max(512)
  .optional()
  .transform((v) => (v && isSafeRedirectPath(v) ? v : undefined));

export const MagicLinkInputSchema = z.object({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
  redirect: RedirectPathSchema,
  /** Cloudflare Turnstile token; required only when the API has TURNSTILE_SECRET_KEY set. */
  turnstileToken: z.string().max(4096).optional(),
});
export type MagicLinkInput = z.input<typeof MagicLinkInputSchema>;

export interface MagicLinkResponse {
  ok: true;
  /** Only when ENVIRONMENT=development: the sign-in link, so local dev works without email. */
  devLink?: string;
}

export const VerifyQuerySchema = z.object({ token: z.string().min(10).max(200) });

export const GoogleStartQuerySchema = z.object({ redirect: RedirectPathSchema });

/** `GET /auth/google/callback?code&state` (or `?error=access_denied` when the user cancels). */
export const GoogleCallbackQuerySchema = z.object({
  code: z.string().max(2048).optional(),
  state: z.string().max(2048).optional(),
  error: z.string().max(200).optional(),
});

export interface ProvidersResponse {
  google: boolean;
}

/** `POST /auth/verify` form body (sent by the confirm page that `GET /auth/verify` renders). */
export const VerifyFormSchema = VerifyQuerySchema;

/** Magic-link lifetime. */
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
/** Login page error codes passed as `?error=`. */
export const LOGIN_ERRORS = {
  link_expired: 'That sign-in link has expired or was already used. Request a new one.',
  link_blocked: 'That sign-in could not be confirmed. Open the link from your email again and press “Sign in”.',
  google_failed: 'Google sign-in did not complete. Please try again.',
  google_unverified: 'Your Google email address is not verified.',
} as const;
export type LoginErrorCode = keyof typeof LOGIN_ERRORS;
