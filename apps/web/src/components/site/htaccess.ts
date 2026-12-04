/**
 * Apache / LiteSpeed config for Hostinger (`dist/.htaccess`), generated at build time by
 * `src/pages/[htaccess].ts` so the Content-Security-Policy always names the real API, short-link and PostHog
 * origins from the PUBLIC_* build env (a static file in public/ could not know them).
 *
 * What it does:
 * - HTTPS redirect (loop-safe behind Cloudflare's proxy via X-Forwarded-Proto), optional www → apex (commented)
 * - `/app/*` → `/app/index.html` when no such file exists (dashboard SPA deep links)
 * - caching: `/_astro/*` immutable for a year, HTML and Pagefind files revalidated, other static files a week
 * - gzip/deflate (+ brotli when available) for text assets
 * - security headers incl. CSP
 */

export interface HtaccessOptions {
  /** API + files origin (PUBLIC_API_URL). */
  apiUrl: string;
  /** Short-link origin (PUBLIC_SHORT_URL) — iframed by the dashboard for landing-page previews. */
  shortUrl: string;
  /** PostHog ingestion host when PUBLIC_POSTHOG_KEY is set, else null. */
  posthogHost?: string | null;
  /** PUBLIC_TURNSTILE_SITE_KEY is set: allow Cloudflare's Turnstile script and iframe. */
  turnstile?: boolean;
}

/** Origin of Cloudflare Turnstile's script and challenge iframe. */
export const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/** `scheme://host[:port]` of a URL, or null if it is not an absolute http(s) URL. */
export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** PostHog serves its lazy-loaded scripts from a sibling "-assets" host (eu.i.posthog.com → eu-assets.i.posthog.com). */
export function posthogAssetsOrigin(host: string): string | null {
  const origin = originOf(host);
  if (!origin) return null;
  const u = new URL(origin);
  const m = /^([a-z0-9-]+)\.i\.posthog\.com$/i.exec(u.hostname);
  return m ? `${u.protocol}//${m[1]}-assets.i.posthog.com` : null;
}

const unique = (items: (string | null | undefined)[]) => [...new Set(items.filter((x): x is string => !!x))];

/** The Content-Security-Policy value (single line). */
export function buildCsp(opts: HtaccessOptions): string {
  const api = originOf(opts.apiUrl);
  const short = originOf(opts.shortUrl);
  const posthog = originOf(opts.posthogHost ?? null);
  const posthogAssets = opts.posthogHost ? posthogAssetsOrigin(opts.posthogHost) : null;
  const secure = [api, short].every((o) => !o || o.startsWith('https:'));
  const turnstile = opts.turnstile ? TURNSTILE_ORIGIN : null;

  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    // 'unsafe-inline': Astro inlines small scripts and the island bootstrap; 'wasm-unsafe-eval': Pagefind search.
    ['script-src', unique(["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", posthogAssets, turnstile])],
    ['style-src', ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com']],
    ['font-src', ["'self'", 'https://fonts.gstatic.com', 'data:']],
    // uploaded logos / images come from the API; customers may also use any https logo URL
    ['img-src', unique(["'self'", 'data:', 'blob:', 'https:', api])],
    ['media-src', unique(["'self'", 'blob:', api])],
    [
      'connect-src',
      unique([
        "'self'",
        api,
        short,
        posthog,
        posthogAssets,
        'https://fonts.googleapis.com',
        'https://fonts.gstatic.com',
      ]),
    ],
    // landing-page previews (`<shortUrl>?preview=1`); https: covers customers' custom short domains
    ['frame-src', unique(["'self'", short, api, turnstile, 'https:'])],
    ['worker-src', ["'self'", 'blob:']],
    ['manifest-src', ["'self'"]],
    ['form-action', unique(["'self'", api])],
    ['frame-ancestors', ["'self'"]],
    ['base-uri', ["'self'"]],
    ['object-src', ["'none'"]],
  ];
  const parts = directives.map(([name, values]) => `${name} ${values.join(' ')}`);
  if (secure) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}

/**
 * The `Header always set Content-Security-Policy "…"` line. The value is a double-quoted Apache argument, so
 * backslashes are escaped first and double quotes second: Apache's config parser reads `\\` back as `\` and `\"` as
 * `"`, and the browser gets `csp` unchanged. (With only the quotes escaped, a backslash in the value would pair with
 * the character after it, an added escape or the closing quote, and cut the argument short or run it on.)
 */
