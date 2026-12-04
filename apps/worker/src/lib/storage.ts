/**
 * Uploaded-file bookkeeping (R2 keys `o/<orgId>/<id>.<ext>`): the per-workspace storage counter
 * (`orgs.storage_bytes`, plan limit `limits.storageBytes`), "is this file still used?" checks and the clean-up that
 * deletes files nothing references any more.
 *
 * A file counts as referenced while any of these contain its key: a code of the org (content or design, trash
 * included, so a restored code keeps its files), a saved design (template) of the org, or the org's brand kit.
 *
 *   await reserveStorage(db, orgId, bytes, plan.limits.storageBytes)   // before an upload (false = over quota)
 *   await releaseStorage(db, orgId, bytes)                             // after deleting files
 *   await deleteUnreferencedFiles(env, orgId, keys)                    // after deleting a code / template / logo
 */
import type { Env } from '../env';
import { batch, changes, run, stmt } from './db';

/** Same shape rule as the shared `fileKey` schema, restricted to one org's prefix. */
export function isOrgFileKey(key: unknown, orgId: string): key is string {
  return (
    typeof key === 'string' &&
    key.startsWith(`o/${orgId}/`) &&
    key.length <= 300 &&
    /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(key) &&
    !key.includes('..')
  );
}

/** `o/<orgId>/…` (or a quarantined `q/<orgId>/…`) → orgId (null for anything else). */
export function orgIdOfKey(key: string): string | null {
  const m = /^[oq]\/([A-Za-z0-9_-]{1,64})\//.exec(key);
  return m ? m[1] : null;
}

/**
 * Adds `bytes` to the org's counter when it stays within `limit` (null = unlimited). Atomic (a single guarded
 * UPDATE), so two parallel uploads can't both slip past the last free megabytes. Returns false when over quota.
 */
export async function reserveStorage(
  db: D1Database,
  orgId: string,
  bytes: number,
  limit: number | null,
): Promise<boolean> {
  const res =
    limit === null
      ? await run(db, 'UPDATE orgs SET storage_bytes = storage_bytes + ?1 WHERE id = ?2', bytes, orgId)
      : await run(
          db,
          'UPDATE orgs SET storage_bytes = storage_bytes + ?1 WHERE id = ?2 AND storage_bytes + ?1 <= ?3',
          bytes,
          orgId,
          limit,
        );
  return changes(res) > 0;
}

/** Subtracts `bytes` from the org's counter (never below 0). */
export async function releaseStorage(db: D1Database, orgId: string, bytes: number): Promise<void> {
  if (!(bytes > 0)) return;
  await run(db, 'UPDATE orgs SET storage_bytes = MAX(0, storage_bytes - ?1) WHERE id = ?2', bytes, orgId);
}

/**
 * Candidate keys of one org up to this count are checked with one EXISTS query each (reads ≈ keys × org codes);
 * more are checked in ONE pass over the org's codes (reads ≈ org codes × JSON nodes, whatever the number of keys).
 */
export const PER_KEY_CHECK_MAX = 16;

/** Per-key check (params ?1 = orgId, ?2 = key) → `used` = 1 while anything still references the key. */
const referencedSql = (codeFilter: string) => `SELECT (
     EXISTS (SELECT 1 FROM qr_codes c WHERE c.org_id = ?1${codeFilter} AND (instr(c.content, ?2) > 0 OR instr(c.design, ?2) > 0))
  OR EXISTS (SELECT 1 FROM design_templates WHERE org_id = ?1 AND instr(design, ?2) > 0)
  OR EXISTS (SELECT 1 FROM orgs WHERE id = ?1 AND instr(COALESCE(brand_design, ''), ?2) > 0)
) AS used`;

/**
 * One pass per org (params ?1 = orgId, ?2 = the org's key prefix `o/<orgId>/`): every text value of code content that
 * mentions the prefix, plus the designs / templates / brand kit that mention it. The caller matches keys in memory.
 */
const referencesSql = (codeFilter: string) => `
SELECT j.value AS v FROM qr_codes c, json_tree(CASE WHEN json_valid(c.content) THEN c.content ELSE '{}' END) j
 WHERE c.org_id = ?1${codeFilter} AND j.type = 'text' AND instr(j.value, ?2) > 0
UNION ALL SELECT c.design FROM qr_codes c WHERE c.org_id = ?1${codeFilter} AND instr(c.design, ?2) > 0
UNION ALL SELECT t.design FROM design_templates t WHERE t.org_id = ?1 AND instr(t.design, ?2) > 0
UNION ALL SELECT o.brand_design FROM orgs o WHERE o.id = ?1 AND instr(COALESCE(o.brand_design, ''), ?2) > 0`;

export interface ReferenceCheckOptions {
  /**
   * Ignore blocked codes (they are taken offline by staff): used when quarantining the files of a blocked code, so a
   * file shared with a still-live code of the same workspace stays online.
   */
  ignoreBlockedCodes?: boolean;
}

/**
 * The keys that are still referenced (each checked within its own org) by a code of the org (content or design, trash
 * included), a saved design (template) or the brand kit. One D1 batch for everything; unreadable results count as
 * "used" (a file we could not check is never deleted). Users' avatar URLs are NOT checked: they only ever hold Google
 * profile pictures, never our R2 keys.
 */
