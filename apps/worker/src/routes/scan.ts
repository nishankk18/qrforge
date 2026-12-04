/**
 * Public scan path (owner: W-SCAN) — SPEC §6, §7 (public routes), §8.
 *
 * `scanRoutes` is mounted LAST at `/` in src/index.ts: it is the catch-all for short links on every host.
 * `/api/*`, `/f/*` and `/health` never reach it.
 *
 *   GET  /                    short host (and API host) → 302 APP_URL; custom domain → 404 page
 *   GET  /:slug               redirect / landing page / paused, expired, unavailable, password page
 *   GET  /:slug?preview=1     owner preview: no scan recorded, framable by APP_URL (see `handleScan`); a workspace
 *                             whose plan has ended shows the same expired page as everyone else
 *   POST /:slug/unlock        password form → 303 back with a signed per-slug cookie (12 h)
 *   GET  /:slug/contact.vcf   vCard 3.0 download (vcard codes)
 *   GET  /:slug/event.ics     iCalendar download (event codes)
 *   POST /:slug/feedback      star rating form (feedback codes)
 *   *                         friendly 404 page
 *
 * Host routing: SHORT_URL host → slug lookup (globally unique). Any other host → `domains` (status active) → the
 * slug within that domain's org. The API host (production) only redirects `/` to the app: landing pages are never
 * served from the origin that holds the session cookie.
 *
 * Hot path budget (free plan: 10 ms CPU): cached row + cached plan (caches.default, 60 s), a few regexes, one
 * template string; scan recording runs in ctx.waitUntil.
 */
