// OWNER: W-SCAN.
// Per-colo edge cache (caches.default) for the scan hot path (SPEC §8.1). Entries live 60 s; invalidation only clears
// the current colo, other colos converge within the TTL. NO KV (free tier = 1k writes/day).
//
// Cached values are plain JSON: the qr_codes row (per host + slug) and the org's effective PlanInfo (per org).
// Misses are NOT cached, so a code created a second ago (or a custom slug probed before it existed) works at once.
import {
  getEffectivePlan,
  isQrTypeId,
  parseStoredRules,
  planLapsed,
  safeParseContent,
  type PlanInfo,
} from '@qrforge/shared';
import type { Env } from '../env';
import { getOrgPlan } from '../lib/context';
import { all, first, parseJson, type CodeRow } from '../lib/db';
import { collectDestinationUrls } from '../lib/destinations';
import { findBlockedHosts } from '../lib/safety';

/** Seconds a cached code row / plan lives in a colo. */
export const SCAN_CACHE_TTL_SECONDS = 60;

/** Cache key for a code looked up by slug on a host (SHORT_URL host or a customer custom domain). */
export function codeCacheKey(host: string, slug: string): string {
  return `https://cache.internal/slug/${host.toLowerCase()}/${encodeURIComponent(slug)}`;
}

/** Cache key for an org's effective plan. */
export function planCacheKey(orgId: string): string {
  return `https://cache.internal/plan/${encodeURIComponent(orgId)}`;
}

/** Hostname of env.SHORT_URL (default short-link host). */
export function defaultShortHost(env: Env): string {
  return new URL(env.SHORT_URL).host.toLowerCase();
}

/** Host of env.API_URL (equals the short host in development). */
export function apiHost(env: Env): string {
  return new URL(env.API_URL).host.toLowerCase();
}

// ───────────────────────── low-level JSON cache ─────────────────────────

/** Schedules background work (ctx.waitUntil) — or just lets it run when there is no execution context. */
export type Defer = (promise: Promise<unknown>) => void;

const runDetached: Defer = (p) => {
  p.catch(() => {});
};

function edgeCache(): Cache | null {
  try {
    const storage = (globalThis as { caches?: CacheStorage & { default?: Cache } }).caches;
    return storage?.default ?? null;
  } catch {
    return null;
  }
}

