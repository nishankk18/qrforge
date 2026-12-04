/**
 * Support tickets & help-article votes (owner: W-OPS) — mounted at `/api/support`.
 * Contract: packages/shared/src/api/support.ts.
 *
 *   POST /tickets   public (optional session)  JSON CreateTicketInput, or multipart with the same fields + optional
 *                   `attachment` (PNG/JPEG/WebP ≤ 5 MB) → 201 CreateTicketResponse
 *   GET  /tickets   logged in → ListResponse<TicketSummary> (tickets by the user's id or email)
 *   GET  /tickets/:id              logged in, own ticket (user id or email) → TicketDetail with the thread
 *   GET  /tickets/:id/attachment   logged in, own ticket → the screenshot
 *   POST /tickets/:id/messages     {body} → TicketDetail; the customer's reply reopens the ticket and emails support
 *   POST /votes     public ArticleVoteInput → OkResponse
 *
 * Tickets: rate-limited per client (RL_PUBLIC, IPv6 keyed on its /64) and per client per day (TICKETS_PER_IP_PER_DAY);
 * anonymous senders must pass Turnstile when TURNSTILE_SECRET_KEY is set; screenshots share a global daily byte budget
 * (TICKET_ATTACHMENT_BYTES_PER_DAY) and are deleted by the cron after 180 days. A filled honeypot field `website` gets
 * a fake success and nothing is stored; priority is `high` when the sender's workspace has prioritySupport, and abuse
 * reports that point at one of our codes are flagged `high` too so staff review them first. Emails go to
 * SUPPORT_EMAIL (reply-to = customer) plus an auto-reply to the customer (never echoing the submitted text; at most
 * MAX_AUTO_REPLIES_PER_HOUR per address), sent after the response (ctx.waitUntil), all as low-priority mail in the
 * daily email budget.
 *
 * Identity: for a signed-in sender the ticket's email is ALWAYS the account's verified email (the form field is
 * ignored), and customers see tickets linked to their user id, plus anonymous tickets (no user id) sent from their
 * email address — never another account's ticket that merely typed their address.
 */
import { trimTrailingSlashes } from '@qrforge/shared';
import {
  ArticleVoteInputSchema,
  CreateTicketInputSchema,
  CustomerTicketMessageInputSchema,
  ListTicketsQuerySchema,
  TICKET_ATTACHMENT_FIELD,
  pageToLimitOffset,
  type CreateTicketResponse,
  type ListTicketsResponse,
  type OkResponse,
  type TicketDetail,
  type TicketPriority,
} from '@qrforge/shared/api';
import { Hono, type Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { ticketToSupportEmail } from '../emails';
import { ticketAutoReplyEmail, ticketCustomerReplyEmail } from '../emails/support';
import { getAuth, loadPlanInfo, optionalAuth, requireAuth, resolveOrgForUser } from '../lib/context';
import {
  all,
  batch,
  count,
  first,
  run,
  stmt,
  toTicketSummary,
  type TicketMessageRow,
  type TicketRow,
  type UserRow,
} from '../lib/db';
import { sendEmail } from '../lib/email';
import { HttpError, badRequest, notFound, parseOrThrow, readJson, readQuery } from '../lib/http';
import { newId } from '../lib/ids';
import { enforceDailyIpCap, takeDaily } from '../lib/daily';
import { clientIp, enforceRateLimit, ipKey } from '../lib/ratelimit';
import { assertTurnstile } from '../lib/turnstile';
import { HOUR } from '../lib/time';
import { defaultShortHost } from '../scan/cache';

export const supportRoutes = new Hono<AppEnv>();

// ───────────────────────── attachments ─────────────────────────

export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Auto-replies per email address per hour (further tickets are still stored and sent to support). */
export const MAX_AUTO_REPLIES_PER_HOUR = 3;
/** Tickets one client (IP, IPv6 /64) may send per UTC day. */
export const TICKETS_PER_IP_PER_DAY = 10;
/** Screenshot bytes accepted per UTC day across all tickets (R2 free tier: 10 GB; screenshots live 180 days). */
export const TICKET_ATTACHMENT_BYTES_PER_DAY = 50 * 1024 * 1024;
/** Whole multipart body: the attachment plus generous room for the text fields. */
const MAX_TICKET_BODY_BYTES = MAX_ATTACHMENT_BYTES + 64 * 1024;

export interface ImageKind {
  ext: 'png' | 'jpg' | 'webp';
  contentType: 'image/png' | 'image/jpeg' | 'image/webp';
}

/** Detects PNG / JPEG / WebP from the file's magic bytes (the client's Content-Type is never trusted). */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) {
    return { ext: 'png', contentType: 'image/png' };
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

/** Content type for a stored attachment key (keys are written by this module only). */
export function attachmentContentType(key: string): string {
  if (key.endsWith('.png')) return 'image/png';
  if (key.endsWith('.webp')) return 'image/webp';
  if (key.endsWith('.jpg')) return 'image/jpeg';
  return 'application/octet-stream';
}

/** Admin-only URL that streams a ticket attachment (see routes/admin.ts). */
export function ticketAttachmentUrl(env: Pick<Env, 'API_URL'>, ticketId: string): string {
  return `${trimTrailingSlashes(env.API_URL)}/api/admin/tickets/${encodeURIComponent(ticketId)}/attachment`;
}

// ───────────────────────── helpers ─────────────────────────

/** Runs `task` after the response (ctx.waitUntil); errors are logged, never surfaced to the caller. */
export function defer(c: Context<AppEnv>, task: Promise<unknown>): void {
  const safe = task.catch((err) => console.error('deferred task failed', err));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // no execution context (unit tests calling app.request): the promise still runs to completion
  }
}

