/**
 * LOCK-2 (review of 2026-09-28): slugs of deleted codes are retired for good (`retired_slugs`), so a deleted business's
 * printed codes can never be taken over. Unit level: every availability helper and both generators treat a retired
 * slug as taken. (The routes and the deletion paths that retire slugs are covered in expiry-hardening.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findTakenSlugs, generateUniqueSlug, generateUniqueSlugs, isSlugAvailable } from '../src/lib/slug';
import { createTestEnv, resetDb, type TestEnv } from './helpers';

/** Slugs newSlug() hands out next (then random ones again). */
const queue: string[] = [];
vi.mock('../src/lib/ids', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/lib/ids')>();
  return { ...mod, newSlug: vi.fn((length?: number) => queue.shift() ?? mod.newSlug(length)) };
});

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  queue.length = 0;
  await env.DB.prepare(
    `INSERT INTO retired_slugs (slug, retired_at) VALUES ('Retired1', ?), ('cafe-menu', ?)`,
  )
    .bind(Date.now(), Date.now())
    .run();
});

describe('retired slugs', () => {
  it('are never available again (case-sensitive, like live slugs)', async () => {
    expect(await isSlugAvailable(env.DB, 'Retired1')).toBe(false);
    expect(await isSlugAvailable(env.DB, 'cafe-menu')).toBe(false);
    expect(await isSlugAvailable(env.DB, 'retired1')).toBe(true);
    expect(await findTakenSlugs(env.DB, ['Retired1', 'cafe-menu', 'fresh-one'])).toEqual(
      new Set(['Retired1', 'cafe-menu']),
    );
  });

  it('are skipped by the random slug generators', async () => {
    queue.push('Retired1', 'FreshOne');
    expect(await generateUniqueSlug(env.DB)).toBe('FreshOne');
    queue.push('Retired1', 'FreshTwo');
    expect(await generateUniqueSlugs(env.DB, 1)).toEqual(['FreshTwo']);
  });
});
