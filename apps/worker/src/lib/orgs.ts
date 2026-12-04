/**
 * Deleting whole workspaces and accounts. Shared by `DELETE /api/me` (routes/me.ts) and the daily retention wipe of
 * expired workspaces (lib/expiry.ts).
 *
 *   await deleteOrgCompletely(env, orgId)                       // files → custom hostnames → rows → caches
 *   const statements = orgDeletionStatements(db, orgId, guard)  // the row deletions, optionally all-or-nothing
 *   bulkDeletionChunk(db, orgId, await orgSize(db, orgId), …)   // a bounded slice of the big tables (retention wipe)
 *   retireSlugsStatement(db, where, params)                     // deleted codes' slugs stay taken forever
 *   await purgeOrgFiles(env, orgId)                             // R2 o/<orgId>/ and q/<orgId>/
 *   eraseUserStatements(db, user, ticketIds)                    // an account and everything personal
 *
 * Every path that deletes a code for good retires its slug in the same batch (retired_slugs, LOCK-2): a deleted
 * business's printed short links can never be registered by someone else.
 *
 * Support tickets belong to the person who sent them, not to the workspace: deleting a workspace detaches its tickets
 * (org_id = NULL); they go when their sender's account is erased.
 */
import type { Env } from '../env';
import { invalidateCodeCache, invalidateOrgPlanCache } from '../scan/cache';
import { cloudflareConfigured, deleteCustomHostname } from './cloudflare';
import { all, batch, first, stmt, type DomainRow, type SqlValue, type TicketRow, type UserRow } from './db';

/**
 * Deletes every R2 object under `o/<orgId>/` and `q/<orgId>/` (files quarantined by staff), paged, 1000 keys per
 * call. Returns the number deleted.
 */
