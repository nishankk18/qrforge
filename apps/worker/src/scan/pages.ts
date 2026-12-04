/**
 * Non-landing pages of the scan path — paused / expired / unavailable / not-found / error (docs/design/Paused.dc.html),
 * the password page, the preview "redirect card", the pixel interstitial — plus the HTML Response builder that adds
 * the CSP and security headers to every page.
 */
import { BRAND, trimTrailingSlashes } from '@qrforge/shared';
import type { Pixels } from '@qrforge/shared/tracking';
import type { Env } from '../env';
import {
  DEFAULT_THEME,
  appFrameAncestors,
  buildCsp,
  e,
  jsonForScript,
  originOf,
  pageHeaders,
  pixelHosts,
  pixelSnippets,
  previewNotesHtml,
  renderDocument,
} from './html';
import { icon, type IconName } from './icons';
import type { LandingPage } from './landing';

// ───────────────────────── responses ─────────────────────────

export interface HtmlResponseOptions {
  env: Pick<Env, 'API_URL' | 'APP_URL' | 'FILES_PUBLIC_URL'>;
  nonce: string;
  status?: number;
  /** Preview mode: the dashboard (APP_URL) may frame the page. */
  framed?: boolean;
  /** Pixels on the page (adds their hosts to the CSP). */
  pixels?: Pixels | null;
  /** Extra headers, e.g. Set-Cookie. */
  headers?: Record<string, string>;
}

/** HTML response with strict CSP (per-response nonce) and the standard security headers. */
export function htmlResponse(html: string, o: HtmlResponseOptions): Response {
  const csp = buildCsp({
    nonce: o.nonce,
    apiOrigin: [originOf(o.env.API_URL), o.env.FILES_PUBLIC_URL ? originOf(o.env.FILES_PUBLIC_URL) : '']
      .filter(Boolean)
      .join(' '),
    frameAncestors: o.framed ? appFrameAncestors(o.env) : "'none'",
    pixels: pixelHosts(o.pixels),
  });
  const headers = new Headers(pageHeaders(csp, !!o.framed));
  for (const [k, v] of Object.entries(o.headers ?? {})) headers.append(k, v);
  return new Response(html, { status: o.status ?? 200, headers });
}

// ───────────────────────── status pages ─────────────────────────

export type StatusKind =
  | 'expired-plan'
  | 'paused-owner'
  | 'expired-date'
  | 'expired-limit'
  | 'unavailable'
  | 'not-found'
  | 'error'
  | 'too-many';

interface StatusCopy {
  title: string;
  heading: string;
  lead: string;
  icon: IconName;
  tone: 'warn' | 'danger' | 'neutral';
  status: number;
}

/** HTTP status + copy per state. Plain, friendly, no jargon. */
export const STATUS_COPY: Record<StatusKind, StatusCopy> = {
  // The workspace's plan has ended: every dynamic code of it (redirects, landing pages, downloads, forms, previews).
  'expired-plan': {
    title: 'This QR code has expired',
    heading: 'This QR code has expired',
    lead: 'It no longer opens a page or link. If you need what it pointed to, ask the business or person who shared it.',
    icon: 'clock',
    tone: 'neutral',
    status: 410,
  },
  'paused-owner': {
    title: 'QR code paused',
    heading: 'This QR code is paused',
    lead: 'The owner has turned this code off for now. Please try again later.',
    icon: 'pause',
    tone: 'warn',
    status: 503,
  },
  'expired-date': {
    title: 'QR code expired',
    heading: 'This QR code has expired',
    lead: 'The owner set this code to stop working after a certain date.',
    icon: 'clock',
    tone: 'neutral',
    status: 410,
  },
  'expired-limit': {
    title: 'QR code expired',
    heading: 'This QR code has expired',
    lead: 'This code has been scanned as many times as its owner allowed.',
    icon: 'clock',
    tone: 'neutral',
    status: 410,
  },
  unavailable: {
    title: 'Page unavailable',
    heading: 'This page is unavailable',
    lead: 'This QR code was turned off because it broke our rules.',
    icon: 'ban',
    tone: 'danger',
    status: 410,
  },
  'not-found': {
    title: 'QR code not found',
    heading: "We can't find this QR code",
    lead: 'Check the link, or ask the person who shared it for a new one.',
    icon: 'search',
    tone: 'neutral',
    status: 404,
  },
  error: {
    title: 'Something went wrong',
    heading: 'Something went wrong',
    lead: 'Please try again in a moment.',
    icon: 'alert',
    tone: 'warn',
    status: 500,
  },
  'too-many': {
    title: 'Too many tries',
    heading: 'Too many tries',
    lead: 'Please wait a minute, then try again.',
    icon: 'clock',
    tone: 'warn',
    status: 429,
  },
};

