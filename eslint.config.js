// @ts-check
/**
 * ESLint flat config for the whole monorepo (`npm run lint` = `eslint .`).
 *
 * - JS + TS: `@eslint/js` recommended + typescript-eslint recommended. Syntax-only (no type information), so it
 *   stays fast; `npm run typecheck` does the type checking.
 * - React hooks rules for the dashboard SPA (`apps/web/src/app/**`).
 * - Globals per runtime: browser (web), Cloudflare Workers (worker), browser + worker (shared packages), Node
 *   (scripts, config files, tests).
 * - `*.astro` files are out of scope: no Astro parser is configured, so `eslint .` never picks them up.
 */
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/.astro/',
    '**/.wrangler/',
    '**/coverage/',
    '.nb/', // Windows long-path workaround (scripts/long-paths.mjs)
    '.claude/', // local tool settings
    'docs/',
    'apps/web/public/', // static assets, including the generated Pagefind bundle
  ]),

  {
    name: 'qrforge/js-ts',
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      // A leading underscore marks a binding as intentionally unused (e.g. a parameter that only documents a
      // callback's signature), and `{ omitted, ...rest }` is how the code drops a property from an object copy.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
    },
  },

  // Astro site + React SPA: browser code.
  {
    name: 'qrforge/web',
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
  {
    name: 'qrforge/web-app-react-hooks',
    files: ['apps/web/src/app/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
    rules: {
      // These four rules check React Compiler compatibility. The app does not use the React Compiler, and the
      // idioms they report are correct without it: "latest value" refs assigned during render (refs), Date.now()
      // during render for relative dates (purity), resetting or syncing local state in an effect when props change
      // (set-state-in-effect), and memoization the compiler could not re-derive (preserve-manual-memoization).
      // Turn them back on when adopting the compiler. rules-of-hooks, exhaustive-deps and the other compiler
      // checks (immutability, globals, static-components, set-state-in-render, use-memo, …) stay on.
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
    },
  },

  // Hono worker: Cloudflare Workers runtime (service-worker-like globals: fetch, caches, crypto, …).
  {
    name: 'qrforge/worker',
    files: ['apps/worker/src/**/*.ts'],
    languageOptions: { globals: globals.serviceworker },
  },

  // Shared packages run in both the browser and the worker.
  {
    name: 'qrforge/packages',
    files: ['packages/*/src/**/*.ts'],
    languageOptions: { globals: globals['shared-node-browser'] },
  },

  // Node: repo scripts, config files and tests.
  {
    name: 'qrforge/node',
    files: [
      '**/*.{js,mjs,cjs}',
      '**/*.config.{ts,mts,cts}',
      '**/scripts/**',
      '**/test/**',
      '**/__tests__/**',
    ],
    languageOptions: { globals: globals.node },
  },
]);
