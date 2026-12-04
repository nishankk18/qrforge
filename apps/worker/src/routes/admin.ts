/**
 * Staff admin (owner: W-OPS) — mounted at `/api/admin`, every route behind requireAdmin
 * (users.is_admin = 1 or an email listed in ADMIN_EMAILS). Contract: packages/shared/src/api/admin.ts.
 *
 *   GET    /stats?fresh                    → AdminStats (edge-cached 10 min; fresh=1 recomputes; incl. expired
 *                                          workspaces and data deletions due within 30 days)
 *   GET    /orgs?q&page&pageSize           → ListResponse<AdminOrgSummary>    (q: name, id, member email, Polar id;
 *                                          expiredAt / expiredAtExact / dataKeptUntil / dataDeletionAt for
 *                                          expired workspaces)
 *   GET    /orgs/:id                       → AdminOrgDetail
 *   PATCH  /orgs/:id                       AdminUpdateOrgInput → AdminOrgDetail (+ plan cache invalidation; the
 *                                          recorded expiry is reset when access returns, set to now when it ends)
 *   GET    /codes?q&page&pageSize          → ListResponse<AdminCodeSummary>   (q: id, slug, short link, name, destination)
 *   POST   /codes/:id/block                BlockCodeInput → AdminCodeSummary
 *   POST   /codes/:id/unblock              → AdminCodeSummary
 *   GET    /tickets?status&page&pageSize   → ListResponse<AdminTicketSummary>
 *   GET    /tickets/:id                    → AdminTicketDetail (TicketDetail + orgId, userId, emailVerified)
 *   GET    /tickets/:id/attachment         → the screenshot (streamed from R2; staff only)
 *   POST   /tickets/:id/reply              TicketReplyInput → TicketDetail (emails the customer; status → pending)
 *   PATCH  /tickets/:id                    UpdateTicketInput → TicketDetail
 *   GET    /blocked-domains?q&page&pageSize → ListResponse<BlockedDomain>
 *   POST   /blocked-domains                AddBlockedDomainInput → AddBlockedDomainResponse (201, upsert; also blocks
 *                                          every live dynamic code whose destinations use the host → blockedCodes)
 *   DELETE /blocked-domains?hostname=      → OkResponse
 *   POST   /files/quarantine               AdminFileInput → AdminFileResponse (take one uploaded file offline)
 *   POST   /files/restore                  AdminFileInput → AdminFileResponse
 *
 * Blocking a code (one by one or through the blocked-domain sweep) also quarantines the uploaded files only that code
 * uses (lib/quarantine.ts), so its PDF / images can't keep circulating by direct /f/ link; unblocking restores them.
 */
import {
  PLAN_IDS,
  PLAN_RANK,
  destinationPreview,
  hostnameOf,
  isPlanId,
  parseStoredRules,
  priceFor,
  startOfUtcDay,
  subscriptionGrantsAccess,
  type PlanId,
} from '@qrforge/shared';
import {
  AddBlockedDomainInputSchema,
  AdminFileInputSchema,
  AdminListQuerySchema,
  AdminTicketsQuerySchema,
  AdminUpdateOrgInputSchema,
  BlockCodeInputSchema,
  DeleteBlockedDomainQuerySchema,
  TicketReplyInputSchema,
  UpdateTicketInputSchema,
  pageToLimitOffset,
  type AdminCodeSummary,
  type AdminCodesResponse,
  type AdminOrgDetail,
  type AdminOrgSummary,
  type AdminOrgsResponse,
  type AdminStats,
  type AdminTicketDetail,
  type AdminTicketSummary,
  type AdminTicketsResponse,
  type AddBlockedDomainResponse,
  type AdminFileResponse,
  type BlockedDomain,
  type BlockedDomainsResponse,
  type OkResponse,
  type Role,
} from '@qrforge/shared/api';
import { Hono } from 'hono';
import { staffReplyEmail } from '../emails';
import type { AppEnv, Env } from '../env';
import { getOrgPlan, getUsage, requireAdmin, resolvePlan, subscriptionPlanInput } from '../lib/context';
import { noPlanSql, retentionOverSql, syncExpiryAfterChange } from '../lib/expiry';
import {
  all,
  batch,
  changes,
  count,
  first,
  likePattern,
  parseJson,
  run,
  shortUrlFor,
  stmt,
  toTicketSummary,
  type BlockedDomainRow,
  type CodeRow,
  type OrgRow,
  type SqlValue,
  type SubscriptionRow,
  type TicketMessageRow,
  type TicketRow,
} from '../lib/db';
import { sendEmail } from '../lib/email';
import { badRequest, notFound, readJson, readQuery } from '../lib/http';
import { newId } from '../lib/ids';
import { quarantineCodeFiles, quarantineFiles, restoreCodeFiles, restoreFiles } from '../lib/quarantine';
import { hostnameCandidates } from '../lib/safety';
import { DAY } from '../lib/time';
import {
  cacheGetJson,
  cachePutJson,
  defaultShortHost,
  invalidateCodeCache,
  invalidateCodesCache,
  invalidateOrgPlanCache,
} from '../scan/cache';
import { collectDestinationUrls } from '../lib/destinations';
import { attachmentContentType, ticketAttachmentUrl } from './support';

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.use('*', requireAdmin);

