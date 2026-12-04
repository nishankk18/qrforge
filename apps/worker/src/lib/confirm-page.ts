/**
 * The sign-in confirm page served by `GET /api/auth/verify?token=` (see routes/auth.ts).
 *
 * Email security scanners (Outlook Safe Links, Mimecast, corporate proxies …) open every link in a message to check
 * it. If opening the link signed the person in, the scanner would use up the single-use token and the real click
 * would land on "link expired". So the GET only shows this page; the token is used by the POST its button sends —
 * scanners don't submit forms.
 *
 * No JavaScript: a plain `<form method="post">` with the token in a hidden field. Headers: strict CSP (nonce'd
 * <style> only, form posts only to this API and the redirect target), no framing, not indexed, never cached, and
 * the Referer (which carries the token) only ever goes to our own origin.
 */
import {
  BRAND,
  COLORS,
  FONTS,
  MAGIC_LINK_TTL_MS,
  escapeHtml as e,
  trimTrailingSlashes,
} from '@qrforge/shared';
import type { Env } from '../env';
import { bytesToBase64 } from './crypto';

export interface ConfirmPageInput {
  /** `gr***@example.com` — enough to recognise the account, not enough to harvest the address. */
  maskedEmail: string;
  /** The raw magic-link token (goes into the hidden field). */
  token: string;
}

function origin(url: string): string {
  return new URL(url).origin;
}

/** Response headers for the confirm page. `nonce` must be the one used in the page's <style>. */
export function confirmPageHeaders(env: Pick<Env, 'API_URL' | 'APP_URL'>, nonce: string): Record<string, string> {
  const csp = [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    // Chrome also checks the redirect that follows a form POST against form-action → allow the app origin too.
    `form-action ${origin(env.API_URL)} ${origin(env.APP_URL)}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
  return {
    'Content-Security-Policy': csp,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    // The URL holds the token: send it (as Referer) to our own origin only. `same-origin` also keeps the Origin
    // header on the POST (a `no-referrer` page would send `Origin: null` and fail the login-CSRF check).
    'Referrer-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };
}

export function newPageNonce(): string {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
}

/** The HTML document. Every dynamic value is escaped. */
export function renderConfirmPage(
  env: Pick<Env, 'API_URL' | 'APP_URL'>,
  input: ConfirmPageInput,
  nonce: string,
): string {
  const action = `${trimTrailingSlashes(env.API_URL)}/api/auth/verify`;
  const loginUrl = `${trimTrailingSlashes(env.APP_URL)}/app/login`;
  const minutes = Math.round(MAGIC_LINK_TTL_MS / 60_000);
  const title = `Sign in to ${BRAND.name}`;
  const css = `
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:32px 16px;background:${COLORS.paper};color:${COLORS.body};font:16px/1.5 ${FONTS.system}}
.brand{display:flex;align-items:center;gap:10px;color:${COLORS.ink};font-weight:700;font-size:20px;text-decoration:none}
.mark{display:grid;grid-template-columns:repeat(2,10px);gap:4px}
.mark i{display:block;width:10px;height:10px;border:2.5px solid ${COLORS.ink}}
.mark i.dot{border:0;background:${COLORS.accent};width:7px;height:7px;margin:1.5px}
.card{width:100%;max-width:420px;background:${COLORS.surface};border:1px solid ${COLORS.line};border-radius:16px;padding:32px 28px}
h1{margin:0 0 8px;color:${COLORS.ink};font-size:24px;line-height:1.25}
.who{margin:0 0 24px}
.who strong{color:${COLORS.ink};word-break:break-all}
button{display:block;width:100%;min-height:48px;border:0;border-radius:10px;background:${COLORS.accent};color:#fff;font:600 16px/1 ${FONTS.system};cursor:pointer}
button:hover{background:${COLORS.accentInk}}
button:focus-visible{outline:2px solid ${COLORS.accent};outline-offset:3px}
.note{margin:16px 0 0;font-size:14px;color:${COLORS.muted}}
a{color:${COLORS.accentInk}}
a:focus-visible{outline:2px solid ${COLORS.accent};outline-offset:2px}
`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="same-origin">
<title>${e(title)}</title>
<style nonce="${e(nonce)}">${css}</style>
</head>
<body>
<span class="brand"><span class="mark" aria-hidden="true"><i></i><i></i><i></i><i class="dot"></i></span>${e(BRAND.name)}</span>
<main class="card">
<h1>${e(title)}</h1>
<p class="who">You are signing in as <strong>${e(input.maskedEmail)}</strong>.</p>
<form method="post" action="${e(action)}">
<input type="hidden" name="token" value="${e(input.token)}">
<button type="submit">Sign in</button>
</form>
<p class="note">This extra step stops email security scanners from using up your one-time link. The link expires ${e(minutes)} minutes after it was sent.</p>
<p class="note">Not you, or didn't ask to sign in? Just close this page. <a href="${e(loginUrl)}">Go to the sign-in page</a></p>
</main>
</body>
</html>`;
}