export async function findReferencedKeys(
  db: D1Database,
  entries: readonly { orgId: string; key: string }[],
  opts: ReferenceCheckOptions = {},
): Promise<Set<string>> {
  const used = new Set<string>();
  if (entries.length === 0) return used;
  const codeFilter = opts.ignoreBlockedCodes ? " AND c.status <> 'blocked'" : '';
  const byOrg = new Map<string, string[]>();
  for (const e of entries) {
    const list = byOrg.get(e.orgId) ?? [];
    if (!list.includes(e.key)) list.push(e.key);
    byOrg.set(e.orgId, list);
  }

  type Job = { kind: 'key'; orgId: string; key: string } | { kind: 'pass'; orgId: string; keys: string[] };
  const jobs: Job[] = [];
  const statements: D1PreparedStatement[] = [];
  for (const [orgId, keys] of byOrg) {
    if (keys.length <= PER_KEY_CHECK_MAX) {
      for (const key of keys) {
        jobs.push({ kind: 'key', orgId, key });
        statements.push(stmt(db, referencedSql(codeFilter), orgId, key));
      }
    } else {
      jobs.push({ kind: 'pass', orgId, keys });
      statements.push(stmt(db, referencesSql(codeFilter), orgId, `o/${orgId}/`));
    }
  }
  const results = await batch(db, statements);
  results.forEach((r, i) => {
    const job = jobs[i];
    if (job.kind === 'key') {
      const row = r?.results?.[0] as { used?: number } | undefined;
      if (!row || row.used !== 0) used.add(job.key);
      return;
    }
    if (!r?.results) {
      for (const key of job.keys) used.add(key);
      return;
    }
    const exact = new Set<string>();
    const texts: string[] = [];
    for (const row of r.results as { v: unknown }[]) {
      if (typeof row.v !== 'string') continue;
      if (job.keys.includes(row.v)) exact.add(row.v);
      else texts.push(row.v);
    }
    for (const key of job.keys) {
      if (exact.has(key) || texts.some((t) => t.includes(key))) used.add(key);
    }
  });
  return used;
}

/**
 * Deletes R2 objects whose sizes are known (e.g. from a listing) and gives the bytes back to each owning org's
 * counter in one D1 batch. Returns what was deleted.
 */
export async function deleteSizedFiles(
  env: Pick<Env, 'DB' | 'FILES'>,
  files: readonly { key: string; size: number }[],
): Promise<{ files: number; bytes: number }> {
  if (files.length === 0) return { files: 0, bytes: 0 };
  const keys = [...new Set(files.map((f) => f.key))];
  for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));

  const bytesByOrg = new Map<string, number>();
  let bytes = 0;
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    bytes += f.size;
    const orgId = orgIdOfKey(f.key);
    if (orgId) bytesByOrg.set(orgId, (bytesByOrg.get(orgId) ?? 0) + f.size);
  }
  const updates = [...bytesByOrg].filter(([, n]) => n > 0);
  if (updates.length) {
    await batch(
      env.DB,
      updates.map(([orgId, n]) =>
        stmt(env.DB, 'UPDATE orgs SET storage_bytes = MAX(0, storage_bytes - ?1) WHERE id = ?2', n, orgId),
      ),
    );
  }
  return { files: keys.length, bytes };
}

/**
 * Deletes R2 objects by key and gives their bytes back to each owning org's counter. Sizes are read first
 * (R2 delete does not report them); keys that do not exist are ignored. Returns what was deleted.
 */
export async function deleteFilesAndRelease(
  env: Pick<Env, 'DB' | 'FILES'>,
  keys: readonly string[],
): Promise<{ files: number; bytes: number }> {
  const unique = [...new Set(keys)];
  if (unique.length === 0) return { files: 0, bytes: 0 };
  const heads = await Promise.all(unique.map((k) => env.FILES.head(k).catch(() => null)));
  // A file taken offline by staff lives under q/ (lib/quarantine.ts): delete that copy instead.
  const quarantined = await Promise.all(
    unique.map((k, i) =>
      heads[i] || !k.startsWith('o/') ? null : env.FILES.head(`q/${k.slice(2)}`).catch(() => null),
    ),
  );
  return deleteSizedFiles(
    env,
    unique.flatMap((key, i) => {
      const head = heads[i];
      if (head) return [{ key, size: head.size }];
      const q = quarantined[i];
      return q ? [{ key: q.key, size: q.size }] : [];
    }),
  );
}

/**
 * Deletes the given files of `orgId` that nothing references any more (see the module comment) and releases their
 * bytes. Call it AFTER the row that used them was deleted/changed. Best effort: failures are logged, never thrown.
 */
export async function deleteUnreferencedFiles(
  env: Pick<Env, 'DB' | 'FILES'>,
  orgId: string,
  candidateKeys: readonly string[],
): Promise<{ files: number; bytes: number }> {
  const keys = [...new Set(candidateKeys.filter((k) => isOrgFileKey(k, orgId)))];
  if (keys.length === 0) return { files: 0, bytes: 0 };
  try {
    const used = await findReferencedKeys(
      env.DB,
      keys.map((key) => ({ orgId, key })),
    );
    return await deleteFilesAndRelease(
      env,
      keys.filter((k) => !used.has(k)),
    );
  } catch (err) {
    console.warn('[storage] file clean-up failed (the nightly sweep retries)', err);
    return { files: 0, bytes: 0 };
  }
}

/** File keys a design references (the logo upload). */
export function designFileKeys(design: unknown): string[] {
  const key = (design as { logo?: { key?: unknown } | null } | null)?.logo?.key;
  return typeof key === 'string' ? [key] : [];
}
