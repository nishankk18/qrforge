/**
 * HTTP plumbing: HttpError + helpers, error handler (→ SPEC §7 error format), zod validation, json helper, CORS.
 */
import {
  DEFAULT_ERROR_MESSAGES,
  ERROR_STATUS,
  issuesToFields,
  type ApiErrorBody,
  type ApiErrorDetail,
  type ErrorCode,
} from '@qrforge/shared/api';
import type { FeatureKey, LimitKey } from '@qrforge/shared';
import { captureException } from './sentry';
import type { Context, ErrorHandler, MiddlewareHandler, NotFoundHandler, ValidationTargets } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { validator } from 'hono/validator';
import * as z from 'zod';
import type { AppEnv, Env } from '../env';

/**
 * SPEC §10 lists the auth middlewares under lib/http.ts; they live in lib/context.ts (next to the plan/usage helpers)
 * and are re-exported here so both import paths work.
 */
export { optionalAuth, requireAdmin, requireAuth, requireFeature, requireOrg } from './context';

/** Throw anywhere in a handler; errorHandler turns it into `{ error: { code, message, … } }`. */
export class HttpError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;
  readonly limit?: ApiErrorDetail['limit'];
  readonly fields?: Record<string, string>;
  readonly headers?: Record<string, string>;

  constructor(
    code: ErrorCode,
    message?: string,
    extra: {
      status?: ContentfulStatusCode;
      limit?: ApiErrorDetail['limit'];
      fields?: Record<string, string>;
      headers?: Record<string, string>;
    } = {},
  ) {
    super(message ?? DEFAULT_ERROR_MESSAGES[code]);
    this.name = 'HttpError';
    this.code = code;
    this.status = extra.status ?? (ERROR_STATUS[code] as ContentfulStatusCode);
    this.limit = extra.limit;
    this.fields = extra.fields;
    this.headers = extra.headers;
  }

  toBody(): ApiErrorBody {
    const error: ApiErrorDetail = { code: this.code, message: this.message };
    if (this.limit) error.limit = this.limit;
    if (this.fields) error.fields = this.fields;
    return { error };
  }
}

// Convenience constructors ------------------------------------------------------------------------------------------

export const badRequest = (message?: string, fields?: Record<string, string>) =>
  new HttpError('validation', message, { fields });
export const unauthenticated = (message?: string) => new HttpError('unauthenticated', message);
export const forbidden = (message?: string) => new HttpError('forbidden', message);
export const notFound = (message = 'Not found.') => new HttpError('not_found', message);
export const conflict = (message?: string) => new HttpError('conflict', message);
export const rateLimited = (message?: string, retryAfterSec = 60) =>
  new HttpError('rate_limited', message, { headers: { 'Retry-After': String(retryAfterSec) } });
export const unsafeUrl = (message?: string, fields?: Record<string, string>) =>
  new HttpError('unsafe_url', message, { fields });
/** 402 plan_limit — `limit` names the limit or feature that blocked the action. */
export const planLimit = (limit: LimitKey | FeatureKey, message?: string) =>
  new HttpError('plan_limit', message, { limit });
/** 402 plan_expired — trial over and no subscription. */
export const planExpired = (message?: string) => new HttpError('plan_expired', message);

/** Converts a ZodError into a 400 validation HttpError with `fields`. */
export function validationError(err: z.ZodError, message?: string): HttpError {
  const fields = issuesToFields(err.issues);
  const first = err.issues[0]?.message;
  return new HttpError('validation', message ?? (err.issues.length === 1 && first ? first : undefined), {
    fields,
  });
}

const HTTP_STATUS_CODES: Partial<Record<number, ErrorCode>> = {
  // SPEC §7: 400 = `validation` (e.g. Hono's "Malformed JSON in request body").
  400: 'validation',
  401: 'unauthenticated',
  402: 'plan_limit',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
};

/** Hono `app.onError` handler. */
export const errorHandler: ErrorHandler<AppEnv> = (err, c) => {
  if (err instanceof HttpError) {
    const res = c.json(err.toBody(), err.status);
    if (err.headers) for (const [k, v] of Object.entries(err.headers)) res.headers.set(k, v);
    return res;
  }
  if (err instanceof z.ZodError) {
    const e = validationError(err);
    return c.json(e.toBody(), e.status);
  }
  if (err instanceof HTTPException) {
    const status = err.status as ContentfulStatusCode;
    const code = HTTP_STATUS_CODES[status] ?? (status >= 500 ? 'internal' : 'bad_request');
    if (status >= 500) console.error('HTTPException', c.req.method, c.req.path, err);
    const body: ApiErrorBody = { error: { code, message: err.message || DEFAULT_ERROR_MESSAGES[code] } };
    return c.json(body, status);
  }
  console.error('Unhandled error', c.req.method, c.req.path, err);
  // Hono catches errors before Sentry's wrapper can see them; report explicitly (no-op when SENTRY_DSN is unset).
  captureException(err);
  const body: ApiErrorBody = { error: { code: 'internal', message: DEFAULT_ERROR_MESSAGES.internal } };
  return c.json(body, 500);
};

