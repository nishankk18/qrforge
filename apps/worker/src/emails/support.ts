/**
 * Support emails owned by W-OPS (reuse the shared layout from ./index).
 *
 * `ticketAutoReplyEmail` is the confirmation sent to whoever submitted the public contact form. Unlike the generic
 * `ticketReceivedEmail`, it never echoes submitted free text (message, or a name that is not a plain name): the form is
 * public, so echoing would let anyone send arbitrary text from our domain to any address.
 */
import { BRAND, COLORS, escapeHtml } from '@qrforge/shared';
import { TICKET_TOPIC_LABELS, type TicketTopic } from '@qrforge/shared/api';
import { emailQuote, layout, type EmailContent } from './index';

/** First name for the greeting when it looks like a plain name (letters, spaces, hyphens, apostrophes). */
export function greetingName(name: string): string | null {
  const first = name.trim().split(/\s+/)[0] ?? '';
  return /^[\p{L}][\p{L}\p{M}'-]{0,29}$/u.test(first) ? first : null;
}

export function ticketAutoReplyEmail(p: {
  name: string;
  ticketId: string;
  topic: TicketTopic;
}): EmailContent {
  const ref = p.ticketId.slice(0, 8);
  const subject = `We received your message [#${ref}]`;
  const first = greetingName(p.name);
  const hi = first ? `Hi ${first},` : 'Hi,';
  const topic = TICKET_TOPIC_LABELS[p.topic];
  return {
    subject,
    html: layout({
      title: subject,
      preheader: 'Thanks for getting in touch. We usually reply within one business day.',
      bodyHtml: `<p>${escapeHtml(hi)}</p><p>Thanks for contacting ${escapeHtml(BRAND.name)} support. We received your message about <strong>${escapeHtml(topic.toLowerCase())}</strong> and usually reply within one business day.</p><p>If you want to add something, just reply to this email.</p><p style="font-size:13px;color:${COLORS.muted}">Reference: #${escapeHtml(ref)}</p>`,
    }),
    text: `${hi}\n\nThanks for contacting ${BRAND.name} support. We received your message about ${topic.toLowerCase()} and usually reply within one business day.\n\nIf you want to add something, just reply to this email.\n\nReference: #${ref}`,
  };
}

/**
 * Internal notification: a signed-in customer replied in their ticket thread (the app's Support page). Reply-to is
 * the customer, like the first ticket email, so staff can answer from their mailbox or from the admin area.
 */
export function ticketCustomerReplyEmail(p: {
  ticketId: string;
  name: string;
  email: string;
  topic: TicketTopic;
  priority: 'normal' | 'high';
  message: string;
  /** The ticket was pending/closed and is open again. */
  reopened: boolean;
}): EmailContent {
  const ref = p.ticketId.slice(0, 8);
  const topic = TICKET_TOPIC_LABELS[p.topic] ?? p.topic;
  const subject = `${p.priority === 'high' ? '[PRIORITY] ' : ''}Customer reply [${p.topic}] ${p.name} · #${ref}`;
  const status = p.reopened ? 'The ticket was reopened.' : 'The ticket is open.';
  return {
    subject,
    html: layout({
      title: subject,
      heading: `New reply: ${topic}`,
      preheader: p.message.slice(0, 120),
      bodyHtml:
        `<p style="margin:0 0 12px;font-size:14px;color:${COLORS.muted}">${escapeHtml(`${p.name} <${p.email}> · ticket ${p.ticketId}`)}</p>` +
        emailQuote(p.message) +
        `<p style="margin:0;font-size:14px;color:${COLORS.muted}">${escapeHtml(status)}</p>`,
      footerNote: 'Internal notification. Reply to answer the customer directly.',
    }),
    text: `${p.name} <${p.email}> replied to ticket ${p.ticketId} (${topic}).\n${status}\n\n${p.message}`,
  };
}