import {
  appStoreTarget,
  appendUtm,
  dynamicTargetUrl,
  isHostedType,
  isQrTypeId,
  isSafeHttpUrl,
  parseStoredRules,
  safeParseContent,
  type AppStoreContent,
  type PlanInfo,
  type QrTypeId,
  type Rules,
} from '@qrforge/shared';
import { FeedbackInputSchema, UnlockInputSchema } from '@qrforge/shared/api';
import { PixelsSchema, UtmSchema, hasPixels, type Pixels, type Utm } from '@qrforge/shared/tracking';
import { captureException } from '../lib/sentry';
import { Hono, type Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { isAdminUser } from '../lib/context';
import { pbkdf2Verify } from '../lib/crypto';
import { first, parseJson, run, type CodeRow } from '../lib/db';
import { newId } from '../lib/ids';
import { checkRateLimit, clientIp, ipKey } from '../lib/ratelimit';
import { getSessionTokens, lookupSession } from '../lib/session';
import {
  apiHost,
  codeMetaOf,
  defaultShortHost,
  getPlanCached,
  lookupCode,
  type Defer,
  type ScanHost,
} from '../scan/cache';
import { icsResponse, vcardResponse } from '../scan/downloads';
import { footerHtml, httpHref, newNonce } from '../scan/html';
import { renderLanding, type FeedbackView } from '../scan/landing';
import {
  STATUS_COPY,
  htmlResponse,
  interstitialDocument,
  landingDocument,
  passwordDocument,
  redirectCardDocument,
  statusDocument,
  type StatusKind,
} from '../scan/pages';
import { recordScan, shouldRecord } from '../scan/record';
import {
  evaluateBlock,
  parseAcceptLanguage,
  resolveRuleTarget,
  smartRuleNames,
  type Block,
} from '../scan/resolve';
import { parseUserAgent } from '../scan/ua';
import { createUnlockToken, isUnlocked, unlockCookie } from '../scan/unlock';
import { createViewToken, verifyViewToken } from '../scan/viewtoken';

export const scanRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

/** Generated slugs are 7-char base62; custom slugs 3–32 of [A-Za-z0-9_-]. Anything else never hits D1. */
const SLUG_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Max accepted form body (unlock / feedback). */
const MAX_FORM_BYTES = 16 * 1024;

// ───────────────────────── request context ─────────────────────────

type HostInfo = ScanHost | { kind: 'api'; host: string };

function classifyHost(env: Env, url: URL): HostInfo {
  const host = url.host.toLowerCase();
  if (host === defaultShortHost(env)) return { kind: 'short', host };
  if (host === apiHost(env)) return { kind: 'api', host };
  return { kind: 'custom', host: url.hostname.toLowerCase() };
}

interface ScanRequest {
  c: Ctx;
  env: Env;
  url: URL;
  slug: string;
  host: HostInfo;
  nonce: string;
  now: number;
  preview: boolean;
  /** Absolute short link as scanned (report links). */
  shortUrl: string;
  defer: Defer;
}

function deferFor(c: Ctx): Defer {
  return (promise) => {
    const safe = promise.catch((err) => console.error('scan background task failed', err));
    try {
      c.executionCtx.waitUntil(safe);
    } catch {
      // No execution context (unit use): the promise just runs detached.
    }
  };
}

function makeRequest(c: Ctx, slug: string): ScanRequest {
  const url = new URL(c.req.url);
  return {
    c,
    env: c.env,
    url,
    slug,
    host: classifyHost(c.env, url),
    nonce: newNonce(),
    now: Date.now(),
    preview: url.searchParams.get('preview') === '1',
    shortUrl: `${url.origin}/${slug}`,
    defer: deferFor(c),
  };
}

// ───────────────────────── responses ─────────────────────────

interface StatusOptions {
  framed?: boolean;
  branding?: boolean;
  notes?: string[];
}

function statusResponse(r: ScanRequest, kind: StatusKind, o: StatusOptions = {}): Response {
  const html = statusDocument(kind, {
    env: r.env,
    nonce: r.nonce,
    branding: o.branding,
    shortUrl: SLUG_RE.test(r.slug) ? r.shortUrl : null,
    notes: o.notes,
  });
  return htmlResponse(html, {
    env: r.env,
    nonce: r.nonce,
    status: STATUS_COPY[kind].status,
    framed: o.framed,
  });
}

function passwordResponse(
  r: ScanRequest,
  o: { branding: boolean; status: number; error?: string; framed?: boolean; notes?: string[] },
): Response {
  const html = passwordDocument({
    env: r.env,
    nonce: r.nonce,
    slug: r.slug,
    branding: o.branding,
    error: o.error,
    notes: o.notes,
  });
  return htmlResponse(html, { env: r.env, nonce: r.nonce, status: o.status, framed: o.framed });
}

function blockKind(block: Block): StatusKind {
  if (block.kind === 'paused') return 'paused-owner';
  if (block.reason === 'plan') return 'expired-plan';
  return block.reason === 'date' ? 'expired-date' : 'expired-limit';
}

/** Location header value: URL-normalised (percent-encodes anything a header cannot carry). */
function locationValue(target: string): string {
  try {
    return new URL(target).href;
  } catch {
    return encodeURI(target);
  }
}

/** SPEC §8.3: 302 + no-store + no-referrer-when-downgrade. */
function redirectResponse(target: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: locationValue(target),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer-when-downgrade',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Sends the visitor on: a plain 302, or the pixel interstitial when tracking pixels are configured. */
function sendTo(r: ScanRequest, target: string, pixels: Pixels | null): Response {
  if (!pixels) return redirectResponse(target);
  return htmlResponse(interstitialDocument(locationValue(target), pixels, r.nonce), {
    env: r.env,
    nonce: r.nonce,
    pixels,
  });
}

function seeOther(path: string, headers: Record<string, string> = {}): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store', ...headers },
  });
}

// ───────────────────────── loading & gates ─────────────────────────

type Loaded =
  | { ok: false; response: Response }
  | {
      ok: true;
      code: CodeRow;
      plan: PlanInfo;
      rules: Rules;
      block: Block | null;
      /** Password set and no valid unlock cookie. */
      locked: boolean;
      branding: boolean;
    };

interface LoadOptions {
  /**
   * Page-view token from the landing page (sub-resources only: contact.vcf, event.ics, feedback). When valid, the
   * scan-limit gate is skipped — the page view that brought the visitor here already passed it and counted the scan.
   */
  viewToken?: string | null;
}

