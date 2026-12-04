/**
 * Short-link slugs (owner: W-CODES).
 *
 * - Server-generated slugs: 7-char base62 (`newSlug`), retried on collision and grown after repeated collisions.
 * - Custom slugs (Professional, `customSlug` feature): 3–32 chars of `[A-Za-z0-9_-]`, never a reserved path.
 * - Slugs are globally unique and case-sensitive (`qr_codes.slug UNIQUE`, BINARY collation). A trashed code keeps
 *   its slug so it can be restored. A code deleted for good (trash purge, permanent delete, account deletion, the
 *   retention wipe) RETIRES its slug (`retired_slugs`, migration 0005): it stays taken forever, so nobody can
 *   re-register a deleted business's printed short link and take over its printed codes (LOCK-2).
 */
import { BRAND, CUSTOM_SLUG_REGEX, DEFAULT_SLUG_LENGTH } from '@qrforge/shared';
import { all } from './db';
import { newSlug } from './ids';

/**
 * Paths the worker (or the marketing site on a shared host) serves itself, plus words that would make a short link
 * look official. Compared case-insensitively.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // served by this worker on every host
  'api',
  'f',
  'health',
  // app / site paths (the short host redirects `/` to the app; keep these free to avoid confusion)
  'app',
  'admin',
  'login',
  'logout',
  'signin',
  'signup',
  'register',
  'auth',
  'oauth',
  'invite',
  'billing',
  'pricing',
  'settings',
  'dashboard',
  'account',
  'help',
  'support',
  'contact',
  'legal',
  'privacy',
  'terms',
  'abuse',
  'report',
  'security',
  'status',
  'docs',
  'blog',
  'about',
  // common static files / infra
  'favicon.ico',
  'robots.txt',
  'sitemap.xml',
  '.well-known',
  'static',
  'assets',
  'public',
  'cdn',
  'www',
  'mail',
  // brand-ish words that could be used to impersonate the service
  BRAND.name.toLowerCase(),
  'official',
  'null',
  'undefined',
]);

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.toLowerCase());
}

/** Format + reserved-word check for user-chosen slugs (availability is checked separately). */
export function isValidCustomSlug(slug: string): boolean {
  return CUSTOM_SLUG_REGEX.test(slug) && !isReservedSlug(slug);
}

/** Why a custom slug cannot be used, or null when it is fine format-wise. Plain words for the UI. */
export function customSlugProblem(slug: string): string | null {
  if (!CUSTOM_SLUG_REGEX.test(slug)) return 'Use 3–32 letters, numbers, - or _.';
  if (isReservedSlug(slug)) return 'This short link is reserved. Try another one.';
  return null;
}

/**
 * True when no code uses `slug` and it was never retired (reserved words are never available).
 * `exceptCodeId` ignores that code (renaming a code's own slug to itself).
 */
export async function isSlugAvailable(db: D1Database, slug: string, exceptCodeId?: string): Promise<boolean> {
  if (isReservedSlug(slug)) return false;
  const rows = await all<{ id: string | null }>(
    db,
    `SELECT id FROM qr_codes WHERE slug = ?1
     UNION ALL SELECT NULL AS id FROM retired_slugs WHERE slug = ?1`,
    slug,
  );
  // Free, or used only by the code being renamed (a retired slug — id NULL — never is).
  return rows.every((r) => r.id !== null && r.id === exceptCodeId);
}

/**
 * Which of `slugs` are already used by a code or retired for good (chunked: D1 allows at most 100 bound parameters
 * per statement).
 */
export async function findTakenSlugs(db: D1Database, slugs: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(slugs)];
  const taken = new Set<string>();
  for (let i = 0; i < unique.length; i += 45) {
    const chunk = unique.slice(i, i + 45);
    const marks = chunk.map(() => '?').join(',');
    const rows = await all<{ slug: string }>(
      db,
      `SELECT slug FROM qr_codes WHERE slug IN (${marks})
       UNION SELECT slug FROM retired_slugs WHERE slug IN (${marks})`,
      ...chunk,
      ...chunk,
    );
    for (const r of rows) taken.add(r.slug);
  }
  return taken;
}

/** Random base62 slug that is not taken yet (retries, then grows the length). */
export async function generateUniqueSlug(db: D1Database, length = DEFAULT_SLUG_LENGTH): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = newSlug(length + Math.floor(attempt / 4));
    if (await isSlugAvailable(db, slug)) return slug;
  }
  throw new Error('Could not generate a unique slug');
}

/**
 * `count` distinct random slugs that are not taken (bulk creation): one availability query per round instead of
 * one per slug. `exclude` are slugs already claimed by the same request (e.g. custom slugs in the batch).
 */
export async function generateUniqueSlugs(
  db: D1Database,
  count: number,
  exclude: ReadonlySet<string> = new Set(),
  length = DEFAULT_SLUG_LENGTH,
): Promise<string[]> {
  const out = new Set<string>();
  for (let round = 0; out.size < count; round++) {
    if (round >= 6) throw new Error('Could not generate unique slugs');
    const candidates: string[] = [];
    while (candidates.length < count - out.size) {
      const s = newSlug(length + Math.floor(round / 3));
      if (!out.has(s) && !exclude.has(s) && !candidates.includes(s) && !isReservedSlug(s)) candidates.push(s);
    }
    const taken = await findTakenSlugs(db, candidates);
    for (const s of candidates) if (!taken.has(s)) out.add(s);
  }
  return [...out];
}

/** D1/SQLite error raised when an INSERT/UPDATE collides with the UNIQUE slug index (concurrent requests). */
export function isSlugConflictError(err: unknown): boolean {
  const msg =
    err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
  return /UNIQUE constraint failed: qr_codes\.slug/i.test(msg);
}