export function cspHeaderLine(csp: string): string {
  const quoted = csp.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `Header always set Content-Security-Policy "${quoted}"`;
}

/** Full .htaccess text. */
export function buildHtaccess(opts: HtaccessOptions): string {
  return `# ${'-'.repeat(100)}
# Generated at build time by apps/web/src/pages/[htaccess].ts (template: src/components/site/htaccess.ts).
# Edit the template, not dist/.htaccess. Works on Apache 2.4 and on Hostinger's LiteSpeed.
#   API origin:        ${opts.apiUrl}
#   Short-link origin: ${opts.shortUrl}
# ${'-'.repeat(100)}

Options -Indexes -MultiViews
DirectoryIndex index.html
ErrorDocument 404 /404.html
AddDefaultCharset utf-8

<IfModule mod_mime.c>
  AddType application/manifest+json .webmanifest
  AddType image/svg+xml .svg
  AddType application/wasm .wasm
  AddType text/javascript .js .mjs
  AddCharset utf-8 .html .css .js .mjs .json .txt .xml .svg .webmanifest
</IfModule>

<IfModule mod_rewrite.c>
  RewriteEngine On

  # -- HTTPS -----------------------------------------------------------------------------------------
  # Behind Cloudflare (orange cloud) the origin may see plain HTTP; X-Forwarded-Proto prevents redirect loops.
  RewriteCond %{HTTPS} !=on
  RewriteCond %{HTTP:X-Forwarded-Proto} !=https
  RewriteCond %{HTTP_HOST} !^(localhost|127\\.0\\.0\\.1)(:[0-9]+)?$ [NC]
  RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]

  # -- Optional: www -> apex -------------------------------------------------------------------------
  # Recommended: the API only accepts requests from APP_URL, so the dashboard should live on exactly one host.
  # RewriteCond %{HTTP_HOST} ^www\\.(.+)$ [NC]
  # RewriteRule ^ https://%1%{REQUEST_URI} [L,R=301]

  # -- Cache classes (read by the Header rules below) -----------------------------------------------
  # Astro's hashed bundles never change; Pagefind files keep their names between builds.
  RewriteRule ^_astro/ - [E=QF_IMMUTABLE:1]
  RewriteRule ^pagefind/ - [E=QF_REVALIDATE:1]

  # -- Dashboard SPA: /app/* deep links -> /app/index.html unless the file exists -------------------
  RewriteCond %{REQUEST_FILENAME} !-f
  RewriteCond %{REQUEST_FILENAME} !-d
  RewriteRule ^app(/.*)?$ /app/index.html [L]
</IfModule>

# -- Compression ----------------------------------------------------------------------------------
<IfModule mod_brotli.c>
  AddOutputFilterByType BROTLI_COMPRESS text/html text/plain text/css text/xml text/javascript application/javascript application/json application/xml application/manifest+json application/wasm image/svg+xml
</IfModule>
<IfModule mod_deflate.c>
  AddOutputFilterByType DEFLATE text/html text/plain text/css text/xml text/javascript application/javascript application/json application/xml application/manifest+json application/wasm image/svg+xml
</IfModule>

<IfModule mod_headers.c>
  # -- Caching ------------------------------------------------------------------------------------
  Header set Cache-Control "public, max-age=31536000, immutable" env=QF_IMMUTABLE
  Header set Cache-Control "no-cache" env=QF_REVALIDATE
  <FilesMatch "\\.(html?|webmanifest|json|xml|txt)$">
    Header set Cache-Control "no-cache" env=!QF_IMMUTABLE
  </FilesMatch>
  <FilesMatch "\\.(js|mjs|css|wasm|pagefind|pf_meta|pf_index|pf_fragment)$">
    Header set Cache-Control "no-cache" env=!QF_IMMUTABLE
  </FilesMatch>
  <FilesMatch "\\.(svg|png|jpe?g|webp|gif|ico|avif|woff2?)$">
    Header set Cache-Control "public, max-age=604800" env=!QF_IMMUTABLE
  </FilesMatch>

  # -- Security -----------------------------------------------------------------------------------
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
  Header always set X-Frame-Options "SAMEORIGIN"
  Header always set Cross-Origin-Opener-Policy "same-origin-allow-popups"
  Header always set Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()"
  # Browsers ignore HSTS on plain-HTTP responses. Add "; includeSubDomains" once every subdomain uses HTTPS.
  Header always set Strict-Transport-Security "max-age=31536000"
  ${cspHeaderLine(buildCsp(opts))}
  Header unset X-Powered-By
</IfModule>
`;
}
