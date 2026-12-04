/**
 * QR code endpoints (owner: W-CODES). Base path `/api/codes`. Reads: viewer+; writes: editor+.
 *
 * - GET    /codes?q&folderId&type&mode&status&tag&trash=0|1&sort&page&pageSize  → ListCodesResponse
 *          (folderId=none → codes without folder; q matches name, slug and destination)
 * - POST   /codes              CreateCodeInput  → Code
 *          (dynamic: server generates a 7-char base62 slug unless `slug` is supplied & allowed [customSlug feature])
 * - GET    /codes/:id                           → Code
 * - PATCH  /codes/:id          UpdateCodeInput  → Code    (type & mode are immutable)
 * - POST   /codes/:id/duplicate DuplicateCodeInput? → Code
 * - DELETE /codes/:id                           → OkResponse   (moves to trash)
 * - DELETE /codes/:id?permanent=1               → OkResponse   (hard delete)
 * - POST   /codes/:id/restore                   → Code
 * - POST   /codes/bulk         BulkCreateInput  → BulkCreateResponse  (rows ≤ plan bulkRows)
 * - POST   /codes/batch        BatchCodesInput  → BatchCodesResponse  (pause/activate/move/trash/restore ≤ 200 codes)
 * - GET    /codes/:id/feedback?page&pageSize    → FeedbackListResponse
 *
 * Limits (402 plan_limit) apply on create/update/restore/duplicate/bulk; unsafe URLs → 400 unsafe_url. Every endpoint
 * here answers 402 plan_expired while the workspace's plan has ended (see EXPIRED_WORKSPACE_ALLOWED_API).
 * New static codes of the link types (url, email, sms, phone, location, whatsapp) are rejected with 400 validation
 * (`fields.mode`, message from `modeProblem`); existing ones keep working.
 */
import * as z from 'zod';
import { DesignSchema, normalizeDesign } from '../design';
import { QR_MODES, QR_TYPE_IDS, modeProblem, parseContent, safeParseContent } from '../qr-types';
import { RulesInputSchema } from '../rules';
import { PixelsSchema, UtmSchema } from '../tracking';
import { CUSTOM_SLUG_REGEX } from '../utils';
import { PaginationQuerySchema, queryBool, queryString, type ListResponse } from './common';
import { CODE_STATUSES, type Code, type CodeSummary, type FeedbackEntry } from './models';

/** Trashed codes are purged permanently by the daily cron after this many days. */
export const TRASH_RETENTION_DAYS = 30;

export const CODE_SORTS = ['updated', 'created', 'name', 'scans'] as const;
export type CodeSort = (typeof CODE_SORTS)[number];

export const CODE_NAME_MAX = 120;
export const MAX_TAGS = 10;

export const ListCodesQuerySchema = PaginationQuerySchema.extend({
  q: queryString(200),
  /** Folder id, or 'none' for codes without a folder. */
  folderId: queryString(64),
  type: z.enum(QR_TYPE_IDS).optional(),
  mode: z.enum(QR_MODES).optional(),
  status: z.enum(CODE_STATUSES).optional(),
  tag: queryString(32),
  /** '1' lists the trash. */
  trash: z.enum(['0', '1']).default('0'),
  sort: z.enum(CODE_SORTS).default('updated'),
});
export type ListCodesQuery = z.input<typeof ListCodesQuerySchema>;
export type ListCodesResponse = ListResponse<CodeSummary>;

export const TagsSchema = z
  .array(z.string().trim().min(1).max(32))
  .max(MAX_TAGS, `Up to ${MAX_TAGS} tags`)
  .transform((tags) => [...new Set(tags)]);

export const CustomSlugSchema = z
  .string()
  .trim()
  .regex(CUSTOM_SLUG_REGEX, 'Use 3–32 letters, numbers, - or _');

/** Statuses a user can set (blocked is admin-only). */
export const USER_CODE_STATUSES = ['active', 'paused'] as const;

const codeName = z.string().trim().min(1, 'Give your code a name').max(CODE_NAME_MAX);

const CreateCodeBaseSchema = z.object({
  name: codeName,
  type: z.enum(QR_TYPE_IDS),
  mode: z.enum(QR_MODES),
  /** Validated against contentSchemas[type]. */
  content: z.record(z.string(), z.unknown()),
  design: DesignSchema.optional(),
  folderId: z.string().max(64).nullable().optional(),
  /** Dynamic only. */
  rules: RulesInputSchema.optional(),
  /** Dynamic only (utmPixels). */
  utm: UtmSchema.nullable().optional(),
  /** Dynamic only (utmPixels). */
  pixels: PixelsSchema.nullable().optional(),
  tags: TagsSchema.optional(),
  /** Custom domain (dynamic, customDomain feature). */
  domainId: z.string().max(64).nullable().optional(),
  /** Custom slug (dynamic, customSlug feature). */
  slug: CustomSlugSchema.optional(),
  status: z.enum(USER_CODE_STATUSES).optional(),
});