/** JSON 404 for unknown API routes. */
export const notFoundHandler: NotFoundHandler<AppEnv> = (c) =>
  c.json({ error: { code: 'not_found', message: 'Not found.' } } satisfies ApiErrorBody, 404);

// Validation ----------------------------------------------------------------------------------------------------------

/** Parses `value` with `schema` or throws a 400 validation HttpError. */
export function parseOrThrow<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw validationError(r.error);
  return r.data;
}

/**
 * Hono validator middleware backed by zod v4:
 *   app.post('/', validate('json', CreateCodeInputSchema), (c) => { const body = c.req.valid('json'); … })
 * Targets: 'json' | 'query' | 'param' | 'form' | 'header' | 'cookie'. Invalid → 400 `validation` with `fields`.
 */
export function validate<Target extends keyof ValidationTargets, S extends z.ZodType>(
  target: Target,
  schema: S,
) {
  return validator(target, (value) => parseOrThrow(schema, value) as z.output<S>);
}

/** Reads + validates the JSON body (400 on malformed JSON). */
export async function readJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new HttpError('validation', 'Request body must be valid JSON.');
  }
  return parseOrThrow(schema, body);
}

/** Validates the query string (single values; use c.req.queries() for repeated keys). */
export function readQuery<S extends z.ZodType>(c: Context, schema: S): z.output<S> {
  return parseOrThrow(schema, c.req.query());
}

/** `c.json(data, status)` — spelled out for symmetry with the SPEC. */
export function json<T>(c: Context, data: T, status: ContentfulStatusCode = 200) {
  return c.json(data as never, status);
}

/** `{ ok: true }` */
export function ok(c: Context) {
  return c.json({ ok: true as const });
}

// CORS / origin checks ----------------------------------------------------------------------------------------------

/** Origins allowed to call the API with credentials (APP_URL; plus localhost in development). */
export function isAllowedOrigin(
  env: Pick<Env, 'APP_URL' | 'ENVIRONMENT'>,
  origin: string | null | undefined,
): boolean {
  if (!origin) return false;
  const app = new URL(env.APP_URL).origin;
  if (origin === app) return true;
  // www / apex twin of APP_URL
  try {
    const o = new URL(origin);
    const a = new URL(app);
    if (o.protocol === a.protocol && (o.host === `www.${a.host}` || `www.${o.host}` === a.host)) return true;
    if (env.ENVIRONMENT === 'development' && (o.hostname === 'localhost' || o.hostname === '127.0.0.1'))
      return true;
  } catch {
    return false;
  }
  return false;
}

/** CORS for /api/*: credentials, X-Org-Id header, APP_URL origin. */
export const apiCors: MiddlewareHandler<AppEnv> = (c, next) =>
  cors({
    origin: (origin) => (isAllowedOrigin(c.env, origin) ? origin : null),
    credentials: true,
    allowHeaders: ['Content-Type', 'X-Org-Id', 'Authorization'],
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // X-Next-Cursor: continuation of a multi-part CSV export (routes/analytics.ts).
    exposeHeaders: ['Content-Disposition', 'Retry-After', 'X-Next-Cursor'],
    maxAge: 86400,
  })(c, next);

/** Public files (/f/*) are readable from any origin so the designer can draw logos onto a canvas. */
export const publicFilesCors = cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'], maxAge: 86400 });

/**
 * Routes whose form is served by the API itself (not by the web app), so their POST legitimately carries the API's
 * own origin. The route re-checks the origin strictly (see routes/auth.ts `fromApiOrigin`).
 */
const API_ORIGIN_FORM_ROUTES = new Set(['/api/auth/verify']);

function apiOrigin(env: Pick<Env, 'API_URL'>): string | null {
  try {
    return new URL(env.API_URL).origin;
  } catch {
    return null;
  }
}

/**
 * CSRF guard for cookie-authenticated mutations: when a browser sends an Origin header on a non-safe method,
 * it must be an allowed origin. Requests without Origin (server-to-server, curl, tests) pass.
 * Webhooks are exempt (they are mounted with their own signature checks); the magic-link confirm page posts from
 * the API origin itself.
 */
export const originGuard: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method;
  if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    method !== 'OPTIONS' &&
    !c.req.path.startsWith('/api/webhooks/')
  ) {
    const origin = c.req.header('Origin');
    const ownForm = API_ORIGIN_FORM_ROUTES.has(c.req.path) && origin === apiOrigin(c.env);
    if (origin && !ownForm && !isAllowedOrigin(c.env, origin)) {
      throw forbidden('Cross-site request blocked.');
    }
  }
  await next();
};