/**
 * Resolves host + slug to a code and evaluates the SPEC §6 gates in order:
 * blocked → trashed/missing → plan none (expired page) → paused → expiry / scan limit → password.
 * Every public route of a code (page, redirect, unlock, vcf, ics, feedback) goes through here.
 */
async function load(r: ScanRequest, opts: LoadOptions = {}): Promise<Loaded> {
  if (r.host.kind === 'api' || !SLUG_RE.test(r.slug)) {
    return { ok: false, response: statusResponse(r, 'not-found') };
  }
  const code = await lookupCode(r.env, r.host, r.slug, r.defer);
  if (!code) return { ok: false, response: statusResponse(r, 'not-found') };
  if (code.status === 'blocked')
    return { ok: false, response: statusResponse(r, 'unavailable', { framed: r.preview }) };
  if (code.deleted_at !== null && code.deleted_at !== undefined) {
    return { ok: false, response: statusResponse(r, 'not-found') };
  }
  if (!isQrTypeId(code.type)) return { ok: false, response: statusResponse(r, 'error') };
  // Blocklist backstop: a destination host that is on the admin blocklist (e.g. written in a form the retroactive
  // sweep could not match) makes the code unavailable, whatever its status column says.
  if (codeMetaOf(code)?.blockedHost) {
    return { ok: false, response: statusResponse(r, 'unavailable', { framed: r.preview }) };
  }

  const plan = await getPlanCached(r.env, code.org_id, r.defer);
  // The workspace's plan has ended: every dynamic code of it shows the expired page (410) — redirects, landing pages,
  // downloads, forms, unlocks and owner previews alike (no member bypass) — and nothing is recorded. A code a member
  // paused keeps its paused page. Renewing switches it back on within the plan cache TTL (at once in the colo that
  // handled the webhook / admin change).
  if (plan.plan === 'none') {
    const kind: StatusKind = code.status === 'paused' ? 'paused-owner' : 'expired-plan';
    return { ok: false, response: statusResponse(r, kind, { framed: r.preview }) };
  }
  let rules = parseStoredRules(code.rules);
  let scanCount = code.scan_count;
  if (typeof rules.scanLimit === 'number') {
    if (opts.viewToken && (await verifyViewToken(r.env.SESSION_SECRET, code.id, opts.viewToken, r.now))) {
      rules = { ...rules, scanLimit: null };
    } else {
      // The cached row's scan_count can be up to 60 s old; re-read it only for codes that actually have a scan
      // limit. A failing read (D1 outage / daily quota) falls back to the cached count instead of a 500 page.
      try {
        const fresh = await first<{ scan_count: number }>(
          r.env.DB,
          'SELECT scan_count FROM qr_codes WHERE id = ?',
          code.id,
        );
        scanCount = fresh?.scan_count ?? scanCount;
      } catch (err) {
        console.warn('scan: fresh scan_count read failed; using the cached count', err instanceof Error ? err.message : err);
      }
    }
  }
  const block = evaluateBlock(code, plan, rules, scanCount, r.now);
  const locked =
    !!rules.passwordHash &&
    !(await isUnlocked(r.env.SESSION_SECRET, r.c.req.header('Cookie'), code.id, rules.passwordHash));
  return { ok: true, code, plan, rules, block, locked, branding: !plan.features.removeBranding };
}

/**
 * Preview bypass: members of the code's workspace (and staff) may look behind the paused / expired / password gates
 * from the dashboard. Everyone else sees exactly what visitors see — `?preview=1` must never be a way around a
 * password or an expiry date.
 */
async function viewerCanBypass(c: Ctx, orgId: string): Promise<boolean> {
  let session: Awaited<ReturnType<typeof lookupSession>> = null;
  for (const token of getSessionTokens(c)) {
    session = await lookupSession(c.env, token);
    if (session) break;
  }
  if (!session) return false;
  if (isAdminUser(c.env, session.user)) return true;
  const row = await first<{ ok: number }>(
    c.env.DB,
    'SELECT 1 AS ok FROM memberships WHERE org_id = ? AND user_id = ?',
    orgId,
    session.user.id,
  );
  return !!row;
}

