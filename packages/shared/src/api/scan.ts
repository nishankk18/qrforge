/**
 * Public scan-path routes (owner: W-SCAN). NOT under /api — served on the short-link host and customer domains.
 * Landing pages post plain HTML forms (application/x-www-form-urlencoded), so numbers arrive as strings.
 *
 * - GET  /:slug                 → 302 redirect / landing page / paused, expired or password page
 * - POST /:slug/unlock          UnlockInput (form)   → 303 back to /:slug with a signed unlock cookie (12 h, per slug);
 *                                                    wrong password → password page again with an error (rate limited)
 * - GET  /:slug/contact.vcf     → text/vcard (vcard type)
 * - GET  /:slug/event.ics       → text/calendar (event type)
 * - POST /:slug/feedback        FeedbackInput (form) → thank-you page (feedback type; rate limited)
 * - GET  /health                → { ok: true, … }
 * - GET  /  (short host)        → 302 APP_URL
 */
import * as z from 'zod';

/** Lifetime of the per-slug unlock cookie set after a correct password. */
export const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000;

export const UnlockInputSchema = z.object({
  password: z.string().min(1, 'Enter the password').max(128),
});
export type UnlockInput = z.input<typeof UnlockInputSchema>;

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const FeedbackInputSchema = z.object({
  /** 1–5 stars (form field → coerced). */
  rating: z.coerce.number().int().min(1, 'Pick a rating').max(5),
  comment: optionalText(2000),
  /** Only asked when the code's content has `askEmail: true`; '' = not given. */
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .optional()
    .transform((v) => (v ? v : undefined))
    .pipe(z.email('Enter a valid email address').optional()),
  /** Honeypot — must stay empty. */
  website: z.string().max(0).optional(),
});
export type FeedbackInput = z.input<typeof FeedbackInputSchema>;
export type FeedbackData = z.output<typeof FeedbackInputSchema>;
