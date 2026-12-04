/**
 * Shared request/response building blocks: pagination, list envelope, ok response.
 */
import * as z from 'zod';

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;

/** `?page=1&pageSize=25` (query strings are coerced). */
export const PaginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

/** Every list endpoint returns this envelope. */
export interface ListResponse<T> {
  items: T[];
  total: number;
}

export interface OkResponse {
  ok: true;
}

/** `limit`/`offset` for SQL from page params. */
export function pageToLimitOffset(q: { page: number; pageSize: number }): { limit: number; offset: number } {
  return { limit: q.pageSize, offset: (q.page - 1) * q.pageSize };
}

/** Query boolean flag: accepts 1/0/true/false. */
export const queryBool = z
  .union([z.literal('1'), z.literal('0'), z.literal('true'), z.literal('false'), z.boolean()])
  .transform((v) => v === true || v === '1' || v === 'true');

/** Non-empty trimmed string or undefined (for optional query filters). */
export const queryString = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const idParam = z.string().min(1).max(64);
