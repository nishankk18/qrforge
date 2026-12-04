/**
 * The only two Sentry functions the worker uses. Imported dynamically by lib/sentry.ts: naming them here (instead of
 * `import('@sentry/cloudflare')`, which keeps the whole namespace) lets esbuild tree-shake the SDK, and the dynamic
 * import defers its evaluation until SENTRY_DSN is actually set.
 */
export { captureException, withSentry } from '@sentry/cloudflare';