/** Cached JSON value or undefined (never throws: a broken cache must not break redirects). */
export async function cacheGetJson<T>(key: string): Promise<T | undefined> {
  const cache = edgeCache();
  if (!cache) return undefined;
  try {
    const hit = await cache.match(key);
    return hit ? ((await hit.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** Stores a JSON value for `ttlSec` seconds (errors are logged and ignored). */
export async function cachePutJson(
  key: string,
  value: unknown,
  ttlSec = SCAN_CACHE_TTL_SECONDS,
): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.put(
      key,
      new Response(JSON.stringify(value), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttlSec}` },
      }),
    );
  } catch (err) {
    console.warn('scan cache put failed', key, err);
  }
}

/** Deletes a key in this colo's cache. */
export async function cacheDelete(key: string): Promise<void> {
  const cache = edgeCache();
  if (!cache) return;
  try {
    await cache.delete(key);
  } catch (err) {
    console.warn('scan cache delete failed', key, err);
  }
}

// ───────────────────────── cached lookups ─────────────────────────

/** Where a scan request arrived: the default short host, or a customer custom domain. */
export type ScanHost = { kind: 'short'; host: string } | { kind: 'custom'; host: string };

/**
 * Seconds a "last known good" copy of a code row / plan is kept (stale-if-error). Served ONLY when D1 fails — e.g.
 * once a Workers Free account has used its daily D1 row quota, every query errors until 00:00 UTC; printed codes
 * must keep working through that (SPEC §3 "scan limits never break printed codes").
 */
export const SCAN_STALE_TTL_SECONDS = 24 * 60 * 60;

/** Key of the long-lived fallback copy for a fresh cache key. */
export function staleCacheKey(key: string): string {
  return key.replace('https://cache.internal/', 'https://cache.internal/stale/');
}

/** Facts computed once per cache fill (not on every scan). */
export interface CodeMeta {
  /** The stored content still passes its type's schema (the landing page can skip re-validation). */
  contentValid: boolean;
  /**
   * A destination of this code (content or rule URL) uses a host on the admin blocklist. Backstop for the retroactive
   * sweep in routes/admin: whatever the sweep missed is refused here (within the 60 s cache TTL).
   */
  blockedHost: string | null;
}

interface CachedCode {
  v: 2;
  row: CodeRow;
  meta: CodeMeta;
}

/** Meta of rows returned by lookupCode (rows loaded elsewhere have none). */
const codeMetas = new WeakMap<CodeRow, CodeMeta>();

export function codeMetaOf(row: CodeRow): CodeMeta | undefined {
  return codeMetas.get(row);
}

/** Validates the content once and checks every destination host against the blocklist (one small D1 query). */
export async function computeCodeMeta(env: Env, row: CodeRow): Promise<CodeMeta> {
  const type = isQrTypeId(row.type) ? row.type : null;
  const content = parseJson<unknown>(row.content, {});
  const contentValid = !!type && safeParseContent(type, content).success;
  let blockedHost: string | null = null;
  if (type) {
    const urls = collectDestinationUrls(type, content, parseStoredRules(row.rules)).map((u) => u.url);
    if (urls.length) blockedHost = (await findBlockedHosts(env.DB, urls))[0] ?? null;
  }
  return { contentValid, blockedHost };
}

async function loadCodeRow(env: Env, host: ScanHost, slug: string): Promise<CodeRow | null> {
  return host.kind === 'short'
    ? first<CodeRow>(env.DB, `SELECT * FROM qr_codes WHERE slug = ? AND mode = 'dynamic'`, slug)
    : first<CodeRow>(
        env.DB,
        `SELECT c.* FROM qr_codes c JOIN domains d ON d.org_id = c.org_id
          WHERE d.hostname = ? AND d.status = 'active' AND c.slug = ? AND c.mode = 'dynamic'`,
        host.host,
        slug,
      );
}

/**
 * The dynamic code for `slug` on `host` (trashed / blocked rows included — the caller decides what to show).
 * Short host: slugs are globally unique. Custom domain: the domain must be `active` and the code must belong to
 * the domain's org. `codeMetaOf(row)` gives the per-fill facts (content validity, blocked destination host).
 *
 * Stale-if-error: every fill also refreshes a 24 h copy; when D1 throws, that copy is served instead of failing.
 */
export async function lookupCode(
  env: Env,
  host: ScanHost,
  slug: string,
  defer: Defer = runDetached,
): Promise<CodeRow | null> {
  const key = codeCacheKey(host.host, slug);
  const cached = await cacheGetJson<CachedCode>(key);
  if (cached?.v === 2 && cached.row && cached.meta) {
    codeMetas.set(cached.row, cached.meta);
    return cached.row;
  }

  let row: CodeRow | null;
  let meta: CodeMeta | null = null;
  try {
    row = await loadCodeRow(env, host, slug);
    if (row) meta = await computeCodeMeta(env, row);
  } catch (err) {
    const stale = await cacheGetJson<CachedCode>(staleCacheKey(key));
    if (stale?.v === 2 && stale.row && stale.meta) {
      console.warn('scan: D1 unavailable, serving the last known copy of', slug, err instanceof Error ? err.message : err);
      codeMetas.set(stale.row, stale.meta);
      return stale.row;
    }
    throw err;
  }
  if (row && meta) {
    codeMetas.set(row, meta);
    const entry = { v: 2, row, meta } satisfies CachedCode;
    defer(Promise.all([cachePutJson(key, entry), cachePutJson(staleCacheKey(key), entry, SCAN_STALE_TTL_SECONDS)]));
  }
  return row;
}

/**
 * Effective plan of an org (cached 60 s; last known plan kept 24 h for D1 outages). Unknown org → plan 'none'.
 *
 * A cached copy is re-checked against its own end dates before it is used (planLapsed, LOCK-3): a trial whose end has
 * passed, or a subscription canceled at period end whose paid period is over, is not trusted — a fresh copy falls
 * through to D1, and a stale copy (D1 down) counts as ended ('none', or the trial it falls back to).
 */
export async function getPlanCached(env: Env, orgId: string, defer: Defer = runDetached): Promise<PlanInfo> {
  const key = planCacheKey(orgId);
  const cached = await cacheGetJson<PlanInfo>(key);
  if (cached && typeof cached.plan === 'string' && cached.features && !planLapsed(cached)) return cached;
  let loaded: Awaited<ReturnType<typeof getOrgPlan>>;
  try {
    loaded = await getOrgPlan(env.DB, orgId);
  } catch (err) {
    const stale = await cacheGetJson<PlanInfo>(staleCacheKey(key));
    if (stale && typeof stale.plan === 'string' && stale.features) {
      console.warn('scan: D1 unavailable, serving the last known plan of', orgId);
      // What the stale copy itself says is over is over: without its lapsed grant only a running trial is left.
      return planLapsed(stale) ? getEffectivePlan({ trialEndsAt: stale.trialEndsAt }, []) : stale;
    }
    throw err;
  }
  const plan = loaded?.plan ?? getEffectivePlan({}, []);
  defer(Promise.all([cachePutJson(key, plan), cachePutJson(staleCacheKey(key), plan, SCAN_STALE_TTL_SECONDS)]));
  return plan;
}

// ───────────────────────── invalidation (cross-builder contract) ─────────────────────────

/**
 * Drop the cached row for a code after it is updated, paused, trashed, restored, blocked or deleted.
 * Pass the custom-domain hostname when the code uses one (both default and custom host entries are cleared).
 * Every active domain of the owning org is cleared too, because a slug resolves on all of them.
 */
export async function invalidateCodeCache(
  env: Env,
  code: { slug: string | null; domainHostname?: string | null },
): Promise<void> {
  if (!code.slug) return;
  const hosts = new Set<string>([defaultShortHost(env)]);
  if (code.domainHostname) hosts.add(code.domainHostname.toLowerCase());
  try {
    const rows = await all<{ hostname: string }>(
      env.DB,
      `SELECT d.hostname FROM domains d JOIN qr_codes c ON c.org_id = d.org_id WHERE c.slug = ?`,
      code.slug,
    );
    for (const r of rows) hosts.add(r.hostname.toLowerCase());
  } catch (err) {
    console.warn('invalidateCodeCache: domain lookup failed', err);
  }
  const slug = code.slug;
  // The stale (D1-outage) copy goes too, so this colo never falls back to the pre-change row.
  await Promise.all(
    [...hosts].flatMap((h) => [cacheDelete(codeCacheKey(h, slug)), cacheDelete(staleCacheKey(codeCacheKey(h, slug)))]),
  );
}

/**
 * Invalidates many codes at once (batch actions, blocked-domain sweeps): ONE domain lookup for all their orgs, then
 * the cache deletes. Same hosts as invalidateCodeCache (default short host, the code's domain, every domain of its
 * org). Best effort: never throws.
 */
export async function invalidateCodesCache(
  env: Env,
  codes: readonly { orgId: string; slug: string | null; domainHostname?: string | null }[],
): Promise<void> {
  const withSlug = codes.filter((c): c is typeof c & { slug: string } => !!c.slug);
  if (withSlug.length === 0) return;
  const hostsByOrg = new Map<string, string[]>();
  const orgIds = [...new Set(withSlug.map((c) => c.orgId))];
  try {
    for (let i = 0; i < orgIds.length; i += 90) {
      const chunk = orgIds.slice(i, i + 90);
      const rows = await all<{ org_id: string; hostname: string }>(
        env.DB,
        `SELECT org_id, hostname FROM domains WHERE org_id IN (${chunk.map(() => '?').join(',')})`,
        ...chunk,
      );
      for (const r of rows) hostsByOrg.set(r.org_id, [...(hostsByOrg.get(r.org_id) ?? []), r.hostname]);
    }
  } catch (err) {
    console.warn('invalidateCodesCache: domain lookup failed', err);
  }
  const short = defaultShortHost(env);
  const keys = new Set<string>();
  for (const c of withSlug) {
    const hosts = new Set([short, ...(hostsByOrg.get(c.orgId) ?? []).map((h) => h.toLowerCase())]);
    if (c.domainHostname) hosts.add(c.domainHostname.toLowerCase());
    for (const h of hosts) keys.add(codeCacheKey(h, c.slug));
  }
  await Promise.all([...keys].map((k) => cacheDelete(k)));
}

/** Drop the cached plan for an org after a subscription change, plan override or trial change. */
export async function invalidateOrgPlanCache(_env: Env, orgId: string): Promise<void> {
  await Promise.all([cacheDelete(planCacheKey(orgId)), cacheDelete(staleCacheKey(planCacheKey(orgId)))]);
}
