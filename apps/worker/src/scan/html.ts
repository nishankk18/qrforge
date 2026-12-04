/**
 * HTML plumbing for public scan pages: escaping + URL guards, theme colours, the per-response nonce, strict CSP and
 * security headers, the document shell with inline CSS built from the shared design tokens, and the footer.
 *
 * Rules every template follows:
 * - every user string goes through `e()` (text AND attributes);
 * - every href/src goes through one of the URL guards below (http(s) / mailto / tel only, R2 keys re-validated);
 * - no `style="…"` attributes (the CSP only allows the nonce'd <style> block) and no inline event handlers.
 */
import {
  BRAND,
  COLORS,
  DEFAULT_THEME_COLOR,
  FONTS,
  escapeHtml,
  isSafeHttpUrl,
  isSafeLinkUrl,
  normalizeHex,
  trimTrailingSlashes,
} from '@qrforge/shared';
import type { Pixels } from '@qrforge/shared/tracking';
import type { Env } from '../env';
import { bytesToBase64 } from '../lib/crypto';

/** HTML-escape (text and quoted attributes). */
export const e = escapeHtml;

/**
 * Web fonts on landing pages. Off by default: system fonts keep pages fast and small, and avoid sending every
 * scanner's IP address to a third party (GDPR). Flip to true to load the brand fonts from Google Fonts.
 */
export const LANDING_WEB_FONTS = false;
const GOOGLE_FONTS_CSS =
  'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,500;12..96,700&family=IBM+Plex+Sans:wght@400;500;600&display=swap';

/** 128-bit random nonce for script/style tags (one per response). */
export function newNonce(): string {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
}

// ───────────────────────── URL guards ─────────────────────────

/** Same rule as the shared `fileKey` schema: `o/<org>/<id>.<ext>` style keys, no `..`. */
const FILE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/;

function filePath(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const k = key.trim();
  if (!k || k.length > 300 || !FILE_KEY_RE.test(k) || k.includes('..')) return null;
  return k.split('/').map(encodeURIComponent).join('/');
}

/**
 * Public URL of an R2 file for pages to load (img/audio/video), or null when the key is missing/invalid:
 * `${FILES_PUBLIC_URL}/<key>` when the bucket has a public custom domain (edge-cached, no Worker request per asset —
 * docs/SELF_HOSTING.md "Serving uploads from R2 directly"), else `${API_URL}/f/<key>`.
 */
export function fileUrl(env: Pick<Env, 'API_URL' | 'FILES_PUBLIC_URL'>, key: unknown): string | null {
  const path = filePath(key);
  if (!path) return null;
  const direct = env.FILES_PUBLIC_URL?.trim();
  return direct ? `${trimTrailingSlashes(direct)}/${path}` : `${trimTrailingSlashes(env.API_URL)}/f/${path}`;
}

/** Always the Worker's `${API_URL}/f/<key>` (needed for `?dl=` attachment downloads). */
export function apiFileUrl(env: Pick<Env, 'API_URL'>, key: unknown): string | null {
  const path = filePath(key);
  return path ? `${trimTrailingSlashes(env.API_URL)}/f/${path}` : null;
}

/** Trimmed http(s) URL or null. */
export function httpHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return isSafeHttpUrl(v) ? v : null;
}

/** http(s) / mailto: / tel: link (link-list buttons) or null. */
export function linkHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return isSafeLinkUrl(v) ? v : null;
}

