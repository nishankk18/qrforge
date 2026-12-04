/**
 * Typed API client for the worker (SPEC §12).
 *
 *   const me = await api.get<Me>('/me');
 *   const code = await api.post<Code>('/codes', input);
 *   await api.patch<Code>(`/codes/${id}`, { name });
 *   await api.del(`/codes/${id}`, { permanent: 1 });
 *   const { key } = await uploadFile(file, 'logo', { onProgress: (p) => … });
 *
 * - credentials: 'include' (session cookie), `X-Org-Id` from localStorage (active workspace)
 * - non-2xx → throws ApiError { status, code, message, limit, fields }
 * - every ApiError is broadcast to `onApiError` listeners (the shell opens the upgrade dialog on 402s)
 */
import { trimTrailingSlashes } from '@qrforge/shared';
import {
  DEFAULT_ERROR_MESSAGES,
  isApiErrorBody,
  type ApiErrorDetail,
  type ErrorCode,
  type OkResponse,
  type UploadPurpose,
  type UploadResult,
} from '@qrforge/shared/api';

/** API origin (no trailing slash). */
export const API_URL: string = trimTrailingSlashes(import.meta.env.PUBLIC_API_URL || 'http://localhost:8787');

/** Short-link origin used for display when the API didn't return a shortUrl. */
export const SHORT_URL: string = trimTrailingSlashes(import.meta.env.PUBLIC_SHORT_URL || API_URL);

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

function toQueryString(query?: QueryParams): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) if (v !== undefined && v !== null && v !== '') params.append(key, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Absolute API URL: apiUrl('/codes', { page: 2 }) → `${API_URL}/api/codes?page=2`. */
export function apiUrl(path: string, query?: QueryParams): string {
  return `${API_URL}/api${path.startsWith('/') ? path : `/${path}`}${toQueryString(query)}`;
}

/** Public URL of an uploaded R2 object: `${API_URL}/f/<key>`. Absolute URLs / data URLs pass through. */
export function fileUrl(key: string): string {
  if (/^(https?:|data:|blob:)/.test(key)) return key;
  return `${API_URL}/f/${key.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`;
}

// ───────────────────────── active org ─────────────────────────

const ORG_STORAGE_KEY = 'qf.activeOrgId';
export const ORG_CHANGE_EVENT = 'qf:active-org-change';

/**
 * Active workspace id (sent as X-Org-Id). null = server picks the first membership.
 * Stored per tab (sessionStorage) so switching in one tab never changes another tab's workspace mid-session;
 * localStorage remembers the last choice for new tabs.
 */
export function getActiveOrgId(): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const tab = sessionStorage.getItem(ORG_STORAGE_KEY);
    if (tab) return tab === '-' ? null : tab;
    const last = localStorage.getItem(ORG_STORAGE_KEY);
    if (last) sessionStorage.setItem(ORG_STORAGE_KEY, last);
    return last;
  } catch {
    return null;
  }
}

/** Sets (or clears) the active workspace and notifies listeners (`ORG_CHANGE_EVENT` on window). */
export function setActiveOrgId(orgId: string | null): void {
  try {
    if (orgId) {
      sessionStorage.setItem(ORG_STORAGE_KEY, orgId);
      localStorage.setItem(ORG_STORAGE_KEY, orgId);
    } else {
      sessionStorage.setItem(ORG_STORAGE_KEY, '-');
      localStorage.removeItem(ORG_STORAGE_KEY);
    }
  } catch {
    /* storage unavailable (private mode) — header just won't be sent */
  }
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent(ORG_CHANGE_EVENT, { detail: orgId }));
}

// ───────────────────────── errors ─────────────────────────

export type ClientErrorCode = ErrorCode | 'network' | 'unknown';

