/**
 * Public files (owner: W-CODES), mounted at `/f`: `GET|HEAD /f/<key>` streams an R2 object.
 *
 * - Only customer uploads (`o/<orgId>/<id>.<ext>`) are public. Support-ticket attachments (`t/…`) and anything else
 *   → 404 (staff fetch those through the admin API).
 * - Content-Type comes from the metadata stored at upload time (sniffed from the bytes), never from the key.
 * - Keys are immutable (a new upload = a new key): `Cache-Control: public, max-age=31536000, immutable`, ETag and
 *   `If-None-Match` → 304.
 * - Single byte ranges (`Range: bytes=…`) → 206, which Safari needs to play MP3/MP4 on landing pages.
 * - `?dl=<file name>` → `Content-Disposition: attachment` with that (sanitised) name. Landing pages are served from
 *   the short-link host, so the HTML `download` attribute is ignored on these cross-origin links; this makes their
 *   "Download" buttons really download.
 * - Plain GETs are kept in this colo's Worker cache (caches.default, 1 day) so repeat views don't read R2 again.
 *   Worker responses are not CDN-cached, so every asset still costs a Worker request: for image-heavy landing pages
 *   set FILES_PUBLIC_URL (R2 custom domain + Cache Rule, docs/SELF_HOSTING.md) so assets bypass the Worker entirely.
 * - src/index.ts adds CORS `*`, `nosniff`, CORP cross-origin and a sandboxing CSP for SVG/XML on every /f response.
 * - Files taken offline by staff (lib/quarantine.ts) live under `q/` and are never served.
 * - Files of a workspace whose plan has ended → 410, checked BEFORE the colo cache (the org's plan is cached 60 s,
 *   scan/cache.ts), so a cached copy can't outlive the expiry by more than that. Renewing brings them back the same way.
 *   If the plan can't be read at all (D1 outage and no stale copy of it in this colo) the file is served.
 */
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { HttpError } from '../lib/http';
import { getPlanCached } from '../scan/cache';

export const filesRoutes = new Hono<AppEnv>();

/** `o/<orgId>/<id>.<ext>` — the only public key shape (ids are nanoid/url-safe). */
export const PUBLIC_KEY_REGEX = /^o\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5}$/;

const IMMUTABLE = 'public, max-age=31536000, immutable';
/** How long this colo's Worker cache keeps a file (short, so a takedown converges even without a zone purge). */
const EDGE_CACHE_SECONDS = 86_400;
/** Larger files are streamed from R2 every time (no point filling the colo cache with videos). */
const EDGE_CACHE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * `Content-Disposition: attachment` for `?dl=<name>`: an ASCII fallback name (quotes, slashes and control characters
 * replaced) plus the exact UTF-8 name (RFC 6266 / 5987). Null when no usable name remains.
 */
