/**
 * Takedown of uploaded files (trust & safety). Public uploads live under `o/<orgId>/…` and are served by /f/ (and,
 * when FILES_PUBLIC_URL is configured, straight from the bucket's custom domain). Blocking a code only changes its
 * status, so its PDF / images / audio would stay reachable by their direct URL. Quarantine MOVES the object to the
 * non-public prefix `q/<orgId>/…` (nothing serves `q/`), keeps it for staff (evidence, appeal), and purges edge caches.
 * Restoring moves it back. The org's storage counter is unchanged (the bytes still belong to the workspace).
 *
 *   await quarantineCodeFiles(env, [codeRow])        // after blocking codes (single block and blocked-domain sweep)
 *   await restoreCodeFiles(env, [codeRow])           // after unblocking
 *   await quarantineFiles(env, ['o/org/abc.pdf'])    // staff: take one file down (POST /api/admin/files/quarantine)
 */
import { fileKeysOf, isQrTypeId, trimTrailingSlashes } from '@qrforge/shared';
import type { Env } from '../env';
import { CF_API_BASE, cloudflareConfigured } from './cloudflare';
import { parseJson, type CodeRow } from './db';
import { designFileKeys, findReferencedKeys, isOrgFileKey, orgIdOfKey } from './storage';

export const QUARANTINE_PREFIX = 'q/';

/** `o/<org>/<file>` → `q/<org>/<file>` (null for anything else). */
export function quarantineKeyOf(key: string): string | null {
  return orgIdOfKey(key) && key.startsWith('o/') ? `${QUARANTINE_PREFIX}${key.slice(2)}` : null;
}

/** Public URLs a file may be cached under (/f/ on the API origin, and the bucket's custom domain when configured). */
export function publicFileUrls(env: Pick<Env, 'API_URL' | 'FILES_PUBLIC_URL'>, key: string): string[] {
  const path = key.split('/').map(encodeURIComponent).join('/');
  const urls = [`${trimTrailingSlashes(env.API_URL)}/f/${path}`];
  if (env.FILES_PUBLIC_URL) urls.push(`${trimTrailingSlashes(env.FILES_PUBLIC_URL)}/${path}`);
  return urls;
}

/** Best effort: this colo's Worker cache, then (when the Cloudflare API is configured) a zone purge by URL. */
export async function purgeFileCaches(env: Env, keys: readonly string[]): Promise<void> {
  const urls = keys.flatMap((k) => publicFileUrls(env, k));
  if (urls.length === 0) return;
  try {
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    if (cache) await Promise.all(urls.map((u) => cache.delete(u).catch(() => false)));
  } catch {
    // no Cache API (tests)
  }
  if (!cloudflareConfigured(env)) return;
  for (let i = 0; i < urls.length; i += 30) {
    try {
      const res = await fetch(`${CF_API_BASE}/zones/${encodeURIComponent(env.CF_ZONE_ID!)}/purge_cache`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: urls.slice(i, i + 30) }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) console.warn('[quarantine] cache purge failed', res.status, (await res.text()).slice(0, 300));
    } catch (err) {
      console.warn('[quarantine] cache purge failed', err instanceof Error ? err.message : err);
    }
  }
}

async function move(env: Pick<Env, 'FILES'>, from: string, to: string): Promise<boolean> {
  const obj = await env.FILES.get(from);
  if (!obj) return false;
  await env.FILES.put(to, await obj.arrayBuffer(), {
    httpMetadata: obj.httpMetadata,
    customMetadata: obj.customMetadata,
  });
  await env.FILES.delete(from);
  return true;
}

/** Moves public uploads to quarantine and purges their cached copies. Returns how many objects were moved. */
export async function quarantineFiles(env: Env, keys: readonly string[]): Promise<number> {
  let moved = 0;
  const done: string[] = [];
  for (const key of new Set(keys)) {
    const target = quarantineKeyOf(key);
    if (!target) continue;
    if (await move(env, key, target)) {
      moved++;
      done.push(key);
    }
  }
  if (done.length) await purgeFileCaches(env, done);
  return moved;
}

/** Moves quarantined files back to their public keys. Returns how many were restored. */
export async function restoreFiles(env: Pick<Env, 'FILES'>, keys: readonly string[]): Promise<number> {
  let moved = 0;
  for (const key of new Set(keys)) {
    const source = quarantineKeyOf(key);
    if (source && (await move(env, source, key))) moved++;
  }
  return moved;
}

/** The org's own uploads a code uses (content files + design logo). */
export function filesOfCode(code: Pick<CodeRow, 'org_id' | 'type' | 'content' | 'design'>): string[] {
  const content = parseJson<unknown>(code.content, {});
  const keys = isQrTypeId(code.type) ? fileKeysOf(code.type, content) : [];
  keys.push(...designFileKeys(parseJson<unknown>(code.design, {})));
  return [...new Set(keys.filter((k) => isOrgFileKey(k, code.org_id)))];
}

/**
 * Quarantines the files of codes that were just BLOCKED — except files that a live (not blocked) code, a template or
 * the brand kit of the same workspace still uses (a logo shared with legitimate codes stays online).
 */
export async function quarantineCodeFiles(
  env: Env,
  codes: readonly Pick<CodeRow, 'org_id' | 'type' | 'content' | 'design'>[],
): Promise<number> {
  const entries = codes.flatMap((c) => filesOfCode(c).map((key) => ({ orgId: c.org_id, key })));
  if (entries.length === 0) return 0;
  try {
    const stillUsed = await findReferencedKeys(env.DB, entries, { ignoreBlockedCodes: true });
    return await quarantineFiles(
      env,
      entries.map((e) => e.key).filter((k) => !stillUsed.has(k)),
    );
  } catch (err) {
    console.error('[quarantine] could not quarantine the files of blocked codes', err);
    return 0;
  }
}

/** Puts the files of codes that were just UNBLOCKED back online. */
export async function restoreCodeFiles(
  env: Env,
  codes: readonly Pick<CodeRow, 'org_id' | 'type' | 'content' | 'design'>[],
): Promise<number> {
  try {
    return await restoreFiles(env, codes.flatMap(filesOfCode));
  } catch (err) {
    console.error('[quarantine] could not restore the files of unblocked codes', err);
    return 0;
  }
}
