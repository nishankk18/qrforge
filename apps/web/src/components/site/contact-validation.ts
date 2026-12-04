/**
 * Client-side checks for the contact form (/help/contact). They mirror `CreateTicketInputSchema` in
 * `@qrforge/shared/api` (the unit tests keep the two in step) without shipping zod to the browser. The worker
 * validates again and its field errors are shown too.
 *
 * This module is bundled into the page script, so it must only use type imports from the shared package.
 */
import type { TicketTopic } from '@qrforge/shared/api';

export const TICKET_LIMITS = {
  nameMax: 100,
  emailMax: 254,
  codeLinkMax: 300,
  messageMin: 10,
  messageMax: 5000,
} as const;

/** What POST /api/support/tickets accepts as a screenshot (PNG/JPEG/WebP, sniffed server-side). */
export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const ATTACHMENT_ACCEPT = ATTACHMENT_TYPES.join(',');

export const TICKET_FIELDS = ['name', 'email', 'topic', 'codeLink', 'message'] as const;
export type TicketField = (typeof TICKET_FIELDS)[number];
export type TicketFormValues = Record<TicketField, string>;
export type TicketFormErrors = Partial<Record<TicketField | 'attachment', string>>;

/** Same messages as the shared zod schema, so client and server errors read the same. */
export const MESSAGES = {
  name: 'Enter your name',
  nameLong: `Keep your name under ${TICKET_LIMITS.nameMax + 1} characters`,
  email: 'Enter a valid email address',
  topic: 'Choose a topic',
  codeLink: `Keep the link under ${TICKET_LIMITS.codeLinkMax + 1} characters`,
  message: 'Please describe the problem (at least 10 characters)',
  messageLong: `Please keep your message under ${TICKET_LIMITS.messageMax.toLocaleString('en-US')} characters`,
  attachmentType: 'Attach a PNG, JPG or WebP image',
  attachmentSize: 'The screenshot must be 5 MB or smaller',
} as const;

/**
 * Pragmatic email check: one @, no spaces, a dot in the domain, no leading/trailing/double dots.
 * Stricter than `type="email"` so obvious typos are caught before the round trip.
 */
// (no look-behind: older Safari versions cannot parse it and the whole script would fail)
const EMAIL_RE =
  /^[A-Za-z0-9%+'_-]+(?:\.[A-Za-z0-9%+'_-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

export function isValidEmail(value: string): boolean {
  const v = value.trim();
  return v.length <= TICKET_LIMITS.emailMax && EMAIL_RE.test(v);
}

/** Validates the text fields. Returns an empty object when everything is fine. */
export function validateTicketForm(values: TicketFormValues, topics: readonly string[]): TicketFormErrors {
  const errors: TicketFormErrors = {};
  const name = values.name.trim();
  if (!name) errors.name = MESSAGES.name;
  else if (name.length > TICKET_LIMITS.nameMax) errors.name = MESSAGES.nameLong;

  if (!isValidEmail(values.email)) errors.email = MESSAGES.email;

  if (!topics.includes(values.topic)) errors.topic = MESSAGES.topic;

  if (values.codeLink.trim().length > TICKET_LIMITS.codeLinkMax) errors.codeLink = MESSAGES.codeLink;

  const message = values.message.trim();
  if (message.length < TICKET_LIMITS.messageMin) errors.message = MESSAGES.message;
  else if (message.length > TICKET_LIMITS.messageMax) errors.message = MESSAGES.messageLong;
  return errors;
}

/** Error message for a chosen screenshot, or null when it is acceptable (or absent). */
export function validateAttachment(file: { size: number; type: string } | null | undefined): string | null {
  if (!file || file.size === 0) return null;
  if (!(ATTACHMENT_TYPES as readonly string[]).includes(file.type)) return MESSAGES.attachmentType;
  if (file.size > ATTACHMENT_MAX_BYTES) return MESSAGES.attachmentSize;
  return null;
}

/**
 * Reads `?topic=&code=` (links from landing-page footers and the app). Unknown topics are ignored and the link is
 * trimmed to the allowed length so a crafted URL can never produce an invalid form.
 */
export function readPrefill(
  search: string,
  topics: readonly TicketTopic[],
): { topic?: TicketTopic; codeLink?: string } {
  const params = new URLSearchParams(search);
  const out: { topic?: TicketTopic; codeLink?: string } = {};
  const topic = params.get('topic');
  if (topic && (topics as readonly string[]).includes(topic)) out.topic = topic as TicketTopic;
  const code = params.get('code')?.trim();
  if (code) out.codeLink = code.slice(0, TICKET_LIMITS.codeLinkMax);
  return out;
}

/** Human error for a failed POST, from the HTTP status and the API error code. */
export function submitErrorMessage(status: number, code?: string): string {
  if (status === 0) return 'We could not reach the server. Check your connection and try again.';
  if (status === 429 || code === 'rate_limited')
    return 'You have sent several messages in a short time. Please wait a minute and try again.';
  if (status === 413 || code === 'payload_too_large') return MESSAGES.attachmentSize + '.';
  if (status === 400 || code === 'validation') return 'Please check the highlighted fields.';
  return 'Something went wrong on our side and your message was not sent. Please try again in a moment.';
}