/** `tel:+15550100` from a free-form phone number, or null. */
export function telHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D+/g, '');
  if (digits.length < 3 || digits.length > 20) return null;
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${digits}`;
}

/** `mailto:` for a plain address, or null. */
export function mailtoHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!/^[^\s@<>"'()\\,;:]+@[^\s@<>"'()\\,;:]+\.[^\s@<>"'()\\,;:]+$/.test(v) || v.length > 254) return null;
  return `mailto:${v}`;
}

/** Google Maps search link for an address / place. */
export function mapsHref(query: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** Plain string (trimmed) or '' for anything else — templates read content defensively. */
export function s(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Array or []. */
export function arr<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

// ───────────────────────── colours ─────────────────────────

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  return (
    0.2126 * channel(parseInt(h.slice(0, 2), 16)) +
    0.7152 * channel(parseInt(h.slice(2, 4), 16)) +
    0.0722 * channel(parseInt(h.slice(4, 6), 16))
  );
}

/** WCAG contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export interface Theme {
  /** Theme colour (hero band, primary buttons). */
  color: string;
  /** Text colour on the theme colour (white or ink, whichever reads better). */
  on: string;
  /** Link / focus colour on the light page ground (theme when it has 4.5:1, else ink). */
  link: string;
}

/** Theme from `content.theme` (validated hex; anything else → default green). */
export function themeFrom(value: unknown): Theme {
  const color = (typeof value === 'string' && normalizeHex(value)) || DEFAULT_THEME_COLOR;
  const on = contrast(color, '#FFFFFF') >= contrast(color, COLORS.ink) ? '#FFFFFF' : COLORS.ink;
  const link = contrast(color, COLORS.paper2) >= 4.5 ? color : COLORS.ink;
  return { color, on, link };
}

export const DEFAULT_THEME: Theme = themeFrom(DEFAULT_THEME_COLOR);

// ───────────────────────── CSP & headers ─────────────────────────

export interface PixelHosts {
  meta: boolean;
  google: boolean;
}

export function pixelHosts(pixels: Pixels | null | undefined): PixelHosts | null {
  if (!pixels) return null;
  const meta = !!pixels.metaPixelId;
  const google = !!pixels.googleTagId;
  return meta || google ? { meta, google } : null;
}

export interface CspOptions {
  nonce: string;
  /** Origin(s) of the R2 files: API_URL, plus FILES_PUBLIC_URL when configured (space-separated). */
  apiOrigin: string;
  /** "'none'" or the APP_URL origin(s) for preview frames. */
  frameAncestors: string;
  pixels?: PixelHosts | null;
}

/** Strict CSP: nothing loads unless listed; scripts/styles only with this response's nonce. */
export function buildCsp(o: CspOptions): string {
  const script = [`'nonce-${o.nonce}'`];
  const connect: string[] = [];
  const style = [`'nonce-${o.nonce}'`];
  if (o.pixels?.meta) {
    script.push('https://connect.facebook.net');
    connect.push('https://www.facebook.com', 'https://connect.facebook.net');
  }
  if (o.pixels?.google) {
    script.push('https://www.googletagmanager.com');
    connect.push(
      'https://www.googletagmanager.com',
      'https://*.google-analytics.com',
      'https://*.analytics.google.com',
      'https://*.g.doubleclick.net',
      'https://www.google.com',
    );
  }
  if (LANDING_WEB_FONTS) style.push('https://fonts.googleapis.com');
  return [
    "default-src 'none'",
    `script-src ${script.join(' ')}`,
    `style-src ${style.join(' ')}`,
    `img-src 'self' ${o.apiOrigin} data: https:`,
    `media-src 'self' ${o.apiOrigin}`,
    LANDING_WEB_FONTS ? 'font-src https://fonts.gstatic.com' : null,
    'frame-src https://www.youtube-nocookie.com https://player.vimeo.com',
    connect.length ? `connect-src ${connect.join(' ')}` : null,
    "form-action 'self'",
    "base-uri 'none'",
    `frame-ancestors ${o.frameAncestors}`,
  ]
    .filter(Boolean)
    .join('; ');
}

/** APP_URL origin (+ its www / apex twin) for preview iframes. */
export function appFrameAncestors(env: Pick<Env, 'APP_URL'>): string {
  try {
    const u = new URL(env.APP_URL);
    const twin = u.hostname.startsWith('www.')
      ? `${u.protocol}//${u.host.slice(4)}`
      : u.hostname === 'localhost' || /^[\d.]+$/.test(u.hostname)
        ? null
        : `${u.protocol}//www.${u.host}`;
    return [u.origin, twin].filter(Boolean).join(' ');
  } catch {
    return "'none'";
  }
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/** Headers for every HTML page. `framed` = preview mode (frame-ancestors APP_URL, no X-Frame-Options). */
export function pageHeaders(csp: string, framed: boolean): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': csp,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
    'Cache-Control': 'no-store',
  };
  if (!framed) h['X-Frame-Options'] = 'DENY';
  return h;
}

// ───────────────────────── pixels ─────────────────────────

/** U+2028 / U+2029 (valid in JSON, line terminators in older JS parsers). */
const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, 'g');