export function attachmentDisposition(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f"\\/]+/g, '_').replace(/^[.\s]+/, '').trim().slice(0, 120);
  if (!name) return null;
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/[%;]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${rfc5987(name)}`;
}

/** encodeURIComponent plus the characters RFC 5987 does not allow unescaped. */
function rfc5987(v: string): string {
  return encodeURIComponent(v).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function edgeCache(): Cache | null {
  try {
    return (globalThis as { caches?: { default?: Cache } }).caches?.default ?? null;
  } catch {
    return null;
  }
}

export function isPublicFileKey(key: string): boolean {
  return PUBLIC_KEY_REGEX.test(key);
}

function fileNotFound(): HttpError {
  return new HttpError('not_found', 'File not found.', { headers: { 'Cache-Control': 'no-store' } });
}

/** 410 for the files of a workspace whose plan has ended. */
function fileGone(): HttpError {
  return new HttpError('not_found', 'This file is no longer available.', {
    status: 410,
    headers: { 'Cache-Control': 'no-store' },
  });
}

/**
 * True when the workspace owning `o/<orgId>/…` has no plan any more (unknown workspaces count as ended). Uses the scan
 * path's plan cache (60 s, stale copy for D1 outages); fails open when the plan can't be read at all.
 */
async function orgPlanEnded(c: Context<AppEnv>, orgId: string): Promise<boolean> {
  try {
    const plan = await getPlanCached(c.env, orgId, (task) => {
      const safe = task.catch(() => undefined);
      try {
        c.executionCtx.waitUntil(safe);
      } catch {
        // no execution context (unit use): the cache write just runs detached
      }
    });
    return plan.plan === 'none';
  } catch (err) {
    console.warn('[files] plan unavailable; serving the file', err instanceof Error ? err.message : err);
    return false;
  }
}

export type ByteRange = { offset: number; length: number };

/**
 * Parses a single `bytes=` range against the object size. Returns null when the header should be ignored (absent,
 * multi-range or malformed — the full file is sent) and 'unsatisfiable' for ranges outside the file (→ 416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange | null | 'unsatisfiable' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    // suffix range: last N bytes
    const suffix = Number(m[2]);
    if (suffix === 0) return 'unsatisfiable';
    const length = Math.min(suffix, size);
    return { offset: size - length, length };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return 'unsatisfiable';
  return { offset: start, length: end - start + 1 };
}

/** RFC 9110 weak comparison of an If-None-Match header with an ETag. */
function etagMatches(ifNoneMatch: string, etag: string): boolean {
  if (ifNoneMatch.trim() === '*') return true;
  const strip = (t: string) => t.trim().replace(/^W\//, '');
  const target = strip(etag);
  return ifNoneMatch.split(',').some((t) => strip(t) === target);
}

function baseHeaders(obj: R2Object): Headers {
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
  headers.set('Cache-Control', IMMUTABLE);
  headers.set('ETag', obj.httpEtag);
  headers.set('Last-Modified', obj.uploaded.toUTCString());
  headers.set('Accept-Ranges', 'bytes');
  return headers;
}

async function serveFile(c: Context<AppEnv>): Promise<Response> {
  const key = c.req.param('key') ?? '';
  if (!isPublicFileKey(key)) throw fileNotFound();
  // Expired workspace: gone, whatever this colo's cache still holds (checked before the cache lookup below).
  if (await orgPlanEnded(c, key.split('/')[1])) throw fileGone();
  const bucket = c.env.FILES;
  const isHead = c.req.method === 'HEAD';
  const ifNoneMatch = c.req.header('If-None-Match');
  const rangeHeader = c.req.header('Range');
  const disposition = attachmentDisposition(c.req.query('dl'));
  const withDisposition = (headers: Headers) => {
    if (disposition) headers.set('Content-Disposition', disposition);
    return headers;
  };

  // Plain GETs: this colo's cache first (keyed by the URL, so ?dl=… variants are separate entries).
  const cache = !isHead && !ifNoneMatch && !rangeHeader ? edgeCache() : null;
  const cacheKey = new URL(c.req.url).toString();
  if (cache) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) {
      const res = new Response(hit.body, hit);
      res.headers.set('Cache-Control', IMMUTABLE);
      return res;
    }
  }

  // Conditional / range requests need the size and ETag first (a cheap metadata read).
  if (isHead || ifNoneMatch || rangeHeader) {
    const meta = await bucket.head(key);
    if (!meta) throw fileNotFound();
    const headers = withDisposition(baseHeaders(meta));
    if (ifNoneMatch && etagMatches(ifNoneMatch, meta.httpEtag)) {
      headers.delete('Content-Type');
      return new Response(null, { status: 304, headers });
    }
    const range = parseRange(rangeHeader, meta.size);
    if (range === 'unsatisfiable') {
      headers.set('Content-Range', `bytes */${meta.size}`);
      headers.delete('Content-Type');
      return new Response(null, { status: 416, headers });
    }
    if (isHead) {
      headers.set('Content-Length', String(range ? range.length : meta.size));
      return new Response(null, { status: 200, headers });
    }
    if (range) {
      const obj = await bucket.get(key, { range });
      if (!obj) throw fileNotFound();
      headers.set('Content-Length', String(range.length));
      headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${meta.size}`);
      return new Response(obj.body, { status: 206, headers });
    }
  }

  const obj = await bucket.get(key);
  if (!obj) throw fileNotFound();
  const headers = withDisposition(baseHeaders(obj));
  headers.set('Content-Length', String(obj.size));
  if (!cache || obj.size > EDGE_CACHE_MAX_BYTES) return new Response(obj.body, { status: 200, headers });

  const [forClient, forCache] = obj.body.tee();
  const cacheHeaders = new Headers(headers);
  cacheHeaders.set('Cache-Control', `public, max-age=${EDGE_CACHE_SECONDS}`);
  const put = cache
    .put(cacheKey, new Response(forCache, { status: 200, headers: cacheHeaders }))
    .catch((err) => console.warn('[files] cache put failed', err instanceof Error ? err.message : err));
  try {
    c.executionCtx.waitUntil(put);
  } catch {
    // no execution context (unit use): the put just runs detached
  }
  return new Response(forClient, { status: 200, headers });
}

filesRoutes.on(['GET', 'HEAD'], '/:key{.+}', serveFile);
