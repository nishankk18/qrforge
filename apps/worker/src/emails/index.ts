/**
 * Transactional email templates → `{ subject, html, text }` with one shared branded layout (SPEC §9, tokens §12).
 *
 * Shared contract — the function names/signatures below are used by W-BILLING (trial emails) and W-OPS (support
 * emails); keep them stable. Builders that need new templates create `emails/<area>.ts` and reuse `layout()` plus
 * the small building blocks exported here (`emailButton`, `emailParagraph`, `emailNote`, `emailQuote`,
 * `emailLinkFallback`, `textFooter`).
 *
 * Email-client rules followed here: table layout, inline styles only (no <style>, no SVG, no web fonts required),
 * max width 560 px, a hidden preheader, and a plain-text alternative for every message. Every dynamic value is
 * HTML-escaped. Voice: plain, friendly, short sentences, no exclamation marks.
 */
import {
  BRAND,
  COLORS,
  FONTS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  TICKET_TOPIC_LABELS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  escapeHtml,
  formatPrice,
  planName,
  priceFor,
  type Role,
  type TicketTopic,
} from '@qrforge/shared';

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

// ───────────────────────── building blocks ─────────────────────────

const FONT = FONTS.body;
const DISPLAY = FONTS.display;
const MONO = FONTS.mono;

/** Bulletproof button (table cell with background, works in Outlook and Gmail). */
export function emailButton(url: string, label: string): string {
  const href = escapeHtml(url);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px">
<tr><td align="center" bgcolor="${COLORS.accent}" style="border-radius:10px;background:${COLORS.accent}">
<a href="${href}" target="_blank" rel="noopener" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:10px">${escapeHtml(label)}</a>
</td></tr></table>`;
}

/** A body paragraph. `html` must already be escaped/trusted markup. */
export function emailParagraph(html: string): string {
  return `<p style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:24px;color:${COLORS.body}">${html}</p>`;
}

/** Small muted note (plain text, escaped here). */
export function emailNote(text: string): string {
  return `<p style="margin:16px 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.muted}">${escapeHtml(text)}</p>`;
}

/** "Button not working?" fallback with the raw link (clients that block buttons, screen readers). */
export function emailLinkFallback(url: string): string {
  const href = escapeHtml(url);
  return `<p style="margin:12px 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${COLORS.muted}">If the button does not work, copy this link into your browser:<br><a href="${href}" target="_blank" rel="noopener" style="color:${COLORS.accentInk};word-break:break-all">${href}</a></p>`;
}

/** Quoted user text (e.g. a support message). Escaped, whitespace preserved. */
export function emailQuote(text: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px">
<tr><td style="padding:14px 16px;background:${COLORS.paper2};border:1px solid ${COLORS.line};border-radius:10px;font-family:${FONT};font-size:14px;line-height:22px;color:${COLORS.ink2};white-space:pre-wrap;word-break:break-word">${escapeHtml(text)}</td></tr></table>`;
}

/** Key/value rows (internal emails). */
function emailRows(rows: [string, string][]): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:22px">${rows
    .map(
      ([k, v]) =>
        `<tr><td valign="top" style="padding:2px 16px 2px 0;color:${COLORS.muted};white-space:nowrap">${escapeHtml(k)}</td><td style="padding:2px 0;color:${COLORS.ink};word-break:break-word">${escapeHtml(v)}</td></tr>`,
    )
    .join('')}</table>`;
}

/** Plain-text footer appended to every text alternative. */
export function textFooter(): string {
  return `\n\n--\n${BRAND.name} · ${BRAND.tagline}\nQuestions? ${BRAND.supportEmail}`;
}

/** Joins text paragraphs with blank lines and adds the footer. */
function textBody(...paragraphs: (string | null | undefined | false)[]): string {
  return paragraphs.filter(Boolean).join('\n\n') + textFooter();
}

/**
 * Small table-drawn brand mark (three finder squares + a dot), since SVG/images are unreliable in email clients.
 * Purely decorative → aria-hidden.
 */
function brandMark(): string {
  const sq = `width:7px;height:7px;border:2px solid ${COLORS.ink};font-size:0;line-height:0`;
  const dot = `width:5px;height:5px;background:${COLORS.accent};font-size:0;line-height:0`;
  return `<table role="presentation" aria-hidden="true" cellpadding="0" cellspacing="3" border="0"><tr><td style="${sq}">&nbsp;</td><td style="${sq}">&nbsp;</td></tr><tr><td style="${sq}">&nbsp;</td><td align="center" valign="middle"><div style="${dot}">&nbsp;</div></td></tr></table>`;
}