// ───────────────────────── stats ─────────────────────────

/** SQL predicate (alias `s`) mirroring subscriptionGrantsAccess(); bind `now` as ?1. */
const GRANTING_SUB = `(s.status IN ('active','trialing','past_due') OR (s.status = 'canceled' AND s.current_period_end > ?1))`;
/** Statuses that are billed every period (counted in MRR). */
const BILLED_STATUSES = new Set(['active', 'past_due']);

/**
 * Scans in the last 30 days, estimated from the monthly counters (`usage_monthly`, one row per org and month)
 * instead of counting the raw `scans` table, which has no global `ts` index and would read every row (D1 bills rows
 * read). Months fully inside the window count in full; a month that only partly overlaps is prorated over its elapsed
 * time. Exact whenever the window covers whole months.
 */
export function estimateScans30d(monthly: { month: string; scans: number }[], now: number): number {
  const windowStart = now - 30 * DAY;
  let total = 0;
  for (const { month, scans } of monthly) {
    const [y, m] = month.split('-').map(Number);
    if (!y || !m) continue;
    const start = Date.UTC(y, m - 1, 1);
    const end = Date.UTC(y, m, 1);
    const elapsedEnd = Math.min(end, now);
    const elapsed = elapsedEnd - start;
    const overlap = elapsedEnd - Math.max(start, windowStart);
    if (elapsed <= 0 || overlap <= 0) continue;
    total += scans * Math.min(1, overlap / elapsed);
  }
  return Math.round(total);
}

/** 'YYYY-MM' keys of every month overlapping [from, to]. */
export function monthKeysBetween(from: number, to: number): string[] {
  const keys: string[] = [];
  const d = new Date(from);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  while (Date.UTC(y, m, 1) <= to) {
    keys.push(`${y}-${String(m + 1).padStart(2, '0')}`);
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
  }
  return keys;
}

/** Monthly recurring revenue in cents: billed subscriptions, yearly totals spread over 12 months. */
export function mrrCents(subs: Pick<SubscriptionRow, 'plan' | 'interval' | 'status'>[]): number {
  let cents = 0;
  for (const s of subs) {
    if (!BILLED_STATUSES.has(s.status) || !isPlanId(s.plan)) continue;
    cents += s.interval === 'year' ? priceFor(s.plan, 'year') / 12 : priceFor(s.plan, 'month');
  }
  return Math.round(cents);
}

/**
 * The stats count whole tables (D1 rows read grow with the platform), so they are kept in this colo's edge cache for
 * ADMIN_STATS_CACHE_SECONDS. `?fresh=1` (the overview's Refresh button) recomputes and refreshes the cached copy.
 */
export const ADMIN_STATS_CACHE_SECONDS = 600;
/** v2: + expiredOrgs, deletionsDue30d (an older cached shape is never served after a deploy). */
const ADMIN_STATS_CACHE_KEY = 'https://cache.internal/admin/stats/v2';
/** "Deletions due" looks this far ahead. */
const DELETIONS_DUE_WINDOW_DAYS = 30;