export class ApiError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  readonly limit?: ApiErrorDetail['limit'];
  readonly fields?: Record<string, string>;

  constructor(status: number, code: ClientErrorCode, message: string, extra: Partial<ApiErrorDetail> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.limit = extra.limit;
    this.fields = extra.fields;
  }

  /** 402 plan_limit / plan_expired. */
  get isPlanError(): boolean {
    return this.code === 'plan_limit' || this.code === 'plan_expired';
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Human message for any thrown value. */
export function errorMessage(error: unknown, fallback = DEFAULT_ERROR_MESSAGES.internal): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/** Field errors of a validation ApiError (empty object otherwise). */
export function fieldErrors(error: unknown): Record<string, string> {
  return error instanceof ApiError && error.fields ? error.fields : {};
}

type ApiErrorListener = (error: ApiError) => void;
const listeners = new Set<ApiErrorListener>();

/** Subscribe to every ApiError thrown by the client. Returns an unsubscribe function. */
export function onApiError(listener: ApiErrorListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(error: ApiError): void {
  for (const l of listeners) {
    try {
      l(error);
    } catch (err) {
      console.error(err);
    }
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* not JSON */
  }
  if (isApiErrorBody(body)) {
    return new ApiError(res.status, body.error.code, body.error.message, body.error);
  }
  const code: ClientErrorCode =
    res.status === 401
      ? 'unauthenticated'
      : res.status === 403
        ? 'forbidden'
        : res.status === 404
          ? 'not_found'
          : res.status === 429
            ? 'rate_limited'
            : res.status >= 500
              ? 'internal'
              : 'unknown';
  const message = code === 'unknown' ? `Request failed (${res.status}).` : DEFAULT_ERROR_MESSAGES[code];
  return new ApiError(res.status, code, message);
}

// ───────────────────────── requests ─────────────────────────

export interface RequestOptions {
  query?: QueryParams;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Don't broadcast errors to onApiError listeners (e.g. background polling). */
  silent?: boolean;
}

function buildHeaders(extra?: Record<string, string>, json = false): Headers {
  const headers = new Headers(extra);
  headers.set('Accept', 'application/json');
  if (json) headers.set('Content-Type', 'application/json');
  const orgId = getActiveOrgId();
  if (orgId && !headers.has('X-Org-Id')) headers.set('X-Org-Id', orgId);
  return headers;
}

async function send(
  method: string,
  path: string,
  body: unknown,
  opts: RequestOptions = {},
): Promise<Response> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const hasJson = body !== undefined && !isForm;
  let res: Response;
  try {
    res = await fetch(apiUrl(path, opts.query), {
      method,
      credentials: 'include',
      headers: buildHeaders(opts.headers, hasJson),
      body: isForm ? (body as FormData) : hasJson ? JSON.stringify(body) : undefined,
      signal: opts.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    const error = new ApiError(
      0,
      'network',
      'Could not reach the server. Check your connection and try again.',
    );
    if (!opts.silent) emit(error);
    throw error;
  }
  if (!res.ok) {
    const error = await toApiError(res);
    if (!opts.silent) emit(error);
    throw error;
  }
  return res;
}

async function request<T>(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
  const res = await send(method, path, body, opts);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('Content-Type') ?? '';
  return (type.includes('application/json') ? await res.json() : await res.text()) as T;
}

/** Triggers a browser download for a Blob. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function filenameFrom(res: Response, fallback: string): string {
  const cd = res.headers.get('Content-Disposition') ?? '';
  const star = cd.match(/filename\*=UTF-8''([^;]+)/i);
  if (star) return decodeURIComponent(star[1]);
  const plain = cd.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1] : fallback;
}

export const api = {
  get: <T>(path: string, query?: QueryParams, opts?: Omit<RequestOptions, 'query'>) =>
    request<T>('GET', path, undefined, { ...opts, query }),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, body, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', path, body, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, body, opts),
  del: <T = OkResponse>(path: string, query?: QueryParams, opts?: Omit<RequestOptions, 'query'>) =>
    request<T>('DELETE', path, undefined, { ...opts, query }),
  /** Raw Response (non-2xx still throws ApiError). */
  raw: (method: string, path: string, body?: unknown, opts?: RequestOptions) =>
    send(method, path, body, opts),
  /** GETs a file endpoint (CSV export, data export) and saves it with the server-provided filename. */
  download: async (path: string, query?: QueryParams, fallbackName = 'download'): Promise<void> => {
    const res = await send('GET', path, undefined, { query });
    saveBlob(await res.blob(), filenameFrom(res, fallbackName));
  },
  /**
   * GETs a multi-part export (`/analytics/export.csv`): each response may carry `X-Next-Cursor`; the same URL is
   * requested again with `&cursor=<value>` until none comes back, and the parts are saved as one file.
   */
  downloadParts: async (
    path: string,
    query: QueryParams | undefined,
    fallbackName: string,
    opts: { onPart?: (parts: number) => void; signal?: AbortSignal } = {},
  ): Promise<void> => {
    let filename = fallbackName;
    const parts = await collectExportParts(async (cursor) => {
      const res = await send('GET', path, undefined, {
        query: cursor ? { ...query, cursor } : query,
        signal: opts.signal,
      });
      if (!cursor) filename = filenameFrom(res, fallbackName);
      return { blob: await res.blob(), next: res.headers.get(EXPORT_NEXT_HEADER) };
    }, opts.onPart);
    saveBlob(new Blob(parts, { type: parts[0]?.type || 'text/csv' }), filename);
  },
};

/** Response header of a multi-part export (shared ANALYTICS_EXPORT_NEXT_HEADER). */
const EXPORT_NEXT_HEADER = 'X-Next-Cursor';
/** Safety stop for a server that keeps sending cursors (2,500 rows per part by default → 1M rows). */
export const MAX_EXPORT_PARTS = 400;

/**
 * Fetches every part of a cursor-paged export in order. Stops when a part has no `next` cursor; throws when the
 * server repeats a cursor or sends more than MAX_EXPORT_PARTS parts (never loops forever).
 */
export async function collectExportParts(
  fetchPart: (cursor: string | null) => Promise<{ blob: Blob; next: string | null }>,
  onPart?: (parts: number) => void,
  maxParts = MAX_EXPORT_PARTS,
): Promise<Blob[]> {
  const parts: Blob[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const { blob, next } = await fetchPart(cursor);
    parts.push(blob);
    onPart?.(parts.length);
    if (!next) return parts;
    if (seen.has(next) || parts.length >= maxParts) {
      throw new ApiError(0, 'internal', 'The export is too large to download in one go. Pick a shorter date range.');
    }
    seen.add(next);
    cursor = next;
  }
}

export interface UploadOptions {
  /** 0..1 */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Uploads a file to `POST /api/uploads` (multipart `file` + `purpose`) with progress events (XHR).
 * Resolves to `{ key, url, size, contentType }`.
 */
export function uploadFile(
  file: File | Blob,
  purpose: UploadPurpose,
  opts: UploadOptions = {},
): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file, file instanceof File ? file.name : 'upload');
    form.append('purpose', purpose);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl('/uploads'));
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    const orgId = getActiveOrgId();
    if (orgId) xhr.setRequestHeader('X-Org-Id', orgId);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        opts.onProgress?.(1);
        resolve(body as UploadResult);
        return;
      }
      const error = isApiErrorBody(body)
        ? new ApiError(xhr.status, body.error.code, body.error.message, body.error)
        : new ApiError(xhr.status, xhr.status === 413 ? 'payload_too_large' : 'unknown', 'Upload failed.');
      emit(error);
      reject(error);
    };
    xhr.onerror = () => {
      const error = new ApiError(0, 'network', 'Upload failed — check your connection.');
      emit(error);
      reject(error);
    };
    xhr.onabort = () => reject(new DOMException('Upload aborted', 'AbortError'));
    opts.signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
}

// ───────────────────────── query keys ─────────────────────────

/**
 * Shared TanStack Query keys so pages invalidate each other consistently
 * (e.g. creating a code → invalidate queryKeys.codes() and queryKeys.me).
 */
export const queryKeys = {
  me: ['me'] as const,
  codes: (params?: object) => (params ? (['codes', params] as const) : (['codes'] as const)),
  code: (id: string) => ['code', id] as const,
  codeFeedback: (id: string, params?: object) => ['code', id, 'feedback', params ?? {}] as const,
  folders: ['folders'] as const,
  templates: ['templates'] as const,
  analytics: (params?: object) => (params ? (['analytics', params] as const) : (['analytics'] as const)),
  billing: ['billing'] as const,
  team: ['team'] as const,
  domains: ['domains'] as const,
  tickets: ['tickets'] as const,
  providers: ['auth', 'providers'] as const,
  admin: (...parts: unknown[]) => ['admin', ...parts] as const,
};