/** Hidden preview text shown by inbox lists; padded so the body text does not leak into the preview. */
function preheaderHtml(text: string): string {
  if (!text) return '';
  const filler = '&#8199;&#65279;&#847;'.repeat(60);
  return `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;color:${COLORS.paper}">${escapeHtml(text)}${filler}</div>`;
}

/**
 * Shared layout (inline styles only; email clients ignore <style>).
 * `bodyHtml` must be trusted markup (build it with the helpers above; escape every dynamic value).
 * `heading` renders a display-font title at the top of the card; `footerNote` explains why the email was sent.
 */
export function layout(opts: {
  title: string;
  bodyHtml: string;
  preheader?: string;
  heading?: string;
  footerNote?: string;
}): string {
  const heading = opts.heading
    ? `<h1 style="margin:0 0 16px;font-family:${DISPLAY};font-size:24px;line-height:30px;font-weight:700;color:${COLORS.ink}">${escapeHtml(opts.heading)}</h1>`
    : '';
  const footerNote = opts.footerNote
    ? `<p style="margin:0 0 8px;font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.muted}">${escapeHtml(opts.footerNote)}</p>`
    : '';
  const support = escapeHtml(BRAND.supportEmail);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(opts.title)}</title>
</head>
<body style="margin:0;padding:0;background:${COLORS.paper};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
${preheaderHtml(opts.preheader ?? '')}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.paper}" style="background:${COLORS.paper}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 4px 16px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle">${brandMark()}</td><td valign="middle" style="padding-left:8px;font-family:${DISPLAY};font-size:19px;font-weight:700;line-height:24px;color:${COLORS.ink}">${escapeHtml(BRAND.name)}</td></tr></table>
</td></tr>
<tr><td bgcolor="${COLORS.surface}" style="background:${COLORS.surface};border:1px solid ${COLORS.line};border-radius:16px;padding:32px 28px">
${heading}${opts.bodyHtml}
</td></tr>
<tr><td style="padding:20px 8px 0">
${footerNote}<p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${COLORS.muted}">${escapeHtml(BRAND.name)} · ${escapeHtml(BRAND.tagline)}<br>Questions? Write to <a href="mailto:${support}" style="color:${COLORS.muted};text-decoration:underline">${support}</a></p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function roleLabel(role: string): string {
  return (ROLE_LABELS as Record<string, string>)[role]?.toLowerCase() ?? role;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function shortRef(ticketId: string): string {
  return ticketId.slice(0, 8);
}

// ───────────────────────── auth & team (W-AUTH) ─────────────────────────

export function magicLinkEmail(p: { url: string }): EmailContent {
  const subject = `Your ${BRAND.name} sign-in link`;
  return {
    subject,
    html: layout({
      title: subject,
      heading: `Sign in to ${BRAND.name}`,
      preheader: 'Your sign-in link works once and expires in 15 minutes.',
      bodyHtml:
        emailParagraph(
          'Use the button below, then press “Sign in” on the page that opens. The link works once and expires in 15 minutes.',
        ) +
        emailButton(p.url, 'Sign in') +
        emailLinkFallback(p.url) +
        emailNote('Did not ask for this? You can ignore this email. Nobody can sign in without the link.'),
      footerNote: 'You received this email because someone asked to sign in with this address.',
    }),
    text: textBody(
      `Sign in to ${BRAND.name}`,
      `Open this link, then press "Sign in" on the page that opens. It works once and expires in 15 minutes:\n${p.url}`,
      'Did not ask for this? You can ignore this email. Nobody can sign in without the link.',
    ),
  };
}

/**
 * True for short text that reads as a plain name: letters (any script), digits, spaces and . , ' & ( ) - only; no
 * URL- or domain-like parts ("paypal-verify.example", "www", "http"), no e-mail addresses and no long digit runs
 * (phone numbers). Invite emails go from our domain to any address, so free text chosen by whoever sends the invite
 * is only echoed when it passes this check (same threat model as the public support form, emails/support.ts).
 */
