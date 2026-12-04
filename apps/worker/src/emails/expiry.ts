/**
 * Plan-expiry emails (sent by the daily cron to the owners and admins of a workspace whose plan has ended, see
 * lib/expiry.ts): "plan ended" when it expires, then "your data will be deleted in 30 days" and "in 7 days".
 * The wording works for a trial that ran out and for a subscription that ended. Shared layout and voice as
 * emails/index.ts: plain, short sentences, every dynamic value escaped, a plain-text alternative.
 *
 * Dates (review of 2026-09-28): every date is a UTC calendar day, written "<Month D, YYYY> (UTC)". The deletion date
 * is the LAST day the data is kept ("Your data is kept until the end of <date> (UTC)"); the wipe only runs once that
 * whole UTC day is over. "Ended on <date>" is only said when that date is the real end of the plan (not an estimate).
 * Links open the workspace the email is about (`?org=<orgId>`).
 */
import { BRAND, COLORS, escapeHtml, formatUtcDate } from '@qrforge/shared';
import {
  emailButton,
  emailNote,
  emailParagraph,
  isPlainDisplayText,
  layout,
  textFooter,
  type EmailContent,
} from './index';

/** `October 3, 2027`: the UTC calendar date (the cron works in UTC days). Emails add " (UTC)" after it. */
export function formatEmailDate(ts: number): string {
  return formatUtcDate(ts, 'en-US', { month: 'long' });
}

/**
 * Workspace names are free text chosen by whoever created the workspace (admins may have been invited by a stranger),
 * so they are only echoed when they read as a plain name (same rule as invites).
 */