function previewNotes(block: Block | null, locked: boolean): string[] {
  const notes: string[] = [];
  // (An ended plan never gets here: load() answers with the expired page for everyone, members included.)
  if (block?.kind === 'paused') {
    notes.push('This code is paused, so visitors see a "paused" page instead.');
  } else if (block?.kind === 'expired') {
    notes.push('This code has expired, so visitors see an "expired" page instead.');
  }
  if (locked) notes.push('Visitors must enter the password first.');
  return notes;
}

// ───────────────────────── content helpers ─────────────────────────

/**
 * Parsed content when it still validates, else the raw JSON (templates read it defensively). Rows from the scan cache
 * were validated once when the cache was filled (codeMetaOf), so the zod pass does not run on every scan.
 */
function readContent(code: CodeRow): unknown {
  const raw = parseJson<unknown>(code.content, {});
  const meta = codeMetaOf(code);
  if (meta) return raw; // valid → stored content IS the parsed output (validated + transformed on write); invalid → raw
  const parsed = safeParseContent(code.type, raw);
  return parsed.success ? parsed.data : raw;
}

function readPixels(json: string | null): Pixels | null {
  const parsed = PixelsSchema.safeParse(parseJson<unknown>(json, null));
  return parsed.success && hasPixels(parsed.data) ? parsed.data : null;
}

function readUtm(json: string | null): Utm | null {
  const parsed = UtmSchema.safeParse(parseJson<unknown>(json, null));
  return parsed.success ? parsed.data : null;
}

/** Redirect destinations we are willing to send people to. */
function isAllowedTarget(url: string): boolean {
  return isSafeHttpUrl(url) || /^(mailto|tel|sms):[^\s<>"'\\]+$/i.test(url);
}

function defaultTarget(type: QrTypeId, content: unknown, utm: Utm | null): string | null {
  try {
    const target = dynamicTargetUrl(type, content as never, utm);
    return target && isAllowedTarget(target) ? target : null;
  } catch {
    return null;
  }
}

/** Types whose landing page links to its own sub-resources (they carry a page-view token). */
const SUBRESOURCE_TYPES = new Set<string>(['vcard', 'event', 'feedback']);

/** A page-view token for the page's contact.vcf / event.ics / feedback form (only codes with a scan limit need it). */
async function viewTokenFor(r: ScanRequest, code: CodeRow): Promise<string | null> {
  if (!SUBRESOURCE_TYPES.has(code.type)) return null;
  if (typeof parseStoredRules(code.rules).scanLimit !== 'number') return null;
  return createViewToken(r.env.SESSION_SECRET, code.id, r.now);
}

/** Visitor's IANA time zone from Cloudflare (null in local dev). */
function visitorTimeZone(c: Ctx): string | null {
  const tz = (c.req.raw as Request & { cf?: { timezone?: unknown } }).cf?.timezone;
  return typeof tz === 'string' && tz.length <= 64 ? tz : null;
}

/** Queues scan recording (never for previews, HEAD requests, prefetches or bots). */
function scheduleRecord(r: ScanRequest, code: CodeRow, plan: PlanInfo, variant: string): void {
  if (r.preview || !shouldRecord(r.c.req.raw)) return;
  const cf = (r.c.req.raw as Request & { cf?: { country?: string; region?: string; city?: string } }).cf;
  const ip = clientIp(r.c);
  const event = {
    codeId: code.id,
    orgId: code.org_id,
    ts: r.now,
    ip,
    userAgent: r.c.req.header('User-Agent') ?? '',
    lang: parseAcceptLanguage(r.c.req.header('Accept-Language'))[0] ?? null,
    cf,
    variant,
    scansPerMonth: plan.limits.scansPerMonth,
  };
  r.defer(
    (async () => {
      // Throttle RECORDING, never the redirect: one client looping on a code can't burn the D1 write quota
      // (RL_SCAN = 20 recorded scans per code per IP (/64) per minute and location; the rest still redirect).
      if (!(await checkRateLimit(r.env.RL_SCAN, `scan:${code.id}:${ipKey(ip)}`))) return;
      await recordScan(r.env, event);
    })(),
  );
}

/** Reads a small application/x-www-form-urlencoded body (null when missing, too big or another type). */
async function readForm(req: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded/i.test(req.headers.get('Content-Type') ?? '')) return null;
  if (Number(req.headers.get('Content-Length') ?? 0) > MAX_FORM_BYTES) return null;
  if (!req.body) return new URLSearchParams();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FORM_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new URLSearchParams(new TextDecoder().decode(bytes));
}

