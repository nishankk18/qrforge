/**
 * Transactional email via the Resend HTTP API (no SDK). SPEC §9.
 *
 * Contract (shared with W-BILLING trial emails and W-OPS support emails):
 *   const r = await sendEmail(env, { to, subject, html, text, replyTo? });
 *   if (!r.ok) …            // sendEmail NEVER throws — failures are logged and reported in the result
 *
 * For mails the user is actively waiting for (magic links, invites) use `sendEmailOrThrow`, which turns a
 * delivery failure into a generic 500 `internal` error (the Resend error details stay in the logs).
 *
 * Without RESEND_API_KEY the message is pushed to `devOutbox` (tests read it) and logged to the console.
 * The full body (which may contain sign-in links) is only logged when ENVIRONMENT=development.
 *
 * Daily budget: every message first takes its recipients from one D1 counter per UTC day (lib/daily.ts). The cap is
 * EMAIL_DAILY_LIMIT (default 90, under Resend's free 100/day); lower priorities stop earlier so a flood of cheap mail
 * (support form, invites from throw-away trials) can never use up the sign-in links:
 *   'auth'     magic links                                              → up to 100 % of the cap
 *   'standard' invites, staff replies                                   → up to  80 %
 *   'low'      welcome, auto-replies, support notifications, reminders → up to  55 %
 * Over budget → { ok: false, error: 'budget' } (logged as an alert); sendEmailOrThrow → 503. Not applied in local development
 * without RESEND_API_KEY (mail is only logged there).
 */
import type { Env } from '../env';
import { takeDaily } from './daily';
import { HttpError } from './http';

export const RESEND_ENDPOINT = 'https://api.resend.com/emails';

/** Per-attempt timeout for the Resend call. */
const SEND_TIMEOUT_MS = 8_000;
/** One retry for transient failures (network, 429, 5xx). */
const MAX_ATTEMPTS = 2;
const RETRY_DELAY_MS = 300;

/** Default EMAIL_DAILY_LIMIT: below Resend's free 100 emails/day. */
export const DEFAULT_EMAIL_DAILY_LIMIT = 90;
/** rate_daily key of the global counter. */
export const EMAIL_BUDGET_KEY = 'email:total';

export type EmailPriority = 'auth' | 'standard' | 'low';

/** Share of the daily cap each priority may use (the counter is shared). */
export const EMAIL_PRIORITY_SHARE: Record<EmailPriority, number> = { auth: 1, standard: 0.8, low: 0.55 };

export function emailDailyLimit(env: Pick<Env, 'EMAIL_DAILY_LIMIT'>): number {
  const n = Number(env.EMAIL_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_EMAIL_DAILY_LIMIT;
}

/**
 * Takes `count` emails from today's budget for `priority`. True = go ahead. Fails OPEN when the counter itself
 * cannot be read (D1 outage): a broken counter must not stop sign-in links.
 */
export async function reserveEmailBudget(
  env: Pick<Env, 'DB' | 'EMAIL_DAILY_LIMIT'>,
  priority: EmailPriority,
  count: number,
): Promise<boolean> {
  const limit = Math.floor(emailDailyLimit(env) * EMAIL_PRIORITY_SHARE[priority]);
  try {
    return await takeDaily(env.DB, EMAIL_BUDGET_KEY, limit, count);
  } catch (err) {
    console.error('[email] budget counter unavailable; sending anyway', err instanceof Error ? err.message : err);
    return true;
  }
}

export interface EmailMessage {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  /** Resend tags (e.g. `[{ name: 'category', value: 'magic_link' }]`); names/values: [A-Za-z0-9_-] only. */
  tags?: { name: string; value: string }[];
  /** Resend `Idempotency-Key` header: identical keys within 24 h are sent once (safe retries). */
  idempotencyKey?: string;
  /** Daily-budget class (default 'standard'), see the module comment. */
  priority?: EmailPriority;
}

export interface SendEmailResult {
  ok: boolean;
  id?: string;
  /** true when logged instead of sent (no RESEND_API_KEY). */
  logged?: boolean;
  /** Short machine-readable reason, e.g. `resend_422`, `network`, `invalid_recipient`. */
  error?: string;
}

/** Messages "sent" without an API key (dev & tests). Bounded; tests clear it with `devOutbox.length = 0`. */
export const devOutbox: EmailMessage[] = [];
const DEV_OUTBOX_MAX = 200;

/** Deliberately simple sanity check (the API schemas already validate addresses properly). */
const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/;

function recipients(to: string | string[]): string[] {
  return (Array.isArray(to) ? to : [to]).map((t) => t.trim()).filter(Boolean);
}

/** Subjects are single-line; strip control characters (defence in depth — the JSON API is not header-based). */
function cleanSubject(subject: string): string {
  // eslint-disable-next-line no-control-regex
  return subject.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200);
}