export function isPlainDisplayText(value: string | null | undefined, max = 60): value is string {
  if (!value) return false;
  const v = value.trim();
  if (!v || v.length > max) return false;
  if (!/^[\p{L}\p{M}\p{N} .,'&()-]+$/u.test(v)) return false;
  if (/[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(v)) return false; // domain-like "a.b"
  if (/\d[\d\s().-]{4,}\d/.test(v) || /\d{5,}/.test(v)) return false; // phone numbers / long digit runs
  if (/\b(https?|www)\b/i.test(v)) return false;
  return true;
}

/** Note shared by the HTML and text versions of the invite. */
const INVITE_NOTE =
  'The invitation expires in 7 days. Sign in with this email address to accept it. Not expecting it? Ignore this ' +
  'email, but note: if you sign up with this address before it expires you are added to this workspace — you can ' +
  'leave it any time under Team.';

export function inviteEmail(p: {
  url: string;
  orgName: string;
  /** The inviter's verified account email (always shown). */
  inviterEmail: string;
  /** The inviter's display name (free text): shown next to the email only when it is a plain name. */
  inviterName?: string | null;
  role: string;
}): EmailContent {
  const inviter = isPlainDisplayText(p.inviterName) ? `${p.inviterName.trim()} (${p.inviterEmail})` : p.inviterEmail;
  // Workspace names are free text too: only echoed when they look like a plain name.
  const org = isPlainDisplayText(p.orgName) ? p.orgName.trim() : null;
  const orgLabel = org ?? 'a workspace';
  const subject = `${p.inviterEmail} invited you to ${orgLabel} on ${BRAND.name}`;
  const who = `${inviter} invited you`;
  const role = roleLabel(p.role);
  const roleInfo = (ROLE_DESCRIPTIONS as Record<string, string>)[p.role as Role] ?? '';
  const orgHtml = org ? `<strong style="color:${COLORS.ink}">${escapeHtml(org)}</strong>` : 'a workspace';
  return {
    subject,
    html: layout({
      title: subject,
      heading: org ? `Join ${org}` : `Join a workspace on ${BRAND.name}`,
      preheader: `${who} to join ${orgLabel} as ${role}.`,
      bodyHtml:
        emailParagraph(
          `${escapeHtml(who)} to join ${orgHtml} on ${escapeHtml(BRAND.name)} as ${escapeHtml(role)}.${roleInfo ? ` ${escapeHtml(roleInfo)}` : ''}`,
        ) +
        emailButton(p.url, 'Accept invitation') +
        emailLinkFallback(p.url) +
        emailNote(INVITE_NOTE),
      footerNote: 'You received this email because a workspace admin invited this address.',
    }),
    text: textBody(
      `${who} to join ${orgLabel} on ${BRAND.name} as ${role}.${roleInfo ? ` ${roleInfo}` : ''}`,
      `Accept the invitation:\n${p.url}`,
      INVITE_NOTE,
    ),
  };
}

export function welcomeEmail(p: { name: string | null; appUrl: string }): EmailContent {
  const subject = `Welcome to ${BRAND.name}`;
  const hi = p.name ? `Hi ${p.name},` : 'Hi,';
  const trial = `Your ${TRIAL_DAYS}-day trial has started. You get every ${planName(TRIAL_PLAN)} feature, and no card is needed.`;
  const steps = [
    'Create a QR code. Dynamic codes can change later without reprinting.',
    'Make it yours with colors, a logo and a frame.',
    'Download it and scan it with your phone to test.',
  ];
  const stepsHtml = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px">${steps
    .map(
      (s, i) =>
        `<tr><td valign="top" style="padding:4px 12px 4px 0;font-family:${MONO};font-size:13px;line-height:22px;color:${COLORS.accentInk}">${i + 1}.</td><td style="padding:4px 0;font-family:${FONT};font-size:15px;line-height:22px;color:${COLORS.body}">${escapeHtml(s)}</td></tr>`,
    )
    .join('')}</table>`;
  return {
    subject,
    html: layout({
      title: subject,
      heading: `Welcome to ${BRAND.name}`,
      preheader: `${TRIAL_DAYS} days of ${planName(TRIAL_PLAN)} features, no card needed.`,
      bodyHtml:
        emailParagraph(escapeHtml(hi)) +
        emailParagraph(escapeHtml(trial)) +
        emailParagraph('A good way to start:') +
        stepsHtml +
        emailButton(p.appUrl, 'Create a QR code'),
      footerNote: `You received this email because you created a ${BRAND.name} account.`,
    }),
    text: textBody(
      hi,
      trial,
      `A good way to start:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
      `Create your first QR code: ${p.appUrl}`,
    ),
  };
}

// ───────────────────────── trial (W-BILLING) ─────────────────────────
// When the trial (or a subscription) has ended, the cron sends emails/expiry.ts `planEndedEmail` instead of a
// separate "trial ended" email.