const TEXT_FIELDS = ['name', 'email', 'topic', 'codeLink', 'message', 'website', 'turnstileToken'] as const;

interface RawTicket {
  fields: Partial<Record<(typeof TEXT_FIELDS)[number], unknown>>;
  file: File | null;
}

/** Reads a JSON or multipart ticket body. Empty optional strings become undefined. */
async function readTicketBody(c: Context<AppEnv>): Promise<RawTicket> {
  const type = (c.req.header('Content-Type') ?? '').toLowerCase();
  const length = Number(c.req.header('Content-Length') ?? 0);
  if (length > MAX_TICKET_BODY_BYTES) {
    throw new HttpError('payload_too_large', 'The screenshot must be 5 MB or smaller.');
  }

  const fields: RawTicket['fields'] = {};
  let file: File | null = null;
  if (type.startsWith('multipart/form-data')) {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw badRequest('The form could not be read. Please try again.');
    }
    for (const key of TEXT_FIELDS) {
      const v = form.get(key);
      if (typeof v === 'string') fields[key] = v;
    }
    // The Turnstile widget's own hidden field.
    const widget = form.get('cf-turnstile-response');
    if (fields.turnstileToken === undefined && typeof widget === 'string') fields.turnstileToken = widget;
    const f = form.get(TICKET_ATTACHMENT_FIELD);
    // Browsers send an empty, nameless file when nothing was chosen.
    if (f && typeof f !== 'string' && f.size > 0) file = f;
  } else {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new HttpError('validation', 'Request body must be valid JSON.');
    }
    if (!body || typeof body !== 'object') throw badRequest('Request body must be a JSON object.');
    for (const key of TEXT_FIELDS) fields[key] = (body as Record<string, unknown>)[key];
  }
  for (const key of ['codeLink', 'website'] as const) {
    if (typeof fields[key] === 'string' && !(fields[key] as string).trim()) fields[key] = undefined;
  }
  return { fields, file };
}

/**
 * Finds the code a pasted short link points at (only for links on our short host or a connected custom domain,
 * so a random URL with a similar path never matches). Used to flag abuse reports.
 */