/** Tag names/values allowed by Resend. */
function cleanTags(tags: EmailMessage['tags']): { name: string; value: string }[] | undefined {
  const out = (tags ?? [])
    .map((t) => ({
      name: t.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256),
      value: t.value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256),
    }))
    .filter((t) => t.name && t.value);
  return out.length ? out : undefined;
}

function redact(address: string): string {
  const [local, domain] = address.split('@');
  if (!domain) return '***';
  return `${local.slice(0, 2)}***@${domain}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Sends one email. Never throws: every failure (missing recipient, network, Resend 4xx/5xx) is logged with
 * `console.error` and returned as `{ ok: false, error }`. Transient failures are retried once.
 */
export async function sendEmail(env: Env, msg: EmailMessage): Promise<SendEmailResult> {
  const to = recipients(msg.to);
  if (to.length === 0 || to.some((t) => !EMAIL_RE.test(t))) {
    console.error('[email] refusing to send: invalid recipient', to.map(redact).join(','));
    return { ok: false, error: 'invalid_recipient' };
  }
  const subject = cleanSubject(msg.subject);

  const priority = msg.priority ?? 'standard';
  // Local development without a Resend key only logs mail: no budget (it would just get in the way of testing).
  const budgeted = !!env.RESEND_API_KEY || env.ENVIRONMENT !== 'development';
  if (budgeted && !(await reserveEmailBudget(env, priority, to.length))) {
    console.error(
      `[email] ALERT daily email budget reached for '${priority}' mail (EMAIL_DAILY_LIMIT=${emailDailyLimit(env)}); not sent: subject="${subject}"`,
    );
    return { ok: false, error: 'budget' };
  }

  if (!env.RESEND_API_KEY) {
    devOutbox.push({ ...msg, to: to.length === 1 ? to[0] : to, subject });
    if (devOutbox.length > DEV_OUTBOX_MAX) devOutbox.splice(0, devOutbox.length - DEV_OUTBOX_MAX);
    if (env.ENVIRONMENT === 'development') {
      console.log(`[email:dev] to=${to.join(',')} subject="${subject}"\n${msg.text}`);
    } else {
      console.warn(`[email] RESEND_API_KEY is not set; not sent: to=${to.map(redact).join(',')} subject="${subject}"`);
    }
    return { ok: true, logged: true };
  }

  const payload = {
    from: env.EMAIL_FROM,
    to,
    subject,
    html: msg.html,
    text: msg.text,
    reply_to: msg.replyTo ?? env.SUPPORT_EMAIL,
    tags: cleanTags(msg.tags),
  };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.RESEND_API_KEY}`,
    'Content-Type': 'application/json',
  };
  if (msg.idempotencyKey) headers['Idempotency-Key'] = msg.idempotencyKey.slice(0, 256);

  let lastError = 'unknown';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { id?: string };
        return { ok: true, id: data.id };
      }
      const detail = (await res.text().catch(() => '')).slice(0, 500);
      lastError = `resend_${res.status}`;
      console.error(
        `[email] Resend error ${res.status} (attempt ${attempt}) to=${to.map(redact).join(',')} subject="${subject}"`,
        detail,
      );
      // 4xx (except 429) are permanent: bad sender domain, invalid key, validation error.
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) {
      lastError = 'network';
      console.error(`[email] Resend request failed (attempt ${attempt})`, err instanceof Error ? err.message : err);
    }
    if (attempt < MAX_ATTEMPTS) await sleep(RETRY_DELAY_MS);
  }
  return { ok: false, error: lastError };
}

/**
 * For emails the user is waiting on (magic link, invite): a delivery failure becomes a generic 500 so the UI can
 * say "try again". Details are already logged by sendEmail; nothing provider-specific leaks to the client.
 */
export async function sendEmailOrThrow(
  env: Env,
  msg: EmailMessage,
  userMessage = 'We could not send the email right now. Please try again in a minute.',
): Promise<SendEmailResult> {
  const result = await sendEmail(env, msg);
  if (result.error === 'budget') {
    throw new HttpError('internal', 'We are sending too many emails right now. Please try again later.', {
      status: 503,
    });
  }
  if (!result.ok) throw new HttpError('internal', userMessage);
  return result;
}