export async function purgeOrgFiles(env: Pick<Env, 'FILES'>, orgId: string): Promise<number> {
  let deleted = 0;
  for (const prefix of [`o/${orgId}/`, `q/${orgId}/`]) {
    let cursor: string | undefined;
    do {
      const page = await env.FILES.list({ prefix, cursor, limit: 1000 });
      const keys = page.objects.map((o) => o.key);
      if (keys.length) {
        await env.FILES.delete(keys);
        deleted += keys.length;
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  return deleted;
}

/** Polar statuses that will still bill (and so must be revoked before a workspace is deleted). */
export const RENEWING_STATUSES = ['active', 'trialing', 'past_due', 'unpaid'] as const;
/** SQL predicate over `subscriptions` (no alias): still renewing at Polar. */
export const RENEWING_SQL = `status IN (${RENEWING_STATUSES.map((s) => `'${s}'`).join(', ')}) AND cancel_at_period_end = 0`;

/**
 * A condition every deletion statement of one workspace re-checks inside the batch: SQL over the alias `o` (the org
 * row) with plain `?` placeholders bound to `params`, in order. D1 runs a batch as one transaction and the condition
 * only reads what the batch leaves alone until its last statement (subscriptions are only deleted while it holds), so
 * a guarded batch deletes either all of a workspace or nothing (e.g. when it was renewed a moment before).
 */
export interface OrgDeletionGuard {
  sql: string;
  params: SqlValue[];
}

export interface OrgDeletionOptions {
  guard?: OrgDeletionGuard;
  /**
   * Also delete the workspace's tickets whose sender has no account (any more), with their threads — nobody else could
   * ever see them again. (Tickets of people who keep their account are detached, not deleted.)
   */
  deleteDanglingTickets?: boolean;
  /** retired_slugs.retired_at (default: now). */
  now?: number;
}

/** ` AND EXISTS (…guard…)` + its parameters, appended to every statement of a guarded deletion. */
function guardClause(orgId: string, guard: OrgDeletionGuard | undefined): { sql: string; params: SqlValue[] } {
  return guard
    ? { sql: ` AND EXISTS (SELECT 1 FROM orgs o WHERE o.id = ? AND (${guard.sql}))`, params: [orgId, ...guard.params] }
    : { sql: '', params: [] };
}

/**
 * Keeps the slugs of codes that are about to be deleted for good taken forever (LOCK-2): nobody can re-register a
 * deleted business's printed short link. `where` selects the codes (SQL over qr_codes, `?` bound to `params`).
 */
export function retireSlugsStatement(
  db: D1Database,
  where: string,
  params: SqlValue[],
  now: number = Date.now(),
): D1PreparedStatement {
  return stmt(
    db,
    `INSERT OR IGNORE INTO retired_slugs (slug, retired_at)
     SELECT slug, ? FROM qr_codes WHERE slug IS NOT NULL AND ${where}`,
    now,
    ...params,
  );
}

/**
 * Row deletions of one workspace, children before parents (explicit even where ON DELETE CASCADE exists; scans and
 * usage have no foreign key): scans, rollups, usage, feedback, codes (their slugs retired first), folders, templates,
 * domains, subscriptions, invites, memberships, then the org. Its support tickets are detached. The last statement
 * deletes the org row: its `changes` tell whether a guarded batch went ahead.
 */
export function orgDeletionStatements(
  db: D1Database,
  orgId: string,
  opts: OrgDeletionOptions = {},
): D1PreparedStatement[] {
  const cond = guardClause(orgId, opts.guard);
  const s = (sql: string) => stmt(db, `${sql}${cond.sql}`, orgId, ...cond.params);
  const noAccount = `(user_id IS NULL OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = tickets.user_id))`;
  return [
    ...(opts.deleteDanglingTickets
      ? [
          s(
            `DELETE FROM ticket_messages WHERE ticket_id IN (SELECT id FROM tickets WHERE org_id = ? AND ${noAccount})`,
          ),
          s(`DELETE FROM tickets WHERE org_id = ? AND ${noAccount}`),
        ]
      : []),
    s('DELETE FROM scans WHERE org_id = ?'),
    s('DELETE FROM scan_daily WHERE org_id = ?'),
    s('DELETE FROM usage_monthly WHERE org_id = ?'),
    s('DELETE FROM feedback WHERE org_id = ?'),
    retireSlugsStatement(db, `org_id = ?${cond.sql}`, [orgId, ...cond.params], opts.now),
    s('DELETE FROM qr_codes WHERE org_id = ?'),
    s('DELETE FROM folders WHERE org_id = ?'),
    s('DELETE FROM design_templates WHERE org_id = ?'),
    s('DELETE FROM domains WHERE org_id = ?'),
    s('DELETE FROM subscriptions WHERE org_id = ?'),
    s('DELETE FROM invites WHERE org_id = ?'),
    s('DELETE FROM memberships WHERE org_id = ?'),
    s('UPDATE tickets SET org_id = NULL WHERE org_id = ?'),
    s('DELETE FROM orgs WHERE id = ?'),
  ];
}

// ───────────────────────── bounded deletion (retention wipe) ─────────────────────────

/**
 * The big tables of a workspace, deleted in bounded chunks by the retention wipe (WIPE-03), with the estimated D1 rows
 * written per deleted row: D1 bills every index entry of a written row as one more row written.
 */
export const BULK_TABLES: readonly {
  table: BulkTable;
  /** Estimated D1 rows written per deleted row. */
  cost: number;
  /** Column that identifies a row (the rowid). */
  key: string;
  /** SELECT of the workspace's rows (`org` = the placeholder of the org id). */
  rows: (org: string) => string;
}[] = [
  // row + idx_scans_code_ts + idx_scans_org_ts + idx_scans_visitor (id is the rowid)
  { table: 'scans', cost: 4, key: 'id', rows: (org) => `SELECT id FROM scans WHERE org_id = ${org}` },
  // row + idx_scan_daily_code + idx_scan_daily_org (id is the rowid)
  { table: 'scan_daily', cost: 3, key: 'id', rows: (org) => `SELECT id FROM scan_daily WHERE org_id = ${org}` },
  // row + primary-key index + idx_feedback_code; found through the codes (feedback has no org_id index)
  {
    table: 'feedback',
    cost: 3,
    key: 'rowid',
    rows: (org) => `SELECT rowid FROM feedback WHERE code_id IN (SELECT id FROM qr_codes WHERE org_id = ${org})`,
  },
  // row + primary-key index (org_id, month)
  { table: 'usage_monthly', cost: 2, key: 'rowid', rows: (org) => `SELECT rowid FROM usage_monthly WHERE org_id = ${org}` },
];

export type BulkTable = 'scans' | 'scan_daily' | 'feedback' | 'usage_monthly';

/** Row counts of one workspace: the big tables, its codes, and every other row the final deletion touches. */
export interface OrgSize {
  bulk: Record<BulkTable, number>;
  codes: number;
  /** folders, templates, domains, subscriptions, invites, memberships, tickets, the org row. */
  other: number;
}

export async function orgSize(db: D1Database, orgId: string): Promise<OrgSize> {
  const counts = BULK_TABLES.map((t) => `(SELECT COUNT(*) FROM (${t.rows('?1')})) AS ${t.table}`).join(',\n       ');
  const row = await first<Record<BulkTable | 'codes' | 'other', number>>(
    db,
    `SELECT
       ${counts},
       (SELECT COUNT(*) FROM qr_codes WHERE org_id = ?1) AS codes,
       1 + (SELECT COUNT(*) FROM folders WHERE org_id = ?1) + (SELECT COUNT(*) FROM design_templates WHERE org_id = ?1)
         + (SELECT COUNT(*) FROM domains WHERE org_id = ?1) + (SELECT COUNT(*) FROM subscriptions WHERE org_id = ?1)
         + (SELECT COUNT(*) FROM invites WHERE org_id = ?1) + (SELECT COUNT(*) FROM memberships WHERE org_id = ?1)
         + (SELECT COUNT(*) FROM tickets WHERE org_id = ?1) AS other`,
    orgId,
  );
  return {
    bulk: {
      scans: row?.scans ?? 0,
      scan_daily: row?.scan_daily ?? 0,
      feedback: row?.feedback ?? 0,
      usage_monthly: row?.usage_monthly ?? 0,
    },
    codes: row?.codes ?? 0,
    other: row?.other ?? 1,
  };
}

/** Estimated D1 rows written by deleting the big tables of `size`. */
export function bulkWriteCost(size: OrgSize): number {
  return BULK_TABLES.reduce((sum, t) => sum + size.bulk[t.table] * t.cost, 0);
}

/**
 * Estimated D1 rows written by the final, all-or-nothing deletion (orgDeletionStatements) once the big tables are
 * empty: a code is its row + 4 index entries + its retired slug; the other rows count 3 each (row + up to 2 indexes).
 */
export function finalWriteCost(size: OrgSize): number {
  return size.codes * 6 + size.other * 3;
}

/**
 * One bounded slice of the big tables of a workspace: chunk statements that delete at most `budget` estimated row
 * writes (scans first, then rollups, feedback and usage counters), each re-checking `guard` inside the batch (a
 * workspace renewed meanwhile is left alone). Each statement deletes at most `chunkRows` rows. Returns the statements
 * and each one's cost per deleted row (actual cost = changes × cost).
 */
export function bulkDeletionChunk(
  db: D1Database,
  orgId: string,
  size: OrgSize,
  budget: number,
  guard: OrgDeletionGuard,
  chunkRows: number,
): { statements: D1PreparedStatement[]; costs: number[]; tables: BulkTable[] } {
  const cond = guardClause(orgId, guard);
  const statements: D1PreparedStatement[] = [];
  const costs: number[] = [];
  const tables: BulkTable[] = [];
  let left = budget;
  for (const t of BULK_TABLES) {
    let rows = Math.min(size.bulk[t.table], Math.floor(left / t.cost));
    left -= rows * t.cost;
    while (rows > 0) {
      const n = Math.min(rows, chunkRows);
      statements.push(
        stmt(
          db,
          `DELETE FROM ${t.table} WHERE ${t.key} IN (${t.rows('?')} LIMIT ?)${cond.sql}`,
          orgId,
          n,
          ...cond.params,
        ),
      );
      costs.push(t.cost);
      tables.push(t.table);
      rows -= n;
    }
  }
  return { statements, costs, tables };
}

/** Custom hostnames of a workspace that are registered at Cloudflare for SaaS. */
export async function orgCustomHostnames(
  db: D1Database,
  orgId: string,
): Promise<Pick<DomainRow, 'id' | 'hostname' | 'cf_custom_hostname_id'>[]> {
  const rows = await all<Pick<DomainRow, 'id' | 'hostname' | 'cf_custom_hostname_id'>>(
    db,
    'SELECT id, hostname, cf_custom_hostname_id FROM domains WHERE org_id = ?',
    orgId,
  );
  return rows;
}

/**
 * Deletes a workspace and everything in it: R2 files, custom hostnames (best effort), scans, usage, feedback,
 * codes, folders, templates, domains, subscriptions, invites, memberships. Edge caches are invalidated.
 * Tickets from the workspace are kept for the support history but detached from it. (DELETE /api/me.)
 */
export async function deleteOrgCompletely(env: Env, orgId: string): Promise<void> {
  const db = env.DB;
  const [codes, domains] = await Promise.all([
    all<{ slug: string; hostname: string | null }>(
      db,
      `SELECT c.slug, d.hostname FROM qr_codes c LEFT JOIN domains d ON d.id = c.domain_id
        WHERE c.org_id = ? AND c.mode = 'dynamic' AND c.slug IS NOT NULL`,
      orgId,
    ),
    orgCustomHostnames(db, orgId),
  ]);

  // Files first: if this fails the rows are still there and the deletion can be retried.
  await purgeOrgFiles(env, orgId);

  if (cloudflareConfigured(env)) {
    await Promise.all(
      domains
        .filter((d) => d.cf_custom_hostname_id)
        .map((d) =>
          deleteCustomHostname(env, d.cf_custom_hostname_id as string).catch((err) =>
            console.error(`[orgs] could not delete custom hostname ${d.hostname}`, err),
          ),
        ),
    );
  }

  await batch(db, orgDeletionStatements(db, orgId));

  await Promise.all([
    ...codes.map((code) =>
      invalidateCodeCache(env, { slug: code.slug, domainHostname: code.hostname }).catch(() => undefined),
    ),
    invalidateOrgPlanCache(env, orgId).catch(() => undefined),
  ]);
}

// ───────────────────────── accounts ─────────────────────────

/**
 * Support tickets that belong to a person: linked to the account, or sent from its email address (tickets store
 * lower-case emails).
 */
export async function ticketsOfUser(
  db: D1Database,
  user: Pick<UserRow, 'id' | 'email'>,
): Promise<Pick<TicketRow, 'id' | 'attachment_key'>[]> {
  return all<Pick<TicketRow, 'id' | 'attachment_key'>>(
    db,
    'SELECT id, attachment_key FROM tickets WHERE user_id = ? OR lower(email) = ?',
    user.id,
    user.email.toLowerCase(),
  );
}

/** Deletes support-ticket screenshots (R2 `t/…`), best effort. */
export async function deleteTicketAttachments(
  env: Pick<Env, 'FILES'>,
  keys: readonly string[],
): Promise<void> {
  const list = [...new Set(keys.filter((k) => !!k))];
  for (let i = 0; i < list.length; i += 1000) {
    await env.FILES.delete(list.slice(i, i + 1000)).catch((err) =>
      console.error('[orgs] ticket attachments', err),
    );
  }
}

/**
 * Statements that erase an account: its sign-in tokens, authorship references in shared data (codes, invites) set to
 * NULL, its support tickets with their threads, its sessions, memberships and the user row — in that order (callers
 * may prepend statements that must run first, e.g. an ownership hand-over).
 */
export function eraseUserStatements(
  db: D1Database,
  user: Pick<UserRow, 'id' | 'email'>,
  ticketIds: readonly string[],
): D1PreparedStatement[] {
  return [
    stmt(db, 'DELETE FROM auth_tokens WHERE email = ?', user.email),
    stmt(db, 'UPDATE qr_codes SET created_by = NULL WHERE created_by = ?', user.id),
    stmt(db, 'UPDATE invites SET invited_by = NULL WHERE invited_by = ?', user.id),
    ...ticketIds.flatMap((id) => [
      stmt(db, 'DELETE FROM ticket_messages WHERE ticket_id = ?', id),
      stmt(db, 'DELETE FROM tickets WHERE id = ?', id),
    ]),
    stmt(db, 'DELETE FROM sessions WHERE user_id = ?', user.id),
    stmt(db, 'DELETE FROM memberships WHERE user_id = ?', user.id),
    stmt(db, 'DELETE FROM users WHERE id = ?', user.id),
  ];
}
