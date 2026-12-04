/**
 * Worker environment: bindings, vars and secrets (SPEC §10) + the Hono app type.
 */
import type { PlanInfo } from '@qrforge/shared';
import type { Role } from '@qrforge/shared/api';
import type { OrgRow, SessionRow, UserRow } from './lib/db';

/** Workers Rate Limiting binding (ratelimits in wrangler.jsonc). May be absent → treat as allowed. */
export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  // ── bindings
  DB: D1Database;
  FILES: R2Bucket;
  /** 5 requests / 60 s (magic links, OAuth). */
  RL_AUTH?: RateLimitBinding;
  /** 30 requests / 60 s (public forms: tickets, votes, feedback, unlock). */
  RL_PUBLIC?: RateLimitBinding;
  /** 20 / 60 s per code + client IP: scans RECORDED (redirects are never throttled) — protects the D1 write quota. */
  RL_SCAN?: RateLimitBinding;
  /** 20 / 60 s per code, any IP: password attempts on one code (bounds distributed guessing). */
  RL_UNLOCK?: RateLimitBinding;

  // ── vars
  ENVIRONMENT: 'development' | 'production' | (string & {});
  /** Web app origin, e.g. https://qrforge.example (dev: http://localhost:4321). */
  APP_URL: string;
  /** API origin, e.g. https://api.qrforge.example (dev: http://localhost:8787). */
  API_URL: string;
  /** Short-link origin, e.g. https://q.qrforge.example (dev: http://localhost:8787). */
  SHORT_URL: string;
  /** Cookie Domain attribute (e.g. ".qrforge.example"); empty = host-only. */
  COOKIE_DOMAIN?: string;
  /** "QRForge <hello@qrforge.example>" */
  EMAIL_FROM: string;
  SUPPORT_EMAIL: string;
  /** CNAME target for customer custom domains, e.g. domains.qrforge.example. */
  CUSTOM_DOMAIN_TARGET: string;
  /** 'sandbox' | 'production' */
  POLAR_SERVER?: string;
  /**
   * Emails we may send per UTC day (all categories together; default 90, below Resend's free 100/day). Lower-priority
   * mail (welcome, auto-replies, support copies, reminders) stops earlier so sign-in links keep working. Raise it on a
   * paid Resend plan.
   */
  EMAIL_DAILY_LIMIT?: string;
  /**
   * Optional public origin of the R2 bucket (custom domain, e.g. https://files.qrforge.example). When set, landing
   * pages load images/audio/video from there (edge-cached, no Worker request per asset) instead of API_URL/f/.
   * Caveat: that domain bypasses the worker, so the files of a workspace whose plan has ended stay reachable through
   * direct file links until the retention wipe deletes them (API_URL/f/ answers 410). Leave it unset unless Worker
   * requests for assets become a problem.
   */
  FILES_PUBLIC_URL?: string;
  /** Rows per CSV export request (default 5000, safe for the free plan's 10 ms CPU; follow X-Next-Cursor for more). */
  EXPORT_ROWS_PER_REQUEST?: string;
  /**
   * Expiry emails ("plan ended", "deleted in 30 days", "in 7 days") the daily cron may send per run (default 15). They
   * go out before the trial reminders and have their own cap; each email is one external subrequest.
   */
  CRON_EXPIRY_EMAILS_PER_RUN?: string;
  /** "Trial ends soon" reminders the daily cron may send per run (default 10). */
  CRON_TRIAL_EMAILS_PER_RUN?: string;
  /**
   * D1 rows (index entries included) the retention wipe may write per daily run (default 20000, a fifth of the Workers
   * Free daily 100k). Bigger workspaces are deleted over several runs. Raise it on Workers Paid.
   */
  WIPE_ROW_WRITES_PER_RUN?: string;

  // ── secrets
  /** 32+ random bytes (hex); signs cookies & hashes visitors. */
  SESSION_SECRET: string;
  RESEND_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  POLAR_ACCESS_TOKEN?: string;
  POLAR_WEBHOOK_SECRET?: string;
  POLAR_PRODUCT_STARTER_MONTH?: string;
  POLAR_PRODUCT_STARTER_YEAR?: string;
  POLAR_PRODUCT_ADVANCED_MONTH?: string;
  POLAR_PRODUCT_ADVANCED_YEAR?: string;
  POLAR_PRODUCT_PROFESSIONAL_MONTH?: string;
  POLAR_PRODUCT_PROFESSIONAL_YEAR?: string;
  SAFE_BROWSING_API_KEY?: string;
  CF_API_TOKEN?: string;
  CF_ZONE_ID?: string;
  /** Comma-separated staff emails with admin access. */
  ADMIN_EMAILS?: string;
  SENTRY_DSN?: string;
  /**
   * Cloudflare Turnstile secret. When set, the anonymous forms (magic link, public support ticket) must send a
   * Turnstile token (`turnstileToken` / `cf-turnstile-response`). Unset = no challenge (development).
   */
  TURNSTILE_SECRET_KEY?: string;
}

/** Per-request context variables set by middlewares (lib/context.ts). */
export interface AppVariables {
  /** Set by requireAuth / requireOrg / requireAdmin / optionalAuth (when logged in). */
  user?: UserRow;
  session?: SessionRow;
  /** Set by requireOrg. */
  org?: OrgRow;
  role?: Role;
  plan?: PlanInfo;
}

/** Hono generic: `new Hono<AppEnv>()`. */
export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}

export function isDev(env: Pick<Env, 'ENVIRONMENT'>): boolean {
  return env.ENVIRONMENT === 'development';
}
