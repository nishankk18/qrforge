/**
 * API error contract (SPEC §7): every non-2xx JSON response is `ApiErrorBody`.
 */
import type { FeatureKey, LimitKey } from '../plans';

export const ERROR_CODES = [
  'validation',
  'unauthenticated',
  'forbidden',
  'not_found',
  'plan_limit',
  'plan_expired',
  'conflict',
  'rate_limited',
  'internal',
  'unsafe_url',
  'payload_too_large',
  'unsupported_media_type',
  'bad_request',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status for each error code. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  validation: 400,
  bad_request: 400,
  unsafe_url: 400,
  unauthenticated: 401,
  plan_limit: 402,
  plan_expired: 402,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal: 500,
};

export interface ApiErrorDetail {
  code: ErrorCode;
  message: string;
  /** For plan_limit: which limit or feature was hit, e.g. 'dynamicCodes' or 'smartRedirects'. */
  limit?: LimitKey | FeatureKey;
  /** For validation: dotted field path → message (e.g. "content.url"). */
  fields?: Record<string, string>;
}

export interface ApiErrorBody {
  error: ApiErrorDetail;
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  const e = (value as ApiErrorBody | null)?.error;
  return !!e && typeof e === 'object' && typeof e.code === 'string' && typeof e.message === 'string';
}

/** Minimal issue shape (compatible with zod issues). */
export interface IssueLike {
  path: readonly PropertyKey[];
  message: string;
}

/** Converts zod issues to `{ "content.url": "Enter a valid…" }` (first message per path wins). */
export function issuesToFields(issues: readonly IssueLike[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map((p) => String(p)).join('.') || '_';
    if (!(key in fields)) fields[key] = issue.message;
  }
  return fields;
}

/**
 * Message of the 402 `plan_expired` every locked workspace endpoint answers once the plan has ended (trial over
 * without paying, or the subscription ended). The app shows its "Your plan has ended" lock screen for it.
 */
export const PLAN_EXPIRED_MESSAGE =
  'Your plan has ended, so this workspace is locked. Renew your plan to switch your QR codes back on.';

/** Friendly default messages per code. */
export const DEFAULT_ERROR_MESSAGES: Record<ErrorCode, string> = {
  validation: 'Please check the highlighted fields.',
  bad_request: 'The request could not be processed.',
  unsafe_url: 'This link looks unsafe and cannot be used.',
  unauthenticated: 'Please sign in to continue.',
  plan_limit: 'Your plan limit has been reached.',
  plan_expired: PLAN_EXPIRED_MESSAGE,
  forbidden: "You don't have permission to do that.",
  not_found: 'Not found.',
  conflict: 'That conflicts with existing data.',
  payload_too_large: 'The file is too large.',
  unsupported_media_type: 'This file type is not supported.',
  rate_limited: 'Too many requests. Please wait a minute and try again.',
  internal: 'Something went wrong on our side. Please try again.',
};