export async function findCodeByLink(
  env: Env,
  link: string | null | undefined,
): Promise<{ id: string; org_id: string; name: string; status: string; slug: string } | null> {
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);
  } catch {
    return null;
  }
  const host = url.host.toLowerCase();
  const slug = decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug)) return null;
  let onOurHost = host === defaultShortHost(env);
  if (!onOurHost) {
    onOurHost = !!(await first<{ id: string }>(
      env.DB,
      'SELECT id FROM domains WHERE hostname = ?',
      url.hostname,
    ));
  }
  if (!onOurHost) return null;
  return first(env.DB, 'SELECT id, org_id, name, status, slug FROM qr_codes WHERE slug = ?', slug);
}

// ───────────────────────── POST /tickets ─────────────────────────

supportRoutes.post('/tickets', optionalAuth, async (c) => {
  await enforceRateLimit(c, 'public', `ticket:${ipKey(clientIp(c))}`);
  const { fields, file } = await readTicketBody(c);

  // Honeypot: real people never see the `website` field. Pretend it worked so bots learn nothing.
  if (typeof fields.website === 'string' && fields.website.length > 0) {
    return c.json({ id: newId() } satisfies CreateTicketResponse, 201);
  }
  const parsed = parseOrThrow(CreateTicketInputSchema, { ...fields, website: undefined });
  const user = c.get('user') ?? null;
  // Anonymous tickets send email to an address nobody verified: bot check (when configured).
  if (!user) await assertTurnstile(c.env, parsed.turnstileToken, clientIp(c));
  await enforceDailyIpCap(
    c,
    'ticket',
    TICKETS_PER_IP_PER_DAY,
    'You have sent the maximum number of messages for today. Please try again tomorrow.',
  );
  // Signed in: the ticket belongs to the account's verified email, whatever the form said (otherwise staff would
  // answer "victim@corp.com" and the reply would also show up in the sender's own Support page).
  const input = user ? { ...parsed, email: user.email.toLowerCase() } : parsed;

  let attachment: { bytes: Uint8Array; kind: ImageKind } | null = null;
  if (file) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new HttpError('payload_too_large', 'The screenshot must be 5 MB or smaller.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) throw new HttpError('unsupported_media_type', 'Attach a PNG, JPEG or WebP image.');
    // Stored screenshots cost R2 storage: a global daily byte budget stops a flood from filling the bucket.
    if (!(await takeDaily(c.env.DB, 'ticket:attachment-bytes', TICKET_ATTACHMENT_BYTES_PER_DAY, bytes.byteLength))) {
      throw new HttpError(
        'rate_limited',
        'We cannot accept more screenshots today. Send your message without the screenshot, or try again tomorrow.',
      );
    }
    attachment = { bytes, kind };
  }

  // Logged-in sender: link the ticket to the user and their active workspace (membership-checked).
  let orgId: string | null = null;
  let priority: TicketPriority = 'normal';
  if (user) {
    const requested = c.req.header('X-Org-Id')?.trim() || null;
    const resolved =
      (await resolveOrgForUser(c.env.DB, user.id, requested)) ??
      (requested ? await resolveOrgForUser(c.env.DB, user.id, null) : null);
    if (resolved) {
      orgId = resolved.org.id;
      const plan = await loadPlanInfo(c.env.DB, resolved.org);
      if (plan.features.prioritySupport) priority = 'high';
    }
  }

  // Abuse reports naming one of our codes jump the queue for staff review.
  const reportedCode = input.topic === 'abuse' ? await findCodeByLink(c.env, input.codeLink) : null;
  if (input.topic === 'abuse' && input.codeLink) priority = 'high';

  const id = newId();
  const ts = Date.now();
  // Auto-replies go to an address nobody verified: cap them so the form can't be used to mail-bomb someone.
  const recentFromAddress = await count(
    c.env.DB,
    'SELECT COUNT(*) AS n FROM tickets WHERE email = ? AND created_at > ?',
    input.email,
    ts - HOUR,
  );
  const sendAutoReply = recentFromAddress < MAX_AUTO_REPLIES_PER_HOUR;
  let attachmentKey: string | null = null;
  if (attachment) {
    attachmentKey = `t/${id}/${newId()}.${attachment.kind.ext}`;
    await c.env.FILES.put(attachmentKey, attachment.bytes, {
      httpMetadata: { contentType: attachment.kind.contentType },
      customMetadata: { ticketId: id },
    });
  }

  try {
    await batch(c.env.DB, [
      stmt(
        c.env.DB,
        `INSERT INTO tickets (id, org_id, user_id, name, email, topic, code_link, message, status, priority,
                              attachment_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        id,
        orgId,
        user?.id ?? null,
        input.name,
        input.email,
        input.topic,
        input.codeLink ?? null,
        input.message,
        priority,
        attachmentKey,
        ts,
        ts,
      ),
      stmt(
        c.env.DB,
        `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES (?, ?, 'customer', ?, ?)`,
        newId(),
        id,
        input.message,
        ts,
      ),
    ]);
  } catch (err) {
    if (attachmentKey) await c.env.FILES.delete(attachmentKey).catch(() => undefined);
    throw err;
  }

  const codeLine = input.codeLink
    ? reportedCode
      ? `${input.codeLink} (code "${reportedCode.name}", id ${reportedCode.id}, org ${reportedCode.org_id}, ${reportedCode.status})`
      : input.codeLink
    : null;
  const toSupport = ticketToSupportEmail({
    ticketId: id,
    name: input.name,
    email: input.email,
    topic: input.topic,
    codeLink: codeLine,
    message: input.message,
    priority,
    orgId,
    attachmentUrl: attachmentKey ? ticketAttachmentUrl(c.env, id) : null,
  });
  const emails = [
    sendEmail(c.env, { to: c.env.SUPPORT_EMAIL, replyTo: input.email, ...toSupport, priority: 'low' }),
  ];
  if (sendAutoReply) {
    const autoReply = ticketAutoReplyEmail({ name: input.name, ticketId: id, topic: input.topic });
    emails.push(sendEmail(c.env, { to: input.email, ...autoReply, priority: 'low' }));
  }
  defer(c, Promise.all(emails));

  return c.json({ id } satisfies CreateTicketResponse, 201);
});

// ───────────────────────── GET /tickets ─────────────────────────

supportRoutes.get('/tickets', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const q = readQuery(c, ListTicketsQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  // Own tickets: linked to this account, or sent anonymously from its (verified) email address. Emails are stored
  // lower-case, so plain comparisons use idx_tickets_user / idx_tickets_email.
  const where = 'WHERE user_id = ?1 OR (user_id IS NULL AND email = ?2)';
  const email = user.email.toLowerCase();
  const [rows, total] = await Promise.all([
    all<TicketRow>(
      c.env.DB,
      `SELECT * FROM tickets ${where} ORDER BY updated_at DESC, id ASC LIMIT ?3 OFFSET ?4`,
      user.id,
      email,
      limit,
      offset,
    ),
    count(c.env.DB, `SELECT COUNT(*) AS n FROM tickets ${where}`, user.id, email),
  ]);
  return c.json({ items: rows.map(toTicketSummary), total } satisfies ListTicketsResponse);
});

// ───────────────────────── one ticket (customer thread) ─────────────────────────

/** A ticket of the signed-in user (same rule as the list: their user id, or anonymous from their email) or 404. */
async function loadOwnTicket(env: Env, user: UserRow, id: string | undefined): Promise<TicketRow> {
  if (!id || id.length > 64) throw notFound('This message does not exist.');
  const row = await first<TicketRow>(
    env.DB,
    'SELECT * FROM tickets WHERE id = ?1 AND (user_id = ?2 OR (user_id IS NULL AND email = ?3))',
    id,
    user.id,
    user.email.toLowerCase(),
  );
  if (!row) throw notFound('This message does not exist.');
  return row;
}

/** URL of the customer's own screenshot (the staff URL lives under /api/admin). */
export function customerAttachmentUrl(env: Pick<Env, 'API_URL'>, ticketId: string): string {
  return `${trimTrailingSlashes(env.API_URL)}/api/support/tickets/${encodeURIComponent(ticketId)}/attachment`;
}

/** Customer-facing ticket detail with the whole thread. */
async function customerTicketDetail(env: Env, row: TicketRow): Promise<TicketDetail> {
  const messages = await all<TicketMessageRow>(
    env.DB,
    'SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC, rowid ASC',
    row.id,
  );
  return {
    ...toTicketSummary(row),
    name: row.name,
    email: row.email,
    codeLink: row.code_link,
    message: row.message,
    attachmentUrl: row.attachment_key ? customerAttachmentUrl(env, row.id) : null,
    messages: messages.map((m) => ({ id: m.id, author: m.author, body: m.body, createdAt: m.created_at })),
  };
}

supportRoutes.get('/tickets/:id', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const row = await loadOwnTicket(c.env, user, c.req.param('id'));
  return c.json(await customerTicketDetail(c.env, row));
});

supportRoutes.get('/tickets/:id/attachment', requireAuth, async (c) => {
  const { user } = getAuth(c);
  const row = await loadOwnTicket(c.env, user, c.req.param('id'));
  if (!row.attachment_key) throw notFound('No attachment.');
  const obj = await c.env.FILES.get(row.attachment_key);
  if (!obj) throw notFound('No attachment.');
  const ext = row.attachment_key.split('.').pop() ?? 'bin';
  return new Response(obj.body, {
    headers: {
      'Content-Type': attachmentContentType(row.attachment_key),
      'Content-Length': String(obj.size),
      'Content-Disposition': `inline; filename="ticket-${row.id.slice(0, 8)}.${ext}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-site',
    },
  });
});

/** The customer answers in the thread: stored, ticket (re)opened, support notified by email (after the response). */
supportRoutes.post('/tickets/:id/messages', requireAuth, async (c) => {
  const { user } = getAuth(c);
  await enforceRateLimit(c, 'public', `ticket-reply:${user.id}`);
  const { body } = await readJson(c, CustomerTicketMessageInputSchema);
  const ticket = await loadOwnTicket(c.env, user, c.req.param('id'));
  const ts = Date.now();
  await batch(c.env.DB, [
    stmt(
      c.env.DB,
      `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES (?, ?, 'customer', ?, ?)`,
      newId(),
      ticket.id,
      body,
      ts,
    ),
    stmt(c.env.DB, `UPDATE tickets SET status = 'open', updated_at = ? WHERE id = ?`, ts, ticket.id),
  ]);
  const mail = ticketCustomerReplyEmail({
    ticketId: ticket.id,
    name: ticket.name,
    email: ticket.email,
    topic: ticket.topic,
    priority: ticket.priority,
    message: body,
    reopened: ticket.status !== 'open',
  });
  defer(c, sendEmail(c.env, { to: c.env.SUPPORT_EMAIL, replyTo: ticket.email, ...mail, priority: 'low' }));
  const updated = (await first<TicketRow>(c.env.DB, 'SELECT * FROM tickets WHERE id = ?', ticket.id)) ?? ticket;
  return c.json(await customerTicketDetail(c.env, updated));
});

// ───────────────────────── POST /votes ─────────────────────────

supportRoutes.post('/votes', async (c) => {
  await enforceRateLimit(c, 'public', `vote:${ipKey(clientIp(c))}`);
  const input = await readJson(c, ArticleVoteInputSchema);
  // One counter row per article: a vote is a single row write (no AUTOINCREMENT, no extra index).
  await run(
    c.env.DB,
    `INSERT INTO article_vote_totals (slug, up, down) VALUES (?1, ?2, ?3)
     ON CONFLICT (slug) DO UPDATE SET up = up + excluded.up, down = down + excluded.down`,
    input.slug,
    input.helpful ? 1 : 0,
    input.helpful ? 0 : 1,
  );
  return c.json({ ok: true } satisfies OkResponse);
});
