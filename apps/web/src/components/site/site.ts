/**
 * Marketing-site constants (WEB-SITE). Brand name, domain and support email come from `@qrforge/shared` BRAND;
 * origins come from the PUBLIC_* build env (see src/env.d.ts).
 *
 * Internal links always end with "/" because the site is built with `build.format: 'directory'`: on Hostinger
 * `/pricing` would otherwise cost an extra 301 to `/pricing/`.
 */
import { TRIAL_DAYS } from '@qrforge/shared/plans';
import { trimTrailingSlashes } from '@qrforge/shared/utils';

/** Strips trailing slashes from an origin. */
export function trimOrigin(value: string): string {
  return trimTrailingSlashes(value.trim());
}

/** API + file origin (worker). Same default as the dashboard's API client. */
export const API_URL: string = trimOrigin(import.meta.env.PUBLIC_API_URL || 'http://localhost:8787');

/** Short-link origin (defaults to the API origin, as in dev). */
export const SHORT_URL: string = trimOrigin(import.meta.env.PUBLIC_SHORT_URL || API_URL);

/** Host shown as the short-link example in forms, e.g. `q.qrforge.example`. */
export function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin.replace(/^[a-z]+:\/\//i, '');
  }
}

/** Optional Cloudflare Turnstile site key: the contact form shows the "I am human" check only when set. */
export const TURNSTILE_SITE_KEY: string = ((import.meta.env.PUBLIC_TURNSTILE_SITE_KEY as string | undefined) ?? '').trim();

/** Optional public status page (only linked when the env var is set). */
export const STATUS_URL: string | null =
  (import.meta.env.PUBLIC_STATUS_URL as string | undefined)?.trim() || null;

// ───────────────────────── app links ─────────────────────────

export const LOGIN_URL = '/app/login';
export const SIGNUP_URL = '/app/login?signup=1';
/** Opens the wizard; the dashboard sends signed-out visitors to the login page and back. */
export const CREATE_CODE_URL = '/app/codes/new';
export const APP_URL_PATH = '/app/';

/** Sign-up link that remembers the plan picked on the pricing page. */
export function signupUrlFor(plan?: string): string {
  return plan ? `${SIGNUP_URL}&plan=${encodeURIComponent(plan)}` : SIGNUP_URL;
}

export const TRIAL_CTA_LABEL = `Start ${TRIAL_DAYS}-day free trial`;

// ───────────────────────── navigation ─────────────────────────

export interface NavLink {
  href: string;
  label: string;
}

export const PRIMARY_NAV: readonly NavLink[] = [
  { href: '/features/', label: 'Features' },
  { href: '/qr-types/', label: 'QR types' },
  { href: '/pricing/', label: 'Pricing' },
  { href: '/help/', label: 'Help' },
];

export const FOOTER_NAV: readonly NavLink[] = [
  { href: '/legal/privacy/', label: 'Privacy' },
  { href: '/legal/terms/', label: 'Terms' },
  { href: '/legal/dpa/', label: 'DPA' },
  { href: '/legal/acceptable-use/', label: 'Acceptable use' },
  { href: '/help/', label: 'Help center' },
  { href: '/help/contact/', label: 'Contact' },
];

export const CONTACT_URL = '/help/contact/';

/** Contact form pre-filled with a ticket topic. */
export function contactUrlFor(topic?: string): string {
  return topic ? `${CONTACT_URL}?topic=${encodeURIComponent(topic)}` : CONTACT_URL;
}

/** True when `current` is `href` or a page below it (for aria-current in the nav). */
export function isActivePath(current: string, href: string): boolean {
  const norm = (p: string) => (p.endsWith('/') ? p : `${p}/`);
  const c = norm(current);
  const h = norm(href);
  return h === '/' ? c === '/' : c === h || c.startsWith(h);
}

/** Adds the trailing slash used by directory-format builds (leaves files like /robots.txt alone). */
export function withTrailingSlash(path: string): string {
  if (path.endsWith('/') || /\.[a-z0-9]+$/i.test(path)) return path;
  return `${path}/`;
}

/** Shared page container (1440 px mockups with 80 px side padding). */
export const CONTAINER = 'mx-auto w-full max-w-[1440px] px-5 sm:px-8 lg:px-20';

/**
 * Long-form text (legal pages, help articles): Tailwind Typography mapped onto the design tokens.
 * Kept as one literal so Tailwind's scanner sees every class.
 */
export const PROSE =
  'prose max-w-none text-[17px] leading-[1.65] [--tw-prose-body:var(--color-ink-2)] [--tw-prose-headings:var(--color-ink)] [--tw-prose-lead:var(--color-body)] [--tw-prose-links:var(--color-accent)] [--tw-prose-bold:var(--color-ink)] [--tw-prose-counters:var(--color-muted)] [--tw-prose-bullets:var(--color-muted)] [--tw-prose-hr:var(--color-line)] [--tw-prose-quotes:var(--color-body)] [--tw-prose-quote-borders:var(--color-line-2)] [--tw-prose-captions:var(--color-muted)] [--tw-prose-code:var(--color-ink)] [--tw-prose-th-borders:var(--color-line-2)] [--tw-prose-td-borders:var(--color-line)] prose-headings:scroll-mt-6 prose-headings:font-sans prose-headings:font-semibold prose-headings:tracking-normal prose-h2:mt-10 prose-h2:mb-3 prose-h2:text-2xl prose-h3:mt-7 prose-h3:mb-2 prose-h3:text-xl prose-a:underline-offset-2 hover:prose-a:text-accent-ink prose-li:my-1 prose-code:rounded prose-code:bg-sand prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:text-[0.88em] prose-code:font-medium prose-code:before:content-none prose-code:after:content-none prose-img:rounded-card prose-img:border prose-img:border-line';