export interface StatusPageOptions {
  env: Pick<Env, 'APP_URL'>;
  nonce: string;
  /** Show the small brand name (hidden only for owner-caused states on plans with removeBranding). */
  branding?: boolean;
  /** Short URL of the code (used for the appeal link on the "unavailable" page). */
  shortUrl?: string | null;
  notes?: string[];
}

function appLink(env: Pick<Env, 'APP_URL'>, path: string): string {
  return `${trimTrailingSlashes(env.APP_URL)}${path}`;
}

/** "Is this your code?" box for owners (per the Paused mockup). */
function ownerCard(kind: StatusKind, o: StatusPageOptions): string {
  if (kind === 'expired-plan') {
    // Deliberately APP_URL/app/billing WITHOUT ?org=<orgId> (TRUTH-05, unlike the expiry emails): the person scanning
    // is almost never the owner, and a public page has no reason to name the workspace behind a code. A signed-in
    // owner lands on Billing and picks the workspace there.
    return (
      `<div class="card"><span><strong>Is this your code?</strong> Renew your plan to switch it back on.</span>` +
      `<a class="btn" href="${e(appLink(o.env, '/app/billing'))}">Renew plan</a></div>`
    );
  }
  if (kind === 'paused-owner' || kind === 'expired-date' || kind === 'expired-limit') {
    return (
      `<div class="card"><span><strong>Is this your code?</strong></span>` +
      `<a href="${e(appLink(o.env, '/app/login'))}">Log in to change it</a></div>`
    );
  }
  if (kind === 'unavailable') {
    const q = o.shortUrl ? `&code=${encodeURIComponent(o.shortUrl)}` : '';
    return (
      `<div class="card"><span><strong>Think this is a mistake?</strong></span>` +
      `<a href="${e(appLink(o.env, `/help/contact?topic=other${q}`))}">Contact us</a></div>`
    );
  }
  return '';
}

/** Full HTML document for a status page. */
export function statusDocument(kind: StatusKind, o: StatusPageOptions): string {
  const copy = STATUS_COPY[kind];
  const body =
    previewNotesHtml(o.notes ?? []) +
    `<main class="page-main"><div class="badge ${copy.tone}">${icon(copy.icon, 32)}</div>` +
    `<h1>${e(copy.heading)}</h1><p class="lead">${e(copy.lead)}</p>${ownerCard(kind, o)}` +
    (o.branding === false ? '' : `<span class="brand">${e(BRAND.name)}</span>`) +
    `</main>`;
  return renderDocument({
    title: copy.title,
    nonce: o.nonce,
    theme: DEFAULT_THEME,
    body,
    bodyClass: 'status',
    css: '.page-main{display:flex;flex-direction:column;align-items:center;gap:20px;width:100%}',
  });
}

// ───────────────────────── password page ─────────────────────────

export interface PasswordPageOptions extends StatusPageOptions {
  slug: string;
  error?: string;
}

