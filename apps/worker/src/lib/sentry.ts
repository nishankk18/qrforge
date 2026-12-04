/**
 * Sentry, loaded lazily. `@sentry/cloudflare` (+ OpenTelemetry) is a large part of the bundle but only used when
 * SENTRY_DSN is set, so its module is evaluated on first use instead of at every cold start; without a DSN
 * `captureException` is a no-op.
 */
import type { Env } from '../env';

type SentryModule = typeof import('./sentry-sdk');

let sentry: SentryModule | null = null;

/** Loads (once) and returns the Sentry SDK. */
export async function loadSentry(): Promise<SentryModule> {
  sentry ??= await import('./sentry-sdk');
  return sentry;
}

/** Reports an error when Sentry is active for this isolate (it only is when SENTRY_DSN is set). */
export function captureException(err: unknown): void {
  try {
    sentry?.captureException(err);
  } catch {
    // reporting must never break the response
  }
}

let wrapped: ExportedHandler<Env> | null = null;

/** The worker handler wrapped by Sentry (built on first use). */
export async function sentryWrapped(handler: ExportedHandler<Env>): Promise<ExportedHandler<Env>> {
  if (!wrapped) {
    const { withSentry } = await loadSentry();
    wrapped = withSentry<Env, unknown, unknown, ExportedHandler<Env>>(
      (env) => ({ dsn: env.SENTRY_DSN, tracesSampleRate: 0, sendDefaultPii: false }),
      handler,
    );
  }
  return wrapped;
}