// ───────────────────────── GET /:slug ─────────────────────────

async function handleScan(c: Ctx): Promise<Response> {
  const r = makeRequest(c, c.req.param('slug') ?? '');
  const loaded = await load(r);
  if (!loaded.ok) return loaded.response;
  const { code, plan, rules, block, locked, branding } = loaded;

  let notes: string[] = [];
  if (block || locked) {
    const bypass = r.preview && (await viewerCanBypass(c, code.org_id));
    if (!bypass) {
      if (block) return statusResponse(r, blockKind(block), { framed: r.preview, branding });
      return passwordResponse(r, { branding, status: 200, framed: r.preview });
    }
    notes = previewNotes(block, locked);
  }

  const content = readContent(code);
  // UTM + pixels need the utmPixels feature, smart rules need smartRedirects (a downgrade switches them off;
  // password / expiry keep being enforced whatever the plan — they fail closed).
  const tracking = plan.features.utmPixels;
  const pixels = tracking && !r.preview ? readPixels(code.pixels) : null;
  const utm = tracking ? readUtm(code.utm) : null;
  const footer = footerHtml({ branding, shortUrl: r.shortUrl, env: r.env });

  // App stores: straight to the visitor's store; unknown devices without a fallback see both buttons.
  if (code.type === 'appstore' && !r.preview) {
    const os = parseUserAgent(c.req.header('User-Agent')).os;
    const target = httpHref(appStoreTarget(content as AppStoreContent, os));
    if (target) {
      scheduleRecord(r, code, plan, os === 'iOS' ? 'ios' : os === 'Android' ? 'android' : 'fallback');
      return sendTo(r, target, pixels);
    }
  }

  // Hosted landing pages.
  if (isHostedType(code.type)) {
    const landing = renderLanding(code.type, content, {
      env: r.env,
      slug: r.slug,
      nonce: r.nonce,
      now: r.now,
      viewToken: await viewTokenFor(r, code),
      timeZone: visitorTimeZone(c),
    });
    if (landing) {
      scheduleRecord(r, code, plan, 'page');
      const html = landingDocument(landing, { nonce: r.nonce, notes, footer, pixels });
      return htmlResponse(html, { env: r.env, nonce: r.nonce, framed: r.preview, pixels });
    }
  }

  // Redirect types. Smart rules only apply to `url` codes (SPEC §6).
  let target: string | null = null;
  let variant = 'default';
  if (code.type === 'url' && plan.features.smartRedirects && !r.preview) {
    const ua = parseUserAgent(c.req.header('User-Agent'));
    const cf = (c.req.raw as Request & { cf?: { country?: string } }).cf;
    const hit = resolveRuleTarget(rules, {
      now: r.now,
      country: typeof cf?.country === 'string' ? cf.country : null,
      os: ua.os,
      device: ua.device,
      langs: parseAcceptLanguage(c.req.header('Accept-Language')),
      random: Math.random,
    });
    if (hit) {
      target = appendUtm(hit.url, utm);
      variant = hit.variant;
    }
  }
  target ??= defaultTarget(code.type, content, utm);
  if (!target) return statusResponse(r, 'error', { framed: r.preview, branding });

  if (r.preview) {
    const ruleNames = code.type === 'url' && plan.features.smartRedirects ? smartRuleNames(rules) : [];
    const html = redirectCardDocument({
      nonce: r.nonce,
      target: locationValue(target),
      ruleNames,
      notes,
      footer,
    });
    return htmlResponse(html, { env: r.env, nonce: r.nonce, framed: true });
  }

  scheduleRecord(r, code, plan, variant);
  return sendTo(r, target, pixels);
}