export function passwordDocument(o: PasswordPageOptions): string {
  const action = `/${encodeURIComponent(o.slug)}/unlock`;
  const err = o.error ? `<p class="err" id="pw-err" role="alert">${e(o.error)}</p>` : '';
  const body =
    previewNotesHtml(o.notes ?? []) +
    `<main class="page-main"><div class="badge neutral">${icon('lock', 32)}</div>` +
    `<h1>This page is protected</h1><p class="lead">Enter the password to see it.</p>` +
    `<form class="card form" method="post" action="${e(action)}">${err}` +
    `<label for="pw">Password</label>` +
    `<input id="pw" name="password" type="password" autocomplete="current-password" required maxlength="128" autofocus` +
    `${o.error ? ' aria-invalid="true" aria-describedby="pw-err"' : ''}>` +
    `<button class="btn" type="submit">Continue</button></form>` +
    (o.branding === false ? '' : `<span class="brand">${e(BRAND.name)}</span>`) +
    `</main>`;
  return renderDocument({
    title: 'Password needed',
    nonce: o.nonce,
    theme: DEFAULT_THEME,
    body,
    bodyClass: 'status',
    css: '.page-main{display:flex;flex-direction:column;align-items:center;gap:20px;width:100%}.status .form{text-align:left}',
  });
}

// ───────────────────────── landing document ─────────────────────────

export interface LandingDocumentOptions {
  nonce: string;
  notes: string[];
  /** Footer HTML (branding + report link). */
  footer: string;
  pixels?: Pixels | null;
}

/** Wraps a rendered landing template: preview notes, footer, pixel snippets. */
export function landingDocument(p: LandingPage, o: LandingDocumentOptions): string {
  return renderDocument({
    title: p.title,
    nonce: o.nonce,
    theme: p.theme,
    body: previewNotesHtml(o.notes) + p.body + o.footer,
    css: p.css,
    tail: p.tail,
    head: pixelSnippets(o.pixels, o.nonce),
  });
}

// ───────────────────────── preview card for redirect codes ─────────────────────────

export interface RedirectCardOptions {
  nonce: string;
  target: string;
  ruleNames: string[];
  notes: string[];
  footer: string;
}

/** Preview only: says where a redirect code sends people instead of redirecting inside the dashboard iframe. */
export function redirectCardDocument(o: RedirectCardOptions): string {
  const isWeb = /^https?:/i.test(o.target);
  const rules = o.ruleNames.length
    ? `<p class="muted">Smart rules can send some visitors elsewhere (${e(o.ruleNames.join(', '))}).</p>`
    : '';
  const body =
    previewNotesHtml(o.notes) +
    `<header class="hero"><span class="kicker">Redirect</span><h1>This code opens a link</h1></header>` +
    `<main class="main"><p>People who scan it go straight to:</p><div class="card target">${e(o.target)}</div>${rules}` +
    (isWeb
      ? `<a class="btn alt" href="${e(o.target)}" target="_blank" rel="noopener noreferrer">Open link</a>`
      : '') +
    `</main>${o.footer}`;
  return renderDocument({
    title: 'Redirect preview',
    nonce: o.nonce,
    theme: DEFAULT_THEME,
    body,
    css: `.target{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:14px;overflow-wrap:anywhere}`,
  });
}

// ───────────────────────── pixel interstitial ─────────────────────────

/**
 * Tiny page for redirect codes with tracking pixels: fires the pixels, then `location.replace()` after 300 ms.
 * Without JavaScript, a meta refresh (3 s) and a visible link still get people there.
 */
export function interstitialDocument(target: string, pixels: Pixels, nonce: string): string {
  let host = '';
  try {
    host = new URL(target).host;
  } catch {
    // not an absolute URL: the page says "the next page" instead
  }
  const body =
    `<main class="main center"><p>Taking you to ${host ? `<strong>${e(host)}</strong>` : 'the next page'}…</p>` +
    `<a class="btn" href="${e(target)}">Continue</a></main>`;
  return renderDocument({
    title: 'Opening…',
    nonce,
    theme: DEFAULT_THEME,
    body,
    head: `<meta http-equiv="refresh" content="3;url=${e(target)}">${pixelSnippets(pixels, nonce)}`,
    tail: `<script nonce="${nonce}">setTimeout(function(){location.replace(${jsonForScript(target)})},300)</script>`,
  });
}
