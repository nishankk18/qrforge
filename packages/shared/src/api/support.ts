/**
 * Support tickets & help-article votes (owner: W-OPS).
 *
 * - POST /support/tickets   (public; JSON CreateTicketInput or multipart with the same fields + optional `attachment` file)
 *                           → CreateTicketResponse. Rate limited. Emails SUPPORT_EMAIL + auto-reply.
 *                           priority 'high' when the logged-in org has prioritySupport.
 * - GET  /support/tickets   (logged in: tickets by the user's email/user id) → ListResponse<TicketSummary>
 * - GET  /support/tickets/:id            (logged in, own ticket by user id or email) → TicketDetail
 * - POST /support/tickets/:id/messages   CustomerTicketMessageInput → TicketDetail (reopens it, emails support)
 * - POST /support/votes     ArticleVoteInput (public, rate limited) → OkResponse
 */
import * as z from 'zod';
import { PaginationQuerySchema, type ListResponse } from './common';
import { TICKET_TOPICS, type TicketSummary } from './models';

export const CreateTicketInputSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
  topic: z.enum(TICKET_TOPICS),
  /** Short link or code URL the question is about (free text). */
  codeLink: z.string().trim().max(300).optional(),
  message: z.string().trim().min(10, 'Please describe the problem (at least 10 characters)').max(5000),
  /** Honeypot — must stay empty (bots fill every field). */
  website: z.string().max(0, 'Leave this field empty').optional(),
  /**
   * Cloudflare Turnstile token (multipart forms may send it as the widget's own field `cf-turnstile-response`).
   * Required for tickets from visitors who are not signed in, when the API has TURNSTILE_SECRET_KEY set.
   */
  turnstileToken: z.string().max(4096).optional(),
});
export type CreateTicketInput = z.input<typeof CreateTicketInputSchema>;

export interface CreateTicketResponse {
  id: string;
}

export const ListTicketsQuerySchema = PaginationQuerySchema;
export type ListTicketsResponse = ListResponse<TicketSummary>;

/** A customer's reply in their ticket thread. */
export const CustomerTicketMessageInputSchema = z.object({
  body: z.string().trim().min(1, 'Write a message').max(5000, 'Keep it under 5,000 characters'),
});
export type CustomerTicketMessageInput = z.input<typeof CustomerTicketMessageInputSchema>;

export const ArticleVoteInputSchema = z.object({
  /** Help article slug, e.g. "getting-started/create-your-first-code". */
  slug: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[a-z0-9][a-z0-9/_-]*$/, 'Invalid article'),
  helpful: z.boolean(),
});
export type ArticleVoteInput = z.input<typeof ArticleVoteInputSchema>;

export const TICKET_ATTACHMENT_FIELD = 'attachment';