export function trialEndingEmail(p: { orgName: string; daysLeft: number; billingUrl: string }): EmailContent {
  const left = plural(p.daysLeft, 'day');
  const subject = `Your ${BRAND.name} trial ends in ${left}`;
  const after =
    'When it ends, your dynamic QR codes show an expired page and the dashboard is locked until you choose a plan. Static codes keep working either way.';
  const body = `The trial for ${p.orgName} ends in ${left}. Choose a plan to keep your QR codes working. ${after}`;
  return {
    subject,
    html: layout({
      title: subject,
      heading: `Your trial ends in ${left}`,
      preheader: 'Choose a plan to keep your QR codes working.',
      bodyHtml:
        emailParagraph(
          `The trial for <strong style="color:${COLORS.ink}">${escapeHtml(p.orgName)}</strong> ends in ${escapeHtml(left)}. Choose a plan to keep your QR codes working.`,
        ) +
        emailParagraph(escapeHtml(after)) +
        emailButton(p.billingUrl, 'Choose a plan') +
        emailNote(`Plans start at ${formatPrice(priceFor('starter', 'month'))} a month. You can cancel any time.`),
      footerNote: `You received this email because you own a ${BRAND.name} workspace.`,
    }),
    text: textBody(body, `Choose a plan: ${p.billingUrl}`),
  };
}

// ───────────────────────── support (W-OPS) ─────────────────────────

export function ticketReceivedEmail(p: {
  name: string;
  ticketId: string;
  topic: string;
  message: string;
}): EmailContent {
  const ref = shortRef(p.ticketId);
  const subject = `We received your message [#${ref}]`;
  return {
    subject,
    html: layout({
      title: subject,
      heading: 'We got your message',
      preheader: 'We usually reply within one business day.',
      bodyHtml:
        emailParagraph(`Hi ${escapeHtml(p.name)},`) +
        emailParagraph(
          `Thanks for contacting ${escapeHtml(BRAND.name)} support. We usually reply within one business day. Your reference is <span style="font-family:${MONO};color:${COLORS.ink}">#${escapeHtml(ref)}</span>.`,
        ) +
        emailParagraph('Here is what you sent us:') +
        emailQuote(p.message) +
        emailNote('Want to add something? Reply to this email.'),
      footerNote: 'You received this email because you contacted our support team.',
    }),
    text: textBody(
      `Hi ${p.name},`,
      `Thanks for contacting ${BRAND.name} support. We usually reply within one business day. Your reference is #${ref}.`,
      `Here is what you sent us:\n${p.message
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}`,
      'Want to add something? Reply to this email.',
    ),
  };
}

export function ticketToSupportEmail(p: {
  ticketId: string;
  name: string;
  email: string;
  topic: string;
  codeLink: string | null;
  message: string;
  priority: 'normal' | 'high';
  orgId: string | null;
  attachmentUrl: string | null;
}): EmailContent {
  const subject = `${p.priority === 'high' ? '[PRIORITY] ' : ''}[${p.topic}] ${p.name} · #${shortRef(p.ticketId)}`;
  const topicLabel = (TICKET_TOPIC_LABELS as Record<string, string>)[p.topic as TicketTopic] ?? p.topic;
  const rows: [string, string][] = [
    ['From', `${p.name} <${p.email}>`],
    ['Topic', topicLabel],
    ['Priority', p.priority],
    ['Ticket', p.ticketId],
    ['Workspace', p.orgId ?? '—'],
    ['Code', p.codeLink ?? '—'],
    ['Attachment', p.attachmentUrl ?? '—'],
  ];
  return {
    subject,
    html: layout({
      title: subject,
      heading: `New ticket: ${topicLabel}`,
      preheader: p.message.slice(0, 120),
      bodyHtml: emailRows(rows) + emailQuote(p.message),
      footerNote: 'Internal notification. Reply to answer the customer directly.',
    }),
    text: `${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${p.message}`,
  };
}

export function staffReplyEmail(p: { name: string; ticketId: string; message: string }): EmailContent {
  const ref = shortRef(p.ticketId);
  const subject = `Re: your ${BRAND.name} support request [#${ref}]`;
  return {
    subject,
    html: layout({
      title: subject,
      heading: 'A reply from our support team',
      preheader: p.message.slice(0, 120),
      bodyHtml:
        emailParagraph(`Hi ${escapeHtml(p.name)},`) +
        `<div style="margin:0 0 14px;font-family:${FONT};font-size:15px;line-height:24px;color:${COLORS.body};white-space:pre-wrap;word-break:break-word">${escapeHtml(p.message)}</div>` +
        emailNote(`Reply to this email to continue the conversation. Reference #${ref}.`),
      footerNote: 'You received this email because you contacted our support team.',
    }),
    text: textBody(
      `Hi ${p.name},`,
      p.message,
      `Reply to this email to continue the conversation. Reference #${ref}.`,
    ),
  };
}