// ───────────────────────── POST /:slug/unlock ─────────────────────────

async function handleUnlock(c: Ctx): Promise<Response> {
  const r = makeRequest(c, c.req.param('slug') ?? '');
  const loaded = await load(r);
  if (!loaded.ok) return loaded.response;
  const { code, rules, block, branding } = loaded;
  if (block) return statusResponse(r, blockKind(block), { branding });

  const back = `/${encodeURIComponent(r.slug)}`;
  if (!rules.passwordHash) return seeOther(back);

  // Two limits, both before the (CPU-heavy) PBKDF2 check: per client (IPv6 keyed on its /64, so rotating addresses
  // inside one allocation does not help) and per code whatever the IP (RL_UNLOCK), so a distributed guesser is
  // bounded too.
  const [perClient, perCode] = await Promise.all([
    checkRateLimit(r.env.RL_PUBLIC, `public:unlock:${r.slug}:${ipKey(clientIp(c))}`),
    checkRateLimit(r.env.RL_UNLOCK, `unlock:${code.id}`),
  ]);
  if (!perClient || !perCode) {
    return passwordResponse(r, {
      branding,
      status: 429,
      error: 'Too many tries. Please wait a minute, then try again.',
    });
  }
  const form = await readForm(c.req.raw);
  const parsed = UnlockInputSchema.safeParse({ password: form?.get('password') ?? '' });
  if (!parsed.success) return passwordResponse(r, { branding, status: 400, error: 'Enter the password.' });

  if (!(await pbkdf2Verify(parsed.data.password, rules.passwordHash))) {
    return passwordResponse(r, { branding, status: 403, error: "That password isn't right. Try again." });
  }
  const token = await createUnlockToken(r.env.SESSION_SECRET, code.id, rules.passwordHash);
  return seeOther(back, { 'Set-Cookie': unlockCookie(token, r.slug, r.url.protocol === 'https:') });
}

// ───────────────────────── downloads ─────────────────────────

/** Shared gate for the download routes: same rules as the page, and the code must be of `type`. */
async function loadForDownload(
  c: Ctx,
  type: 'vcard' | 'event',
): Promise<{ r: ScanRequest; code: CodeRow; data: unknown } | Response> {
  const r = makeRequest(c, c.req.param('slug') ?? '');
  const loaded = await load(r, { viewToken: c.req.query('v') ?? null });
  if (!loaded.ok) return loaded.response;
  const { code, block, locked, branding } = loaded;
  if (code.type !== type) return statusResponse(r, 'not-found');
  if (block) return statusResponse(r, blockKind(block), { branding });
  if (locked) return seeOther(`/${encodeURIComponent(r.slug)}`);
  const parsed = safeParseContent(type, parseJson<unknown>(code.content, {}));
  if (!parsed.success) return statusResponse(r, 'error', { branding });
  return { r, code, data: parsed.data };
}

async function handleVcf(c: Ctx): Promise<Response> {
  const res = await loadForDownload(c, 'vcard');
  if (res instanceof Response) return res;
  return vcardResponse(res.r.env, res.data as Parameters<typeof vcardResponse>[1]);
}

async function handleIcs(c: Ctx): Promise<Response> {
  const res = await loadForDownload(c, 'event');
  if (res instanceof Response) return res;
  return icsResponse(res.data as Parameters<typeof icsResponse>[0], res.code.id, res.r.now);
}

// ───────────────────────── POST /:slug/feedback ─────────────────────────

