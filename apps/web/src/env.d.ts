/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** API + file origin, e.g. https://api.qrforge.example (default http://localhost:8787). */
  readonly PUBLIC_API_URL?: string;
  /** Short-link origin shown in the UI (default = PUBLIC_API_URL). */
  readonly PUBLIC_SHORT_URL?: string;
  /** Canonical site URL (sitemap, OG tags). */
  readonly PUBLIC_SITE_URL?: string;
  /** Optional PostHog project key — analytics are disabled when empty. */
  readonly PUBLIC_POSTHOG_KEY?: string;
  readonly PUBLIC_POSTHOG_HOST?: string;
  /** Optional status page URL; the "Check service status" link on /help/contact only shows when set. */
  readonly PUBLIC_STATUS_URL?: string;
  /**
   * Optional Cloudflare Turnstile site key. When set, the sign-in and contact forms show the "I am human" check; set
   * the matching TURNSTILE_SECRET_KEY on the worker (and never one without the other).
   */
  readonly PUBLIC_TURNSTILE_SITE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