adminRoutes.get('/stats', async (c) => {
  const fresh = c.req.query('fresh') === '1';
  if (!fresh) {
    const hit = await cacheGetJson<AdminStats>(ADMIN_STATS_CACHE_KEY);
    if (hit) return c.json(hit);
  }
  const db = c.env.DB;
  const now = Date.now();
  const months = monthKeysBetween(now - 30 * DAY, now);
  const [counts, subs, monthly] = await Promise.all([
    first<{
      users: number;
      orgs: number;
      trialing: number;
      expired: number;
      deletions_due: number;
      codes_total: number;
      codes_dynamic: number;
      open_tickets: number;
    }>(
      db,
      `SELECT
         (SELECT COUNT(*) FROM users) AS users,
         (SELECT COUNT(*) FROM orgs) AS orgs,
         (SELECT COUNT(*) FROM orgs o
           WHERE o.plan_override IS NULL AND o.trial_ends_at > ?1
             AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.org_id = o.id AND ${GRANTING_SUB})) AS trialing,
         (SELECT COUNT(*) FROM orgs o WHERE ${noPlanSql('?1')}) AS expired,
         (SELECT COUNT(*) FROM orgs o
           WHERE ${retentionOverSql('?2')} AND o.plan_override IS NULL AND ${noPlanSql('?1')}) AS deletions_due,
         (SELECT COUNT(*) FROM qr_codes WHERE deleted_at IS NULL) AS codes_total,
         (SELECT COUNT(*) FROM qr_codes WHERE deleted_at IS NULL AND mode = 'dynamic') AS codes_dynamic,
         (SELECT COUNT(*) FROM tickets WHERE status = 'open') AS open_tickets`,
      now,
      // last day kept before this UTC day → the cron may delete the data within the window (overdue ones included)
      startOfUtcDay(now + DELETIONS_DUE_WINDOW_DAYS * DAY),
    ),
    all<SubscriptionRow>(db, `SELECT * FROM subscriptions s WHERE ${GRANTING_SUB}`, now),
    all<{ month: string; scans: number }>(
      db,
      `SELECT month, SUM(scans) AS scans FROM usage_monthly WHERE month IN (${months.map(() => '?').join(',')})
        GROUP BY month`,
      ...months,
    ),
  ]);

  // Paying orgs: each org counts once, under its best granting subscription (same rule as getEffectivePlan).
  const best = new Map<string, PlanId>();
  for (const s of subs) {
    if (!subscriptionGrantsAccess(subscriptionPlanInput(s), now) || !isPlanId(s.plan)) continue;
    const cur = best.get(s.org_id);
    if (!cur || PLAN_RANK[s.plan] > PLAN_RANK[cur]) best.set(s.org_id, s.plan);
  }
  const payingOrgs = Object.fromEntries(PLAN_IDS.map((p) => [p, 0])) as Record<PlanId, number>;
  for (const plan of best.values()) payingOrgs[plan] += 1;

  const total = counts?.codes_total ?? 0;
  const dynamic = counts?.codes_dynamic ?? 0;
  const body: AdminStats = {
    users: counts?.users ?? 0,
    orgs: counts?.orgs ?? 0,
    payingOrgs,
    trialingOrgs: counts?.trialing ?? 0,
    mrrCents: mrrCents(subs),
    codes: { total, dynamic, static: total - dynamic },
    scans30d: estimateScans30d(monthly, now),
    openTickets: counts?.open_tickets ?? 0,
    generatedAt: now,
    expiredOrgs: counts?.expired ?? 0,
    deletionsDue30d: counts?.deletions_due ?? 0,
  };
  await cachePutJson(ADMIN_STATS_CACHE_KEY, body, ADMIN_STATS_CACHE_SECONDS);
  return c.json(body);
});

// ───────────────────────── orgs ─────────────────────────

type OrgListRow = OrgRow & { owner_email: string | null; member_count: number; code_count: number };

const ORG_SELECT = `SELECT o.*,
    (SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = o.id
      ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.created_at ASC LIMIT 1) AS owner_email,
    (SELECT COUNT(*) FROM memberships m WHERE m.org_id = o.id) AS member_count,
    (SELECT COUNT(*) FROM qr_codes q WHERE q.org_id = o.id AND q.deleted_at IS NULL) AS code_count
  FROM orgs o`;