/**
 * Create input. Output has `content` parsed by the type's schema and `design` normalised
 * (defaults + ecc 'H' when a logo is present).
 */
export const CreateCodeInputSchema = CreateCodeBaseSchema.superRefine((v, ctx) => {
  // Static link codes (url, email, sms, phone, location, whatsapp) can no longer be created: modeProblem explains why.
  const problem = modeProblem(v.type, v.mode);
  if (problem) ctx.addIssue({ code: 'custom', path: ['mode'], message: problem });
  const r = safeParseContent(v.type, v.content);
  if (!r.success) {
    for (const issue of r.error.issues) {
      ctx.addIssue({ code: 'custom', path: ['content', ...issue.path], message: issue.message });
    }
  }
}).transform((v) => ({
  ...v,
  content: parseContent(v.type, v.content),
  design: normalizeDesign(v.design),
}));

/** What clients send. */
export type CreateCodeInput = z.input<typeof CreateCodeInputSchema>;
/** What handlers receive after validation. */
export type CreateCodeData = z.output<typeof CreateCodeInputSchema>;

/**
 * Update input (all optional). `content` must be validated by the handler with
 * `parseContent(existing.type, content)` because the type is not part of the body.
 */
export const UpdateCodeInputSchema = z.object({
  name: codeName.optional(),
  content: z.record(z.string(), z.unknown()).optional(),
  /** Normalised like on create (defaults + ecc 'H' when a logo is present). */
  design: DesignSchema.optional().transform((d) => (d === undefined ? undefined : normalizeDesign(d))),
  folderId: z.string().max(64).nullable().optional(),
  rules: RulesInputSchema.optional(),
  utm: UtmSchema.nullable().optional(),
  pixels: PixelsSchema.nullable().optional(),
  tags: TagsSchema.optional(),
  domainId: z.string().max(64).nullable().optional(),
  slug: CustomSlugSchema.optional(),
  status: z.enum(USER_CODE_STATUSES).optional(),
});
export type UpdateCodeInput = z.input<typeof UpdateCodeInputSchema>;
export type UpdateCodeData = z.output<typeof UpdateCodeInputSchema>;

export const DuplicateCodeInputSchema = z.object({ name: codeName.optional() });
export type DuplicateCodeInput = z.input<typeof DuplicateCodeInputSchema>;

export const DeleteCodeQuerySchema = z.object({ permanent: queryBool.optional() });

export const BULK_MAX_ROWS = 500;

/** Rows are validated one by one with CreateCodeInputSchema so a bad row doesn't fail the batch. */
export const BulkCreateInputSchema = z.object({
  rows: z.array(z.unknown()).min(1, 'Add at least one row').max(BULK_MAX_ROWS),
});
export interface BulkCreateInput {
  rows: CreateCodeInput[];
}

export interface BulkRowError {
  /** 0-based index into `rows`. */
  row: number;
  message: string;
  fields?: Record<string, string>;
}

export interface BulkCreateResponse {
  created: Code[];
  errors: BulkRowError[];
}

/** Max codes per POST /codes/batch. */
export const BATCH_MAX_IDS = 200;
export const BATCH_ACTIONS = ['pause', 'activate', 'move', 'trash', 'restore'] as const;
export type BatchAction = (typeof BATCH_ACTIONS)[number];

/**
 * One action on many codes, with the same permission, plan and cache rules as the single-code endpoints.
 * `folderId` is required for `move` (null = no folder).
 */
export const BatchCodesInputSchema = z
  .object({
    ids: z
      .array(z.string().min(1).max(64))
      .min(1, 'Select at least one code')
      .max(BATCH_MAX_IDS, `Select at most ${BATCH_MAX_IDS} codes at a time`)
      .transform((ids) => [...new Set(ids)]),
    action: z.enum(BATCH_ACTIONS),
    folderId: z.string().min(1).max(64).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.action === 'move' && v.folderId === undefined) {
      ctx.addIssue({ code: 'custom', path: ['folderId'], message: 'Choose a folder' });
    }
  });
export type BatchCodesInput = z.input<typeof BatchCodesInputSchema>;

export interface BatchCodeError {
  id: string;
  message: string;
}

export interface BatchCodesResponse {
  /** Codes the action succeeded for (already in the requested state counts as success). */
  updated: number;
  /** Codes that were left unchanged, with the reason (not found, blocked, in the trash, plan limit, …). */
  errors: BatchCodeError[];
}

export const FeedbackQuerySchema = PaginationQuerySchema;
export interface FeedbackListResponse extends ListResponse<FeedbackEntry> {
  /** Average rating over all feedback (null when none). */
  average: number | null;
}