function workspaceLabel(orgName: string): { text: string; html: string } {
  if (!isPlainDisplayText(orgName)) return { text: 'your workspace', html: 'your workspace' };
  const name = orgName.trim();
  return { text: name, html: `<strong style="color:${COLORS.ink}">${escapeHtml(name)}</strong>` };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function textBody(...paragraphs: string[]): string {
  return paragraphs.join('\n\n') + textFooter();
}

/** "Your data is kept until the end of October 3, 2027 (UTC). Renew before then to keep everything." */
export function keptUntilSentence(keptUntil: number): string {
  return `Your data is kept until the end of ${formatEmailDate(keptUntil)} (UTC). Renew before then to keep everything.`;
}

const STATIC_NOTE =
  'Static codes, like WiFi codes, keep working either way: their content is stored in the printed pattern itself, so nobody can switch them off.';
const FOOTER_NOTE = `You received this email because you own or manage a ${BRAND.name} workspace.`;
const DELETION =
  "After that we permanently delete the workspace and all its data: QR codes, landing pages, uploaded files, scan history and feedback. Its short links can't be restored. Members who are in no other workspace lose their accounts too.";

/**
 * What GET /api/me/export gives, and to whom (TRUTH-03): owners and admins get the workspace's codes, folders,
 * templates, domains, feedback responses and daily scan totals as JSON; no uploaded files.
 */
function exportParagraph(privacyUrl: string): { text: string; html: string } {
  const before = 'Want a copy? Owners and admins can download one under ';
  const link = 'Settings → Privacy & data';
  const after =
    ": a JSON file with this workspace's codes, folders, templates, domains, feedback responses and daily scan totals. Uploaded files aren't included (each code lists the files it uses); renew to get them back.";
  return {
    text: `${before}${link}${after} ${privacyUrl}`,
    html: emailParagraph(
      `${escapeHtml(before)}<a href="${escapeHtml(privacyUrl)}" target="_blank" rel="noopener" style="color:${COLORS.accentInk}">${escapeHtml(link)}</a>${escapeHtml(after)}`,
    ),
  };
}

export interface PlanEndedEmailInput {
  orgName: string;
  /** Last UTC day the data is kept (00:00 UTC ms, PlanInfo.dataKeptUntil). */
  keptUntil: number;
  /** APP_URL/app/billing?org=<orgId> */
  billingUrl: string;
  /** APP_URL/app/settings?tab=privacy&org=<orgId> (download a copy) */
  privacyUrl: string;
}

/** Stage 1, sent once when a workspace's plan has ended (trial over without paying, or the subscription ended). */
export function planEndedEmail(p: PlanEndedEmailInput): EmailContent {
  const ws = workspaceLabel(p.orgName);
  const subject = `Your ${BRAND.name} plan has ended`;
  const lead = `The plan for ${ws.text} has ended, so its QR codes now show an expired page and the dashboard is locked.`;
  const renew =
    'Renew your plan to switch everything back on right away. Your codes keep their short links, so there is nothing to reprint.';
  const kept = keptUntilSentence(p.keptUntil);
  const copy = exportParagraph(p.privacyUrl);
  return {
    subject,
    html: layout({
      title: subject,
      heading: 'Your plan has ended',
      preheader: 'Your QR codes now show an expired page. Renew to switch them back on.',
      bodyHtml:
        emailParagraph(
          `The plan for ${ws.html} has ended, so its QR codes now show an expired page and the dashboard is locked.`,
        ) +
        emailParagraph(escapeHtml(renew)) +
        emailButton(p.billingUrl, 'Renew plan') +
        emailParagraph(`<strong style="color:${COLORS.ink}">${escapeHtml(kept)}</strong>`) +
        emailParagraph(escapeHtml(DELETION)) +
        copy.html +
        emailNote(STATIC_NOTE),
      footerNote: FOOTER_NOTE,
    }),
    text: textBody(lead, renew, `Renew your plan: ${p.billingUrl}`, kept, DELETION, copy.text, STATIC_NOTE),
  };
}

export interface DataDeletionWarningEmailInput {
  orgName: string;
  /** When the plan ended (ms) — only when that is the real end (PlanInfo.expiredAtExact); null = don't state a date. */
  endedAt: number | null;
  /** Last UTC day the data is kept (00:00 UTC ms, PlanInfo.dataKeptUntil). */
  keptUntil: number;
  /** Whole UTC days from today to the last day kept (30 or 7 on schedule; at least 7 for the final warning). */
  daysLeft: number;
  /** APP_URL/app/billing?org=<orgId> */
  billingUrl: string;
  /** APP_URL/app/settings?tab=privacy&org=<orgId> (Privacy & data: download a copy) */
  privacyUrl: string;
}

/** Stages 2 and 3: the workspace's data will be deleted in 30 days / in 7 days. */
export function dataDeletionWarningEmail(p: DataDeletionWarningEmailInput): EmailContent {
  const ws = workspaceLabel(p.orgName);
  const days = plural(Math.max(1, p.daysLeft), 'day');
  const ended = p.endedAt !== null ? formatEmailDate(p.endedAt) : null;
  const subject = `Your ${BRAND.name} workspace will be deleted in ${days}`;
  const kept = keptUntilSentence(p.keptUntil);
  const endedText = ended
    ? `The plan for ${ws.text} ended on ${ended} (UTC).`
    : `The plan for ${ws.text} has ended.`;
  const endedHtml = ended
    ? `The plan for ${ws.html} ended on ${escapeHtml(ended)} (UTC).`
    : `The plan for ${ws.html} has ended.`;
  const back = 'Your codes start working again right away, with the same short links.';
  const copy = exportParagraph(p.privacyUrl);
  return {
    subject,
    html: layout({
      title: subject,
      heading: `Your data will be deleted in ${days}`,
      preheader: kept,
      bodyHtml:
        emailParagraph(`${endedHtml} <strong style="color:${COLORS.ink}">${escapeHtml(kept)}</strong>`) +
        emailParagraph(escapeHtml(back)) +
        emailButton(p.billingUrl, 'Renew plan') +
        emailParagraph(escapeHtml(DELETION)) +
        copy.html +
        emailNote(STATIC_NOTE),
      footerNote: FOOTER_NOTE,
    }),
    text: textBody(
      `${endedText} ${kept}`,
      back,
      `Renew your plan: ${p.billingUrl}`,
      DELETION,
      copy.text,
      STATIC_NOTE,
    ),
  };
}
