import { defineConfig } from 'vitest/config';
// Windows: Miniflare cannot spawn workerd.exe from very deep paths (>260 chars) — this points it at a short copy.
// @ts-expect-error plain .mjs helper without type declarations
import { ensureShortWorkerdPath } from '../../scripts/long-paths.mjs';

ensureShortWorkerdPath();

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // each test file boots its own Miniflare (workerd) instance
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    // Windows only: Miniflare talks to workerd over many short-lived localhost connections, and under a full parallel
    // run Windows occasionally refuses one with `connect EADDRINUSE` (seen once in ~700 tests, never on Linux/CI).
    // One retry absorbs that; a real failure still fails twice and is reported.
    retry: process.platform === 'win32' ? 1 : 0,
  },
});