async function subscriptionsByOrg(db: D1Database, orgIds: string[]): Promise<Map<string, SubscriptionRow[]>> {
  const map = new Map<string, SubscriptionRow[]>();
  // D1 binds at most 100 parameters per statement; pages are ≤ 100 rows, chunk anyway.
  for (let i = 0; i < orgIds.length; i += 90) {
    const chunk = orgIds.slice(i, i + 90);
    const rows = await all<SubscriptionRow>(
      db,
      `SELECT * FROM subscriptions WHERE org_id IN (${chunk.map(() => '?').join(',')})`,
      ...chunk,
    );
    for (const r of rows) map.set(r.org_id, [...(map.get(r.org_id) ?? []), r]);
  }
  return map;
}

function toAdminOrgSummary(row: OrgListRow, subs: SubscriptionRow[], now: number): AdminOrgSummary {
  const plan = resolvePlan(row, subs.map(subscriptionPlanInput), now);
  return {
    id: row.id,
    name: row.name,
    ownerEmail: row.owner_email,
    plan: plan.plan,
    planSource: plan.source,
    planOverride: isPlanId(row.plan_override) ? row.plan_override : null,
    trialEndsAt: row.trial_ends_at,
    members: row.member_count,
    codes: row.code_count,
    createdAt: row.created_at,
    // Only for expired workspaces (plan 'none'): when the plan ended (real end or estimate), the last UTC day its data
    // is kept and the earliest moment the cron may delete it.
    expiredAt: plan.expiredAt,
    expiredAtExact: plan.expiredAtExact ?? false,
    dataKeptUntil: plan.dataKeptUntil ?? null,
    dataDeletionAt: plan.dataDeletionAt,
  };
}

