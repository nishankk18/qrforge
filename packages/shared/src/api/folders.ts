/**
 * Folders, design templates and uploads (owner: W-CODES). Reads: viewer+; writes: editor+.
 *
 * Folders
 * - GET    /folders                         → ListResponse<Folder>   (all folders, sorted by name)
 * - POST   /folders        FolderInput      → Folder
 * - PATCH  /folders/:id    FolderInput      → Folder
 * - DELETE /folders/:id                     → OkResponse (codes move to "no folder")
 *
 * Templates (saved designs)
 * - GET    /templates                       → ListResponse<DesignTemplate>
 * - POST   /templates      CreateTemplateInput → DesignTemplate
 * - DELETE /templates/:id                   → OkResponse
 *
 * Uploads
 * - POST   /uploads   multipart: file, purpose (UploadPurpose)  → UploadResult
 *          size/MIME limits per purpose below; key `o/<orgId>/<nanoid>.<ext>`
 * - GET    /f/:key+   (public, not under /api) streams from R2 with long cache headers + CORS *
 */
import * as z from 'zod';
import { DesignSchema } from '../design';
import { UPLOAD_PURPOSES, type UploadPurpose } from './models';

export const FolderInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter a folder name').max(60),
});
export type FolderInput = z.input<typeof FolderInputSchema>;

export const CreateTemplateInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter a template name').max(60),
  design: DesignSchema,
});
export type CreateTemplateInput = z.input<typeof CreateTemplateInputSchema>;

export const UploadPurposeSchema = z.enum(UPLOAD_PURPOSES);

const MB = 1024 * 1024;

export interface UploadRule {
  maxBytes: number;
  mimeTypes: readonly string[];
  /** For the file picker `accept` attribute. */
  accept: string;
  label: string;
}

/** Per-purpose limits (SPEC §7). SVG is only allowed for logos (never on landing pages). */
export const UPLOAD_RULES: Record<UploadPurpose, UploadRule> = {
  logo: {
    maxBytes: 5 * MB,
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'],
    accept: 'image/png,image/jpeg,image/webp,image/svg+xml',
    label: 'PNG, JPG, WebP or SVG · up to 5 MB',
  },
  avatar: {
    maxBytes: 5 * MB,
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    accept: 'image/png,image/jpeg,image/webp',
    label: 'PNG, JPG or WebP · up to 5 MB',
  },
  image: {
    maxBytes: 5 * MB,
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    accept: 'image/png,image/jpeg,image/webp',
    label: 'PNG, JPG or WebP · up to 5 MB',
  },
  pdf: {
    maxBytes: 20 * MB,
    mimeTypes: ['application/pdf'],
    accept: 'application/pdf',
    label: 'PDF · up to 20 MB',
  },
  audio: {
    maxBytes: 20 * MB,
    mimeTypes: ['audio/mpeg', 'audio/mp3'],
    accept: 'audio/mpeg,.mp3',
    label: 'MP3 · up to 20 MB',
  },
  video: {
    maxBytes: 50 * MB,
    mimeTypes: ['video/mp4'],
    accept: 'video/mp4',
    label: 'MP4 · up to 50 MB',
  },
  // Workspace uploads through POST /uploads. Support-ticket screenshots (POST /support/tickets) are stricter:
  // PNG/JPEG/WebP only, ≤ 5 MB (see apps/worker/src/routes/support.ts and the /help/contact form).
  attachment: {
    maxBytes: 5 * MB,
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'],
    accept: 'image/png,image/jpeg,image/webp,image/gif,application/pdf',
    label: 'Screenshot or PDF · up to 5 MB',
  },
};

/** File extension used in R2 keys for each accepted MIME type. */
export const MIME_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'video/mp4': 'mp4',
};

/** Client-side pre-check; returns an error message or null. */
export function checkUpload(purpose: UploadPurpose, file: { size: number; type: string }): string | null {
  const rule = UPLOAD_RULES[purpose];
  if (!rule.mimeTypes.includes(file.type)) return `Unsupported file type. Allowed: ${rule.label}.`;
  if (file.size > rule.maxBytes) return `File is too large. Allowed: ${rule.label}.`;
  return null;
}
