/**
 * QRForge worker — ONE script serving:
 *   /health            liveness
 *   /api/*             JSON API (CORS for APP_URL with credentials, X-Org-Id header)
 *   /f/*               public R2 files
 *   everything else    scan handling (short links, landing pages) — mounted LAST as the catch-all
 *
 * Pass-through (Cloudflare for SaaS runs this worker on a zone-wide "*\/*" route): requests for the marketing site
 * host (APP_URL, and its www.) and certificate / hostname validation paths are handed to the origin untouched, so a
 * missing "Worker: None" route can never take the Hostinger site down and HTTP DCV for customer domains still works.
 */
import { Hono } from 'hono';
import { runCron } from './cron';
import type { AppEnv, Env } from './env';
import { apiCors, errorHandler, notFoundHandler, originGuard, publicFilesCors } from './lib/http';
import { sentryWrapped } from './lib/sentry';
import { adminRoutes } from './routes/admin';
import { analyticsRoutes } from './routes/analytics';
import { authRoutes } from './routes/auth';
import { billingRoutes } from './routes/billing';
import { codesRoutes } from './routes/codes';
import { domainsRoutes } from './routes/domains';
import { filesRoutes } from './routes/files';
import { foldersRoutes } from './routes/folders';
import { meRoutes, orgRoutes } from './routes/me';
import { scanRoutes } from './routes/scan';
import { supportRoutes } from './routes/support';
import { inviteRoutes, teamRoutes } from './routes/team';
import { templatesRoutes } from './routes/templates';
import { uploadsRoutes } from './routes/uploads';
import { webhooksRoutes } from './routes/webhooks';

export const app = new Hono<AppEnv>();

app.onError(errorHandler);
app.notFound(notFoundHandler);

/** Paths the origin / Cloudflare answer for customer hostnames (ACME HTTP-01, CA file validation, CF hostname check). */
const VALIDATION_PATH = /^\/\.well-known\/(acme-challenge|pki-validation|cf-custom-hostname-challenge)\//;

function hostOf(url: string | undefined): string | null {
  try {
    return url ? new URL(url).host.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Why a request must go to the origin instead of this worker (null = handle it here):
 * - 'site': the web app / marketing host (APP_URL or www. of it), unless that host is also one of ours (dev);
 * - 'validation': a certificate / hostname validation path on a customer (custom) hostname.
 */
export function passThroughReason(
  env: Pick<Env, 'APP_URL' | 'API_URL' | 'SHORT_URL'>,
  url: URL,
): 'site' | 'validation' | null {
  const host = url.host.toLowerCase();
  const own = new Set([hostOf(env.API_URL), hostOf(env.SHORT_URL)].filter((h): h is string => !!h));
  const app = hostOf(env.APP_URL);
  if (app && !own.has(app) && (host === app || host === `www.${app.replace(/^www\./, '')}`)) return 'site';
  if (!own.has(host) && VALIDATION_PATH.test(url.pathname)) return 'validation';
  return null;
}

app.use('*', async (c, next) => {
  if (passThroughReason(c.env, new URL(c.req.url))) return fetch(c.req.raw);
  await next();
});

app.get('/health', (c) =>
  c.json({ ok: true, service: 'qrforge-worker', environment: c.env.ENVIRONMENT, time: Date.now() }),
);

// ── API ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
app.use('/api/*', apiCors);
app.use('/api/*', originGuard);
app.use('/api/*', async (c, next) => {
  await next();
  // API responses are private and never cached by browsers/CDNs.
  if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
});

app.route('/api/auth', authRoutes);
app.route('/api/me', meRoutes);
app.route('/api/org', orgRoutes);
app.route('/api/team', teamRoutes);
app.route('/api/invites', inviteRoutes);
app.route('/api/codes', codesRoutes);
app.route('/api/folders', foldersRoutes);
app.route('/api/templates', templatesRoutes);
app.route('/api/uploads', uploadsRoutes);
app.route('/api/analytics', analyticsRoutes);
app.route('/api/billing', billingRoutes);
app.route('/api/webhooks', webhooksRoutes);
app.route('/api/domains', domainsRoutes);
app.route('/api/support', supportRoutes);
app.route('/api/admin', adminRoutes);
// Unknown API paths → JSON 404 (never fall through to the scan router).
app.all('/api/*', notFoundHandler);

// ── Public files ────────────────────────────────────────────────────────────────────────────────────────────────────
app.use('/f/*', publicFilesCors);
// User uploads are served from the API origin (which also carries the session cookie): never let the browser
// sniff them into HTML, and never run scripts inside an uploaded SVG opened directly. Safe for <img>/<audio>/PDF use.
app.use('/f/*', async (c, next) => {
  await next();
  const extra: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
  if (/svg|xml|html/i.test(c.res.headers.get('Content-Type') ?? '')) {
    extra['Content-Security-Policy'] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
  }
  try {
    for (const [k, v] of Object.entries(extra)) c.res.headers.set(k, v);
  } catch {
    // immutable headers (e.g. a passed-through fetch() response) → copy once, then set
    c.res = new Response(c.res.body, c.res);
    for (const [k, v] of Object.entries(extra)) c.res.headers.set(k, v);
  }
});
app.route('/f', filesRoutes);
app.all('/f/*', notFoundHandler);

// ── Scan handling (catch-all, MUST stay last) ──────────────────────────────────────────────────────────────────────
app.route('/', scanRoutes);

const handler: ExportedHandler<Env> = {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  scheduled: (controller, env, ctx) => {
    ctx.waitUntil(runCron(env, controller.scheduledTime));
  },
};

// Sentry is only loaded and wired in when SENTRY_DSN is configured (lib/sentry.ts; no cold-start cost otherwise).
export default {
  async fetch(request, env, ctx) {
    return env.SENTRY_DSN
      ? (await sentryWrapped(handler)).fetch!(request, env, ctx)
      : handler.fetch!(request, env, ctx);
  },
  async scheduled(controller, env, ctx) {
    return env.SENTRY_DSN
      ? (await sentryWrapped(handler)).scheduled!(controller, env, ctx)
      : handler.scheduled!(controller, env, ctx);
  },
} satisfies ExportedHandler<Env>;