adminRoutes.get('/orgs', async (c) => {
  const q = readQuery(c, AdminListQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  let where = '';
  const params: SqlValue[] = [];
  if (q.q) {
    const pattern = likePattern(q.q);
    where = `WHERE o.id = ? OR o.polar_customer_id = ? OR o.name LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
                  WHERE m.org_id = o.id AND u.email LIKE ? ESCAPE '\\')`;
    params.push(q.q, q.q, pattern, pattern);
  }
  const [rows, total] = await Promise.all([
    all<OrgListRow>(
      c.env.DB,
      `${ORG_SELECT} ${where} ORDER BY o.created_at DESC, o.id ASC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    count(c.env.DB, `SELECT COUNT(*) AS n FROM orgs o ${where}`, ...params),
  ]);
  const subs = await subscriptionsByOrg(
    c.env.DB,
    rows.map((r) => r.id),
  );
  const now = Date.now();
  return c.json({
    items: rows.map((r) => toAdminOrgSummary(r, subs.get(r.id) ?? [], now)),
    total,
  } satisfies AdminOrgsResponse);
});

async function orgDetail(env: Env, orgId: string): Promise<AdminOrgDetail> {
  const db = env.DB;
  const row = await first<OrgListRow>(db, `${ORG_SELECT} WHERE o.id = ?`, orgId);
  if (!row) throw notFound('Workspace not found.');
  const now = Date.now();
  const [subs, usage, members, codes] = await Promise.all([
    all<SubscriptionRow>(db, 'SELECT * FROM subscriptions WHERE org_id = ?', orgId),
    getUsage(db, orgId, now),
    all<{ user_id: string; email: string; name: string | null; role: Role; created_at: number }>(
      db,
      `SELECT m.user_id, u.email, u.name, m.role, m.created_at
         FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = ?
        ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'editor' THEN 2 ELSE 3 END, m.created_at`,
      orgId,
    ),
    all<AdminCodeRow>(db, `${CODE_SELECT} WHERE c.org_id = ? ORDER BY c.updated_at DESC LIMIT 10`, orgId),
  ]);
  const plan = resolvePlan(row, subs.map(subscriptionPlanInput), now);
  return {
    ...toAdminOrgSummary(row, subs, now),
    usage,
    subscription: plan.subscription,
    polarCustomerId: row.polar_customer_id,
    memberList: members.map((m) => ({
      userId: m.user_id,
      email: m.email,
      name: m.name,
      role: m.role,
      createdAt: m.created_at,
    })),
    recentCodes: codes.map((r) => toAdminCodeSummary(env, r)),
  };
}

adminRoutes.get('/orgs/:id', async (c) => c.json(await orgDetail(c.env, c.req.param('id'))));

adminRoutes.patch('/orgs/:id', async (c) => {
  const id = c.req.param('id');
  const input = await readJson(c, AdminUpdateOrgInputSchema);
  if (input.planOverride === undefined && input.trialEndsAt === undefined) {
    throw badRequest('Nothing to update.');
  }
  const before = await getOrgPlan(c.env.DB, id);
  if (!before) throw notFound('Workspace not found.');

  const sets: string[] = [];
  const params: SqlValue[] = [];
  if (input.planOverride !== undefined) {
    sets.push('plan_override = ?');
    params.push(input.planOverride);
  }
  if (input.trialEndsAt !== undefined) {
    sets.push('trial_ends_at = ?');
    params.push(input.trialEndsAt);
    // A trial moved into the future gets fresh reminder emails (cron: 2 days left, then ended).
    if (input.trialEndsAt !== null && input.trialEndsAt > Date.now()) sets.push('trial_reminder_sent = 0');
  }
  await run(c.env.DB, `UPDATE orgs SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  // Expiry bookkeeping: access given back → forget the recorded expiry and its emails; access taken away by this change
  // → it ended now (not at an old trial end: the workspace gets its full year and every warning).
  await syncExpiryAfterChange(c.env, id, before.plan.plan !== 'none');
  // The scan path caches each org's effective plan (expired page when 'none').
  await invalidateOrgPlanCache(c.env, id);
  return c.json(await orgDetail(c.env, id));
});

// ───────────────────────── codes ─────────────────────────

type AdminCodeRow = CodeRow & { org_name: string; domain_hostname: string | null };

const CODE_SELECT = `SELECT c.*, o.name AS org_name, d.hostname AS domain_hostname
  FROM qr_codes c JOIN orgs o ON o.id = c.org_id LEFT JOIN domains d ON d.id = c.domain_id`;

function toAdminCodeSummary(env: Env, row: AdminCodeRow): AdminCodeSummary {
  return {
    id: row.id,
    orgId: row.org_id,
    orgName: row.org_name,
    name: row.name,
    type: row.type,
    mode: row.mode,
    slug: row.slug,
    shortUrl: shortUrlFor(row, { shortBase: env.SHORT_URL, domainHostname: row.domain_hostname }),
    destination: destinationPreview(row.type, parseJson<unknown>(row.content, {})),
    status: row.status,
    blockedReason: row.blocked_reason,
    scanCount: row.scan_count,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
  };
}

/** Slug from a pasted short link on our short host or any connected custom domain (else null). */
async function slugFromShortLink(env: Env, q: string): Promise<string | null> {
  if (!/^https?:\/\//i.test(q)) return null;
  let url: URL;
  try {
    url = new URL(q);
  } catch {
    return null;
  }
  const slug = decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] ?? '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(slug)) return null;
  if (url.host.toLowerCase() === defaultShortHost(env)) return slug;
  const domain = await first<{ id: string }>(
    env.DB,
    'SELECT id FROM domains WHERE hostname = ?',
    url.hostname,
  );
  return domain ? slug : null;
}

async function loadAdminCode(env: Env, id: string): Promise<AdminCodeRow> {
  const row = await first<AdminCodeRow>(env.DB, `${CODE_SELECT} WHERE c.id = ?`, id);
  if (!row) throw notFound('Code not found.');
  return row;
}

adminRoutes.get('/codes', async (c) => {
  const q = readQuery(c, AdminListQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  let where = '';
  const params: SqlValue[] = [];
  if (q.q) {
    // Destination search is a LIKE over the content JSON (URLs are stored unescaped by JSON.stringify).
    const pattern = likePattern(q.q);
    const linkSlug = await slugFromShortLink(c.env, q.q);
    where = `WHERE c.id = ? OR c.slug = ? OR c.slug LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\'
      OR c.content LIKE ? ESCAPE '\\'${linkSlug ? ' OR c.slug = ?' : ''}`;
    params.push(q.q, q.q, pattern, pattern, pattern);
    if (linkSlug) params.push(linkSlug);
  }
  const [rows, total] = await Promise.all([
    all<AdminCodeRow>(
      c.env.DB,
      `${CODE_SELECT} ${where} ORDER BY c.created_at DESC, c.id ASC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    count(c.env.DB, `SELECT COUNT(*) AS n FROM qr_codes c ${where}`, ...params),
  ]);
  return c.json({
    items: rows.map((r) => toAdminCodeSummary(c.env, r)),
    total,
  } satisfies AdminCodesResponse);
});

adminRoutes.post('/codes/:id/block', async (c) => {
  const { reason } = await readJson(c, BlockCodeInputSchema);
  const code = await loadAdminCode(c.env, c.req.param('id'));
  await run(
    c.env.DB,
    `UPDATE qr_codes SET status = 'blocked', blocked_reason = ?, updated_at = ? WHERE id = ?`,
    reason,
    Date.now(),
    code.id,
  );
  await invalidateCodeCache(c.env, { slug: code.slug, domainHostname: code.domain_hostname });
  // Its uploads go offline too (files still used by a live code of the workspace stay).
  await quarantineCodeFiles(c.env, [code]);
  return c.json(toAdminCodeSummary(c.env, await loadAdminCode(c.env, code.id)));
});

adminRoutes.post('/codes/:id/unblock', async (c) => {
  const code = await loadAdminCode(c.env, c.req.param('id'));
  if (code.status === 'blocked') {
    await run(
      c.env.DB,
      `UPDATE qr_codes SET status = 'active', blocked_reason = NULL, updated_at = ? WHERE id = ? AND status = 'blocked'`,
      Date.now(),
      code.id,
    );
    await invalidateCodeCache(c.env, { slug: code.slug, domainHostname: code.domain_hostname });
    await restoreCodeFiles(c.env, [code]);
  }
  return c.json(toAdminCodeSummary(c.env, await loadAdminCode(c.env, code.id)));
});

// ───────────────────────── tickets ─────────────────────────

type AdminTicketRow = TicketRow & { account_email?: string | null };

/** Tickets with the linked account's email (to tell staff whether the ticket email is verified). */
const TICKET_SELECT = `SELECT t.*, u.email AS account_email FROM tickets t LEFT JOIN users u ON u.id = t.user_id`;

function toAdminTicketSummary(row: AdminTicketRow): AdminTicketSummary {
  return {
    ...toTicketSummary(row),
    name: row.name,
    email: row.email,
    orgId: row.org_id,
    userId: row.user_id,
    emailVerified: !!row.user_id && !!row.account_email && row.account_email.toLowerCase() === row.email.toLowerCase(),
  };
}

async function ticketDetail(env: Env, id: string): Promise<AdminTicketDetail> {
  const row = await first<AdminTicketRow>(env.DB, `${TICKET_SELECT} WHERE t.id = ?`, id);
  if (!row) throw notFound('Ticket not found.');
  const messages = await all<TicketMessageRow>(
    env.DB,
    'SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC, rowid ASC',
    id,
  );
  return {
    ...toTicketSummary(row),
    name: row.name,
    email: row.email,
    codeLink: row.code_link,
    message: row.message,
    attachmentUrl: row.attachment_key ? ticketAttachmentUrl(env, row.id) : null,
    messages: messages.map((m) => ({ id: m.id, author: m.author, body: m.body, createdAt: m.created_at })),
    orgId: row.org_id,
    userId: row.user_id,
    emailVerified: toAdminTicketSummary(row).emailVerified ?? false,
  };
}

adminRoutes.get('/tickets', async (c) => {
  const q = readQuery(c, AdminTicketsQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  const where = q.status ? 'WHERE t.status = ?' : '';
  const params: SqlValue[] = q.status ? [q.status] : [];
  const [rows, total] = await Promise.all([
    all<AdminTicketRow>(
      c.env.DB,
      `${TICKET_SELECT} ${where}
        ORDER BY CASE t.priority WHEN 'high' THEN 0 ELSE 1 END, t.updated_at DESC, t.id ASC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    count(c.env.DB, `SELECT COUNT(*) AS n FROM tickets t ${where}`, ...params),
  ]);
  return c.json({ items: rows.map(toAdminTicketSummary), total } satisfies AdminTicketsResponse);
});

adminRoutes.get('/tickets/:id', async (c) => c.json(await ticketDetail(c.env, c.req.param('id'))));

adminRoutes.get('/tickets/:id/attachment', async (c) => {
  const row = await first<Pick<TicketRow, 'id' | 'attachment_key'>>(
    c.env.DB,
    'SELECT id, attachment_key FROM tickets WHERE id = ?',
    c.req.param('id'),
  );
  if (!row?.attachment_key) throw notFound('No attachment.');
  const obj = await c.env.FILES.get(row.attachment_key);
  if (!obj) throw notFound('No attachment.');
  const type = attachmentContentType(row.attachment_key);
  const ext = row.attachment_key.split('.').pop() ?? 'bin';
  return new Response(obj.body, {
    headers: {
      'Content-Type': type,
      'Content-Length': String(obj.size),
      'Content-Disposition': `inline; filename="ticket-${row.id.slice(0, 8)}.${ext}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-site',
    },
  });
});

adminRoutes.post('/tickets/:id/reply', async (c) => {
  const { message } = await readJson(c, TicketReplyInputSchema);
  const ticket = await first<TicketRow>(c.env.DB, 'SELECT * FROM tickets WHERE id = ?', c.req.param('id'));
  if (!ticket) throw notFound('Ticket not found.');
  const ts = Date.now();
  await batch(c.env.DB, [
    stmt(
      c.env.DB,
      `INSERT INTO ticket_messages (id, ticket_id, author, body, created_at) VALUES (?, ?, 'staff', ?, ?)`,
      newId(),
      ticket.id,
      message,
      ts,
    ),
    // pending = waiting for the customer
    stmt(c.env.DB, `UPDATE tickets SET status = 'pending', updated_at = ? WHERE id = ?`, ts, ticket.id),
  ]);
  const email = staffReplyEmail({ name: ticket.name, ticketId: ticket.id, message });
  const sent = await sendEmail(c.env, {
    to: ticket.email,
    replyTo: c.env.SUPPORT_EMAIL,
    ...email,
    priority: 'standard',
  });
  if (!sent.ok) console.error('staff reply email failed', ticket.id, sent.error);
  return c.json(await ticketDetail(c.env, ticket.id));
});

adminRoutes.patch('/tickets/:id', async (c) => {
  const { status } = await readJson(c, UpdateTicketInputSchema);
  const res = await run(
    c.env.DB,
    'UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?',
    status,
    Date.now(),
    c.req.param('id'),
  );
  if (changes(res) === 0) throw notFound('Ticket not found.');
  return c.json(await ticketDetail(c.env, c.req.param('id')));
});

// ───────────────────────── blocked domains ─────────────────────────

function toBlockedDomain(row: BlockedDomainRow): BlockedDomain {
  return { hostname: row.hostname, reason: row.reason, createdAt: row.created_at };
}

adminRoutes.get('/blocked-domains', async (c) => {
  const q = readQuery(c, AdminListQuerySchema);
  const { limit, offset } = pageToLimitOffset(q);
  const where = q.q ? `WHERE hostname LIKE ? ESCAPE '\\'` : '';
  const params: SqlValue[] = q.q ? [likePattern(q.q.toLowerCase())] : [];
  const [rows, total] = await Promise.all([
    all<BlockedDomainRow>(
      c.env.DB,
      `SELECT * FROM blocked_domains ${where} ORDER BY created_at DESC, hostname ASC LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    ),
    count(c.env.DB, `SELECT COUNT(*) AS n FROM blocked_domains ${where}`, ...params),
  ]);
  return c.json({ items: rows.map(toBlockedDomain), total } satisfies BlockedDomainsResponse);
});

/** Rows read per page by the blocked-domain sweep. */
const SWEEP_PAGE = 500;

/** True when `url`'s host is `blocked` or a subdomain of it (same matching as lib/safety's blocklist check). */
export function urlUsesHost(url: string, blocked: string): boolean {
  const host = hostnameOf(url);
  return !!host && hostnameCandidates(host).includes(blocked);
}

/**
 * Blocks every dynamic code (trash included, so a restore can't bring it back) that is not blocked yet and whose
 * destinations — any URL in its content plus every rule URL — use `hostname` or a subdomain. A cheap `instr`
 * pre-filter finds candidates page by page; the exact host match (WHATWG URL parsing, so `%65vil.com`, fullwidth
 * `ｅｖｉｌ.com` or `evil。com` all count as evil.com) happens here. The pre-filter therefore also lets through every
 * row that could hide the host: anything with a percent escape or a non-ASCII character. Caches are invalidated and
 * the blocked codes' own uploads quarantined. Returns how many codes were blocked. Static codes are not touched:
 * their content lives in the printed pattern. (The scan path re-checks destinations against the blocklist too —
 * scan/cache.ts — so anything this sweep misses is refused anyway.)
 */
export async function blockCodesUsingHost(env: Env, hostname: string): Promise<number> {
  const db = env.DB;
  const blocked = hostname.toLowerCase();
  const reason = `Blocked domain: ${blocked}`;
  const matches: (Pick<CodeRow, 'id' | 'org_id' | 'type' | 'slug' | 'content' | 'design'> & {
    domain_hostname: string | null;
  })[] = [];
  let afterId = '';
  for (;;) {
    const rows = await all<
      Pick<CodeRow, 'id' | 'org_id' | 'type' | 'slug' | 'content' | 'rules' | 'design'> & {
        domain_hostname: string | null;
      }
    >(
      db,
      `SELECT c.id, c.org_id, c.type, c.slug, c.content, c.rules, c.design, d.hostname AS domain_hostname
         FROM qr_codes c LEFT JOIN domains d ON d.id = c.domain_id
        WHERE c.mode = 'dynamic' AND c.status IN ('active', 'paused') AND c.id > ?1
          AND (instr(lower(c.content), ?2) > 0 OR instr(lower(c.rules), ?2) > 0
               OR instr(c.content, '%') > 0 OR instr(c.rules, '%') > 0
               OR c.content GLOB '*[^ -~]*' OR c.rules GLOB '*[^ -~]*')
        ORDER BY c.id LIMIT ?3`,
      afterId,
      blocked,
      SWEEP_PAGE,
    );
    for (const row of rows) {
      const urls = collectDestinationUrls(
        row.type,
        parseJson<unknown>(row.content, {}),
        parseStoredRules(row.rules),
      );
      if (urls.some((u) => urlUsesHost(u.url, blocked))) matches.push(row);
    }
    if (rows.length < SWEEP_PAGE) break;
    afterId = rows[rows.length - 1].id;
  }
  if (matches.length === 0) return 0;

  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < matches.length; i += 90) {
    const ids = matches.slice(i, i + 90).map((m) => m.id);
    statements.push(
      stmt(
        db,
        `UPDATE qr_codes SET status = 'blocked', blocked_reason = ?, updated_at = ?
          WHERE id IN (${ids.map(() => '?').join(',')}) AND status IN ('active', 'paused')`,
        reason,
        now,
        ...ids,
      ),
    );
  }
  const results = await batch(db, statements);
  await invalidateCodesCache(
    env,
    matches.map((m) => ({ orgId: m.org_id, slug: m.slug, domainHostname: m.domain_hostname })),
  );
  await quarantineCodeFiles(env, matches);
  return results.reduce((n, r) => n + changes(r), 0);
}

adminRoutes.post('/blocked-domains', async (c) => {
  const input = await readJson(c, AddBlockedDomainInputSchema);
  await run(
    c.env.DB,
    `INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)
     ON CONFLICT (hostname) DO UPDATE SET reason = excluded.reason`,
    input.hostname,
    input.reason || null,
    Date.now(),
  );
  const row = await first<BlockedDomainRow>(
    c.env.DB,
    'SELECT * FROM blocked_domains WHERE hostname = ?',
    input.hostname,
  );
  // Retroactive: codes saved before the domain was blocked stop redirecting there right away.
  const blockedCodes = await blockCodesUsingHost(c.env, input.hostname);
  return c.json({ ...toBlockedDomain(row!), blockedCodes } satisfies AddBlockedDomainResponse, 201);
});

adminRoutes.delete('/blocked-domains', async (c) => {
  const { hostname } = readQuery(c, DeleteBlockedDomainQuerySchema);
  const res = await run(c.env.DB, 'DELETE FROM blocked_domains WHERE hostname = ?', hostname);
  if (changes(res) === 0) throw notFound('This domain is not on the block list.');
  return c.json({ ok: true } satisfies OkResponse);
});

// ───────────────────────── uploaded files (takedown) ─────────────────────────

adminRoutes.post('/files/quarantine', async (c) => {
  const { key } = await readJson(c, AdminFileInputSchema);
  const moved = (await quarantineFiles(c.env, [key])) > 0;
  return c.json({ key, moved } satisfies AdminFileResponse);
});

adminRoutes.post('/files/restore', async (c) => {
  const { key } = await readJson(c, AdminFileInputSchema);
  const moved = (await restoreFiles(c.env, [key])) > 0;
  return c.json({ key, moved } satisfies AdminFileResponse);
});