/** JSON for embedding in a <script> (no `</script>` / U+2028 breakouts). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(LINE_SEPARATORS, (ch) => (ch.charCodeAt(0) === 0x2028 ? '\\u2028' : '\\u2029'));
}

const META_ID_RE = /^\d{5,20}$/;
const GTAG_ID_RE = /^(G|AW|GT|DC)-[A-Z0-9]{4,20}$/;

/** Meta pixel + Google tag snippets (nonce'd). Ids are re-validated; anything odd is dropped. */
export function pixelSnippets(pixels: Pixels | null | undefined, nonce: string): string {
  if (!pixels) return '';
  let out = '';
  if (pixels.metaPixelId && META_ID_RE.test(pixels.metaPixelId)) {
    out +=
      `<script nonce="${nonce}">!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};` +
      `if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;` +
      `s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');` +
      `fbq('init',${jsonForScript(pixels.metaPixelId)});fbq('track','PageView');</script>`;
  }
  if (pixels.googleTagId && GTAG_ID_RE.test(pixels.googleTagId)) {
    const id = pixels.googleTagId;
    out +=
      `<script nonce="${nonce}" async src="https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}"></script>` +
      `<script nonce="${nonce}">window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}` +
      `gtag('js',new Date());gtag('config',${jsonForScript(id)});</script>`;
  }
  return out;
}

// ───────────────────────── CSS ─────────────────────────

const C = COLORS;