async function handleFeedback(c: Ctx): Promise<Response> {
  const r = makeRequest(c, c.req.param('slug') ?? '');
  // The form carries the page-view token (hidden field "v"), so it is read before the gates.
  const form = await readForm(c.req.raw);
  const loaded = await load(r, { viewToken: form?.get('v') ?? null });
  if (!loaded.ok) return loaded.response;
  const { code, block, locked, branding } = loaded;
  if (code.type !== 'feedback') return statusResponse(r, 'not-found');
  if (block) return statusResponse(r, blockKind(block), { branding });
  if (locked) return seeOther(`/${encodeURIComponent(r.slug)}`);

  const content = readContent(code) as { askEmail?: unknown };
  const footer = footerHtml({ branding, shortUrl: r.shortUrl, env: r.env });
  const viewToken = await viewTokenFor(r, code);
  const render = (view: FeedbackView, status: number) => {
    const landing = renderLanding('feedback', content, {
      env: r.env,
      slug: r.slug,
      nonce: r.nonce,
      now: r.now,
      feedback: view,
      viewToken,
    })!;
    return htmlResponse(landingDocument(landing, { nonce: r.nonce, notes: [], footer }), {
      env: r.env,
      nonce: r.nonce,
      status,
    });
  };

  if (!(await checkRateLimit(r.env.RL_PUBLIC, `public:feedback:${r.slug}:${ipKey(clientIp(c))}`))) {
    return render({ state: 'form', error: 'Too many tries. Please wait a minute, then try again.' }, 429);
  }
  if (!form) return render({ state: 'form', error: 'Something went wrong. Please try again.' }, 400);

  const values = {
    rating: form.get('rating') ?? '',
    comment: form.get('comment') ?? '',
    email: form.get('email') ?? '',
  };
  // Honeypot: bots fill every field. Pretend it worked, store nothing.
  if (form.get('website')) return render({ state: 'thanks' }, 200);

  const parsed = FeedbackInputSchema.safeParse({
    rating: values.rating,
    comment: values.comment,
    email: content.askEmail === true ? values.email : undefined,
    website: '',
  });
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    const error =
      field === 'rating'
        ? 'Pick a star rating.'
        : field === 'email'
          ? 'Enter a valid email address, or leave it empty.'
          : (parsed.error.issues[0]?.message ?? 'Please check the form.');
    return render({ state: 'form', error, values }, 400);
  }

  await run(
    r.env.DB,
    'INSERT INTO feedback (id, code_id, org_id, rating, comment, email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    code.id,
    code.org_id,
    parsed.data.rating,
    parsed.data.comment ?? null,
    content.askEmail === true ? (parsed.data.email ?? null) : null,
    r.now,
  );
  return render({ state: 'thanks' }, 200);
}

// ───────────────────────── routes ─────────────────────────

function notFoundPage(c: Ctx): Response {
  const nonce = newNonce();
  return htmlResponse(statusDocument('not-found', { env: c.env, nonce }), { env: c.env, nonce, status: 404 });
}

// Pages are HTML: never let an exception fall through to the JSON API error handler.
scanRoutes.onError((err, c) => {
  console.error('scan route error', c.req.method, c.req.path, err);
  captureException(err);
  const nonce = newNonce();
  return htmlResponse(statusDocument('error', { env: c.env, nonce }), { env: c.env, nonce, status: 500 });
});

scanRoutes.get(
  '/robots.txt',
  () =>
    new Response('User-agent: *\nDisallow: /\n', {
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=86400' },
    }),
);

scanRoutes.get('/', (c) => {
  const host = classifyHost(c.env, new URL(c.req.url));
  if (host.kind === 'custom') return notFoundPage(c);
  return c.redirect(c.env.APP_URL, 302);
});

scanRoutes.get('/:slug', handleScan);
scanRoutes.get('/:slug/', handleScan);
scanRoutes.post('/:slug/unlock', handleUnlock);
scanRoutes.get('/:slug/contact.vcf', handleVcf);
scanRoutes.get('/:slug/event.ics', handleIcs);
scanRoutes.post('/:slug/feedback', handleFeedback);
scanRoutes.all('*', notFoundPage);