/** Shared styles (~4 KB). Template-specific CSS is appended per page. */
export const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 ${FONTS.system};background:${C.paper2};color:${C.ink}}
img{max-width:100%}a{color:var(--link)}:focus-visible{outline:2px solid var(--link);outline-offset:2px}
.sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.page{max-width:480px;margin:0 auto;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:${C.paper2}}
.hero{background:var(--t);color:var(--on-t);padding:28px 24px;display:flex;flex-direction:column;gap:6px}
.hero a{color:var(--on-t)}.hero :focus-visible{outline-color:var(--on-t)}
.hero p{margin:0}.hero.tall{min-height:200px;justify-content:flex-end}
.hero.center{align-items:center;text-align:center;padding:36px 24px 28px}
.kicker{font-size:13px;letter-spacing:.08em;font-weight:600;text-transform:uppercase}
h1{margin:0;font-family:${FONTS.display};font-weight:700;font-size:32px;line-height:1.1;overflow-wrap:anywhere}
.hero.tall h1{font-size:38px;line-height:1.05}
h2{margin:0;font-family:${FONTS.display};font-weight:700;font-size:22px;line-height:1.2}
.main{flex:1;padding:20px;display:flex;flex-direction:column;gap:14px}
.main>p{margin:0}.center{text-align:center;align-items:center}
.card{background:${C.surface};border:1px solid ${C.line};border-radius:16px;padding:18px 20px}
.muted{color:${C.muted}}.pre{white-space:pre-line;overflow-wrap:anywhere}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;min-height:50px;padding:12px 18px;border-radius:12px;border:0;background:var(--t);color:var(--on-t);font:inherit;font-weight:600;text-decoration:none;text-align:center;cursor:pointer;width:100%;overflow-wrap:anywhere}
.btn.alt{background:${C.surface};color:${C.ink};border:1.5px solid ${C.ink}}.btn:hover{filter:brightness(.94)}
.row{display:flex;gap:10px}.row>*{flex:1 1 0;min-width:0}
.stack{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.list{list-style:none;margin:0;padding:0}.list li{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-bottom:1px solid ${C.line}}
.list li:first-child{padding-top:0}.list li:last-child{border-bottom:0;padding-bottom:0}.list .i{margin-top:2px;color:${C.muted}}
.list .lbl{display:block;font-size:13px;color:${C.muted}}.list a,.list span{overflow-wrap:anywhere}
.avatar{width:96px;height:96px;border-radius:50%;object-fit:cover;border:3px solid ${C.surface};background:${C.sand}}
.ph{display:flex;align-items:center;justify-content:center;color:${C.ink};font-size:32px;font-weight:700}
.i{flex:none}.foot{padding:16px 20px 24px;display:flex;flex-wrap:wrap;justify-content:center;gap:6px 16px;font-size:12px;color:${C.muted}}
.foot a{color:${C.muted}}.foot a:focus-visible{outline-color:${C.ink}}
.pv{margin:12px 16px 0;padding:10px 14px;border-radius:12px;background:${C.warnSoft};color:${C.warnInk};font-size:14px}
.pv p{margin:0}.err{margin:0;padding:10px 14px;border-radius:12px;background:${C.dangerSoft};color:${C.danger};font-size:14px}
.form{display:flex;flex-direction:column;gap:10px}label{font-weight:600;font-size:15px}
input,textarea{font:inherit;width:100%;padding:12px 14px;border:1.5px solid ${C.line2};border-radius:12px;background:${C.surface};color:${C.ink};min-height:48px}
input:focus-visible,textarea:focus-visible{outline:2px solid ${C.accent};outline-offset:1px}
.status{background:${C.paper}}.status .page{background:${C.paper};justify-content:center;align-items:center;text-align:center;padding:40px 28px;gap:20px}
.status .page h1{font-size:30px}.status .lead{margin:0;font-size:16px;line-height:1.55;color:${C.body};max-width:34ch}
.status .card{width:100%;margin-top:12px;padding:20px;display:flex;flex-direction:column;gap:12px}
.status .btn{--t:${C.accent};--on-t:#FFFFFF}.status a{--link:${C.accentInk}}
.badge{width:72px;height:72px;border-radius:20px;display:flex;align-items:center;justify-content:center}
.warn{background:${C.warnSoft};color:${C.warnInk}}.danger{background:${C.dangerSoft};color:${C.danger}}
.neutral{background:${C.sand};color:${C.ink}}.ok{background:${C.accentSoft};color:${C.accentInk}}
.brand{margin-top:24px;font-size:12px;color:${C.muted}}`;

// ───────────────────────── document & footer ─────────────────────────

export interface FooterOptions {
  /** "Made with QRForge" (hidden with the removeBranding feature). */
  branding: boolean;
  /** Absolute short URL of the code for the abuse report link (null = no report link). */
  shortUrl: string | null;
  env: Pick<Env, 'APP_URL'>;
}

/** Abuse report link → help-center contact form pre-filled with the code. */
export function reportUrl(env: Pick<Env, 'APP_URL'>, shortUrl: string): string {
  return `${trimTrailingSlashes(env.APP_URL)}/help/contact?topic=abuse&code=${encodeURIComponent(shortUrl)}`;
}

export function footerHtml(o: FooterOptions): string {
  const parts: string[] = [];
  if (o.branding) parts.push(`<a href="${e(BRAND.siteUrl)}">${e(BRAND.madeWith)}</a>`);
  if (o.shortUrl) parts.push(`<a href="${e(reportUrl(o.env, o.shortUrl))}">Report this page</a>`);
  return parts.length ? `<footer class="foot">${parts.join('')}</footer>` : '';
}

/** Preview-only notes (shown to the owner inside the dashboard iframe). */
export function previewNotesHtml(notes: string[]): string {
  if (!notes.length) return '';
  return `<div class="pv" role="note"><p><strong>Preview.</strong> ${notes.map(e).join(' ')}</p></div>`;
}

export interface DocumentOptions {
  title: string;
  nonce: string;
  theme: Theme;
  /** Inside <div class="page"> (header, main, footer). */
  body: string;
  /** Extra CSS for this template. */
  css?: string;
  /** Extra markup at the end of <body> (dialogs, nonce'd scripts). */
  tail?: string;
  /** Extra <head> markup (pixel snippets, meta refresh). */
  head?: string;
  bodyClass?: string;
}

/** Full HTML document. The theme colours are validated hex values, safe to inline in CSS. */
export function renderDocument(o: DocumentOptions): string {
  const fonts = LANDING_WEB_FONTS
    ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${GOOGLE_FONTS_CSS}" nonce="${o.nonce}">`
    : '';
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">` +
    `<meta name="theme-color" content="${o.theme.color}"><title>${e(o.title)}</title><link rel="icon" href="data:,">${fonts}` +
    `<style nonce="${o.nonce}">${BASE_CSS}${o.css ?? ''}:root{--t:${o.theme.color};--on-t:${o.theme.on};--link:${o.theme.link}}</style>` +
    `${o.head ?? ''}</head><body${o.bodyClass ? ` class="${e(o.bodyClass)}"` : ''}><div class="page">${o.body}</div>${o.tail ?? ''}</body></html>`
  );
}
