/**
 * Daily cron (09:00 UTC, see wrangler.jsonc `triggers`). Every task is idempotent, bounded per run and isolated
 * (one failing task never stops the others); whatever a run leaves behind is picked up the next day.
 *
 *  0. Plan expiry & data retention (lib/expiry.ts): record / clear `orgs.expired_at`; the expiry emails to owners and
 *     admins ("plan ended", "deleted in 30 days", "deleted in 7 days" — they go out FIRST, with their own cap
 *     CRON_EXPIRY_EMAILS_PER_RUN, so trial reminders can never starve them; the backlog left over is logged); then the
 *     retention wipe of the workspaces whose last day kept is over (UTC), that are still without a plan and whose
 *     final warning was DELIVERED at least a day earlier — within a per-run D1 row-write budget (big workspaces are
 *     deleted over several runs), then R2 files, custom hostnames and the people who were only in them.
 *  1. Trial reminder to org OWNERS: "ends in N days" (trial ends within 2 days), own cap CRON_TRIAL_EMAILS_PER_RUN.
 *     Skipped for orgs with an admin plan override or a subscription that grants access. `orgs.trial_reminder_sent`
 *     (0 none · 1 sent) is claimed with a conditional UPDATE before sending and released again when sending fails, so
 *     it goes out once even if runs overlap. (The end of a trial is announced by the "plan ended" expiry email.)
 *  2. Purge codes in the trash for more than 30 days (+ their R2 files when nothing else references them); their
 *     short links are retired for good (retired_slugs).
 *  3. Purge expired sessions, magic-link tokens and invites (invites after a 7-day grace so the accept page can
 *     still say "expired"), and webhook ids older than 30 days.
 *  4. Roll finished days of raw scans up into scan_daily (lib/rollup.ts — what the dashboard reads for past days),
 *     then delete raw scans (and rollups) older than 13 months, oldest rowids first.
 *  5. Orphan sweep (protects the R2 free tier): walks the uploads under `o/` a few listing pages per run, resuming
 *     where the previous run stopped (`cron_state`), and deletes files older than 24 h that no code, template,
 *     or brand kit references (uploads made while a code is being created are safe for a day). Freed bytes
 *     are given back to each workspace's storage counter.
 *  6. Housekeeping for abuse limits: old daily counters (rate_daily), support-ticket screenshots older than
 *     TICKET_ATTACHMENT_RETENTION_DAYS and closed tickets older than CLOSED_TICKET_RETENTION_DAYS, and custom-domain
 *     claims whose ownership was never proven within PENDING_DOMAIN_TTL_DAYS (frees names squatted by someone else).
 *
 * Free-plan budget: a scheduled run gets ~50 subrequests (external fetches, D1 queries, R2 calls), so statements
 * are batched and the per-run caps below stay small.
 */
import { dayKey, fileKeysOf, PLAN_IDS, workspaceAppUrl, type QrTypeId } from '@qrforge/shared';
import { trialEndingEmail } from './emails/index';
import type { Env } from './env';
import { cloudflareConfigured, deleteCustomHostname } from './lib/cloudflare';
import { all, batch, changes, first, parseJson, run, stmt } from './lib/db';
import { sendEmail } from './lib/email';
import {
  expiryEmailsPerRun,
  intVar,
  recordExpiries,
  sendExpiryNotices,
  wipeExpiredOrgs,
  type EmailBudget,
} from './lib/expiry';
import { retireSlugsStatement } from './lib/orgs';
import { deleteSizedFiles, deleteUnreferencedFiles, findReferencedKeys, isOrgFileKey, orgIdOfKey } from './lib/storage';
import { purgeOldRollups, rollupScans } from './lib/rollup';
import { DAY } from './lib/time';
import { DOMAIN_CLAIM_DAYS, TRASH_RETENTION_DAYS as SHARED_TRASH_RETENTION_DAYS } from '@qrforge/shared/api';

// ───────────────────────── tunables ─────────────────────────

/** "Trial ends soon" goes out when the trial ends within this many days. */
export const TRIAL_REMINDER_DAYS = 2;
/**
 * "Trial ends soon" reminders per run unless CRON_TRIAL_EMAILS_PER_RUN says otherwise. Each email is one external
 * subrequest (Workers Free allows 50 per invocation; Resend's free tier is 100/day). The expiry emails have their own
 * cap (DEFAULT_EXPIRY_EMAILS_PER_RUN = 15 in lib/expiry.ts) and go first. Whatever does not fit goes out the next day.
 */
export const DEFAULT_TRIAL_EMAILS_PER_RUN = 10;

/** Trial reminders the cron may send per run (CRON_TRIAL_EMAILS_PER_RUN, default 10). */
export function trialEmailsPerRun(env: Pick<Env, 'CRON_TRIAL_EMAILS_PER_RUN'>): number {
  return intVar(env.CRON_TRIAL_EMAILS_PER_RUN, DEFAULT_TRIAL_EMAILS_PER_RUN, 1000);
}
/** Trashed codes are purged after this many days (the same number the app tells users). */
export const TRASH_RETENTION_DAYS = SHARED_TRASH_RETENTION_DAYS;
/** Trashed codes purged per run. */
export const PURGE_CODES_PER_RUN = 100;
export const INVITE_GRACE_DAYS = 7;
export const WEBHOOK_EVENT_RETENTION_DAYS = 30;
export const SCAN_RETENTION_MONTHS = 13;
/** Rows per scans DELETE (the oldest rowids, so each statement reads at most this many rows). */
export const SCAN_DELETE_CHUNK = 5_000;
/** Daily counters (rate_daily) are kept this many days. */
export const RATE_DAILY_RETENTION_DAYS = 2;
/** Support-ticket screenshots are deleted from R2 after this many days (the ticket itself stays). */
export const TICKET_ATTACHMENT_RETENTION_DAYS = 180;
/** Closed tickets (with their thread) are deleted after this many days. */
export const CLOSED_TICKET_RETENTION_DAYS = 365;
/** Tickets handled per run by each clean-up step. */
export const TICKET_PURGE_PER_RUN = 100;
/** Custom-domain claims never verified (no TXT proof) are released after this many days. */
export const PENDING_DOMAIN_TTL_DAYS = DOMAIN_CLAIM_DAYS;
/** Unverified domain claims released per run (each may need one Cloudflare API call). */
export const DOMAIN_EXPIRE_PER_RUN = 10;
/** D1 statements the scan purge may use per run (≈ 50k rows; D1 free tier allows 100k rows written per day). */
export const SCAN_PURGE_MAX_QUERIES = 10;
/** Uploads younger than this are never treated as orphans (a code may still be in the making). */
export const ORPHAN_MIN_AGE_MS = DAY;
/** R2 listing pages (≤ 1,000 objects each) the orphan sweep reads per run. */
export const ORPHAN_LIST_PAGES_PER_RUN = 5;
/** Files the orphan sweep checks against the database per run (one D1 statement each, in one batch). */
export const ORPHAN_MAX_CHECKS_PER_RUN = 500;
/** cron_state key: the last R2 key the orphan sweep looked at ('' = start from the beginning). */
export const ORPHAN_SWEEP_STATE_KEY = 'orphan_sweep_after';

const D1_MAX_PARAMS = 90;

export interface CronSummary {
  /** Workspaces whose expiry was recorded (newly without a plan) / cleared (plan back). */
  expiryRecorded: number;
  expiryCleared: number;
  /** Expiry emails delivered: "plan ended", "deleted in 30 days", "deleted in 7 days". */
  planEndedSent: number;
  deletionWarningSent: number;
  deletionFinalSent: number;
  /** Workspaces still due an expiry email after this run (logged as an ALERT when > 0). */
  expiryNoticeBacklog: number;
  /** Expiry-email claims of an earlier run that died, released by this one. */
  expiryClaimsReleased: number;
  /**
   * Retention wipe: workspaces deleted completely, workspaces partly deleted (continued next run), estimated D1 row
   * writes used, accounts erased, R2 objects deleted, candidates left for later, clean-ups queued.
   */
  orgsWiped: number;
  wipeInProgress: number;
  wipeRowWrites: number;
  usersWiped: number;
  wipeFilesDeleted: number;
  wipeSkipped: number;
  wipePending: number;
  trialEndingSent: number;
  /** Failed sends (trial reminder + expiry emails); their claims are released for the next run. */
  emailFailures: number;
  codesPurged: number;
  filesDeleted: number;
  sessionsDeleted: number;
  authTokensDeleted: number;
  invitesDeleted: number;
  webhookEventsDeleted: number;
  scansDeleted: number;
  /** Raw scans aggregated into scan_daily, and old rollup rows deleted. */
  scansRolledUp: number;
  rollupsDeleted: number;
  rateCountersDeleted: number;
  ticketAttachmentsDeleted: number;
  ticketsDeleted: number;
  domainsExpired: number;
  /** Orphan sweep: files looked at, files deleted, bytes freed. */
  orphansChecked: number;
  orphansDeleted: number;
  orphanBytesFreed: number;
  /** Names of tasks that threw (details are logged). */
  errors: string[];
}

export async function runCron(env: Env, scheduledTime: number = Date.now()): Promise<CronSummary> {
  const now = scheduledTime;
  const summary: CronSummary = {
    expiryRecorded: 0,
    expiryCleared: 0,
    planEndedSent: 0,
    deletionWarningSent: 0,
    deletionFinalSent: 0,
    expiryNoticeBacklog: 0,
    expiryClaimsReleased: 0,
    orgsWiped: 0,
    wipeInProgress: 0,
    wipeRowWrites: 0,
    usersWiped: 0,
    wipeFilesDeleted: 0,
    wipeSkipped: 0,
    wipePending: 0,
    trialEndingSent: 0,
    emailFailures: 0,
    codesPurged: 0,
    filesDeleted: 0,
    sessionsDeleted: 0,
    authTokensDeleted: 0,
    invitesDeleted: 0,
    webhookEventsDeleted: 0,
    scansDeleted: 0,
    scansRolledUp: 0,
    rollupsDeleted: 0,
    rateCountersDeleted: 0,
    ticketAttachmentsDeleted: 0,
    ticketsDeleted: 0,
    domainsExpired: 0,
    orphansChecked: 0,
    orphansDeleted: 0,
    orphanBytesFreed: 0,
    errors: [],
  };

  const task = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      summary.errors.push(name);
      console.error(`[cron] ${name} failed`, err);
    }
  };

  await task('recordExpiries', async () => {
    const r = await recordExpiries(env, now);
    summary.expiryRecorded = r.recorded;
    summary.expiryCleared = r.cleared;
  });
  // The expiry emails first, with their own cap: the retention wipe waits for them (the final warning must have been
  // delivered a day before), so they must never be starved by the trial reminders.
  await task('expiryNotices', async () => {
    const r = await sendExpiryNotices(env, now, { left: expiryEmailsPerRun(env) });
    summary.planEndedSent = r.ended;
    summary.deletionWarningSent = r.warning;
    summary.deletionFinalSent = r.final;
    summary.expiryNoticeBacklog = r.backlog;
    summary.expiryClaimsReleased = r.released;
    summary.emailFailures += r.failures;
  });
  await task('trialReminders', async () => {
    const r = await sendTrialReminders(env, now, { left: trialEmailsPerRun(env) });
    summary.trialEndingSent = r.ending;
    summary.emailFailures += r.failures;
  });
  await task('wipeExpired', async () => {
    const r = await wipeExpiredOrgs(env, now);
    summary.orgsWiped = r.orgs;
    summary.wipeInProgress = r.inProgress;
    summary.wipeRowWrites = r.rowWrites;
    summary.usersWiped = r.users;
    summary.wipeFilesDeleted = r.files;
    summary.wipeSkipped = r.skipped;
    summary.wipePending = r.pending;
  });
  await task('purgeTrash', async () => {
    const r = await purgeTrashedCodes(env, now);
    summary.codesPurged = r.codes;
    summary.filesDeleted = r.files;
  });
  await task('purgeExpired', async () => {
    const r = await purgeExpiredRows(env, now);
    summary.sessionsDeleted = r.sessions;
    summary.authTokensDeleted = r.authTokens;
    summary.invitesDeleted = r.invites;
    summary.webhookEventsDeleted = r.webhookEvents;
  });
  // Roll up BEFORE the retention purge, so no scan is deleted before it is counted in scan_daily.
  await task('rollupScans', async () => {
    summary.scansRolledUp = (await rollupScans(env, now)).scans;
  });
  await task('purgeScans', async () => {
    summary.scansDeleted = await purgeOldScans(env.DB, scanRetentionCutoff(now));
  });
  await task('purgeRollups', async () => {
    summary.rollupsDeleted = await purgeOldRollups(env.DB, Math.floor(scanRetentionCutoff(now) / DAY));
  });
  await task('purgeCounters', async () => {
    summary.rateCountersDeleted = changes(
      await run(env.DB, 'DELETE FROM rate_daily WHERE day < ?', dayKey(now - RATE_DAILY_RETENTION_DAYS * DAY)),
    );
  });
  await task('purgeTickets', async () => {
    const r = await purgeOldTickets(env, now);
    summary.ticketAttachmentsDeleted = r.attachments;
    summary.ticketsDeleted = r.tickets;
  });
  await task('expireDomainClaims', async () => {
    summary.domainsExpired = await expireUnverifiedDomains(env, now);
  });
  await task('orphanSweep', async () => {
    const r = await sweepOrphanFiles(env, now);
    summary.orphansChecked = r.checked;
    summary.orphansDeleted = r.deleted;
    summary.orphanBytesFreed = r.bytes;
  });

  console.log(
    `[cron] ${new Date(now).toISOString()} expiryRecorded=${summary.expiryRecorded} expiryCleared=${summary.expiryCleared}` +
      ` planEnded=${summary.planEndedSent} deletionWarning=${summary.deletionWarningSent} deletionFinal=${summary.deletionFinalSent}` +
      ` expiryBacklog=${summary.expiryNoticeBacklog} expiryClaimsReleased=${summary.expiryClaimsReleased}` +
      ` orgsWiped=${summary.orgsWiped} wipeInProgress=${summary.wipeInProgress} wipeRowWrites=${summary.wipeRowWrites}` +
      ` usersWiped=${summary.usersWiped} wipeFiles=${summary.wipeFilesDeleted}` +
      ` wipeSkipped=${summary.wipeSkipped} wipePending=${summary.wipePending} trialEnding=${summary.trialEndingSent}` +
      ` emailFailures=${summary.emailFailures} codesPurged=${summary.codesPurged} filesDeleted=${summary.filesDeleted}` +
      ` sessions=${summary.sessionsDeleted} authTokens=${summary.authTokensDeleted} invites=${summary.invitesDeleted}` +
      ` webhookEvents=${summary.webhookEventsDeleted} scans=${summary.scansDeleted} rolledUp=${summary.scansRolledUp}` +
      ` rollupsDeleted=${summary.rollupsDeleted} counters=${summary.rateCountersDeleted}` +
      ` ticketFiles=${summary.ticketAttachmentsDeleted} tickets=${summary.ticketsDeleted} domainsExpired=${summary.domainsExpired}` +
      ` orphansChecked=${summary.orphansChecked} orphansDeleted=${summary.orphansDeleted} orphanBytes=${summary.orphanBytesFreed}` +
      (summary.errors.length ? ` errors=${summary.errors.join(',')}` : ''),
  );
  return summary;
}

// ───────────────────────── 1. trial reminder ─────────────────────────

const PLAN_IDS_SQL = PLAN_IDS.map((p) => `'${p}'`).join(', ');

/** Orgs whose effective plan is still the trial / none (mirrors getEffectivePlan: override → subscription). */
const TRIAL_ONLY_SQL = `
  (o.plan_override IS NULL OR o.plan_override NOT IN (${PLAN_IDS_SQL}))
  AND NOT EXISTS (
    SELECT 1 FROM subscriptions s
     WHERE s.org_id = o.id
       AND (s.status IN ('active', 'trialing', 'past_due') OR (s.status = 'canceled' AND s.current_period_end > ?1))
  )`;

interface TrialOrg {
  id: string;
  name: string;
  trial_ends_at: number;
  trial_reminder_sent: number;
}

/** "Your trial ends in N days" (the end itself is announced by the expiry email "Your plan has ended"). */
async function sendTrialReminders(
  env: Env,
  now: number,
  budget: EmailBudget,
): Promise<{ ending: number; failures: number }> {
  if (budget.left <= 0) return { ending: 0, failures: 0 };
  const jobs = (
    await all<TrialOrg>(
      env.DB,
      `SELECT o.id, o.name, o.trial_ends_at, o.trial_reminder_sent FROM orgs o
        WHERE o.trial_reminder_sent = 0 AND o.trial_ends_at > ?1 AND o.trial_ends_at <= ?2 AND ${TRIAL_ONLY_SQL}
        ORDER BY o.trial_ends_at ASC LIMIT ?3`,
      now,
      now + TRIAL_REMINDER_DAYS * DAY,
      budget.left,
    )
  ).map((org) => ({ org }));
  if (jobs.length === 0) return { ending: 0, failures: 0 };

  // Owners only (one query per ≤ 90 orgs).
  const owners = new Map<string, string[]>();
  const orgIds = [...new Set(jobs.map((j) => j.org.id))];
  for (let i = 0; i < orgIds.length; i += D1_MAX_PARAMS) {
    const chunk = orgIds.slice(i, i + D1_MAX_PARAMS);
    const rows = await all<{ org_id: string; email: string }>(
      env.DB,
      `SELECT m.org_id, u.email FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.role = 'owner' AND m.org_id IN (${chunk.map(() => '?').join(', ')})
        ORDER BY m.created_at ASC`,
      ...chunk,
    );
    for (const r of rows) owners.set(r.org_id, [...(owners.get(r.org_id) ?? []), r.email]);
  }

  // Claim every reminder in one batch; only claims that changed a row are ours to send.
  const claims = await batch(
    env.DB,
    jobs.map((j) =>
      stmt(env.DB, 'UPDATE orgs SET trial_reminder_sent = 1 WHERE id = ? AND trial_reminder_sent = ?', j.org.id, j.org.trial_reminder_sent),
    ),
  );

  let ending = 0;
  const failed: typeof jobs = [];
  for (let i = 0; i < jobs.length; i++) {
    if (changes(claims[i]) === 0) continue; // someone else sent it (or state changed) — skip
    const { org } = jobs[i];
    const to = owners.get(org.id) ?? [];
    if (to.length === 0) continue; // nobody to tell; stays marked so we don't retry daily
    budget.left--;
    const content = trialEndingEmail({
      orgName: org.name,
      daysLeft: Math.max(1, Math.ceil((org.trial_ends_at - now) / DAY)),
      // Opens Billing in THIS workspace (the app switches to it), not whichever one was used last.
      billingUrl: workspaceAppUrl(env.APP_URL, '/billing', org.id),
    });
    try {
      const res = await sendEmail(env, {
        to,
        ...content,
        tags: [{ name: 'category', value: 'trial_ending' }],
        // Resend drops a repeat with the same key within 24 h (belt and braces on top of the DB claim).
        idempotencyKey: `trial-ending-${org.id}`,
      });
      if (!res.ok) throw new Error(res.error ?? 'send failed');
      ending++;
    } catch (err) {
      console.error(`[cron] trial ending email for org ${org.id} failed`, err);
      failed.push(jobs[i]);
    }
  }
  // Release failed claims so the next run retries them.
  if (failed.length) {
    await batch(
      env.DB,
      failed.map((j) =>
        stmt(
          env.DB,
          'UPDATE orgs SET trial_reminder_sent = ? WHERE id = ? AND trial_reminder_sent = 1',
          j.org.trial_reminder_sent,
          j.org.id,
        ),
      ),
    );
  }
  return { ending, failures: failed.length };
}

// ───────────────────────── 2. trash purge ─────────────────────────

interface TrashedCode {
  id: string;
  org_id: string;
  type: string;
  content: string;
  design: string;
}

/** R2 keys referenced by a code (content files + design logo), restricted to the code's org prefix. */
export function codeFileKeys(code: Pick<TrashedCode, 'org_id' | 'type' | 'content' | 'design'>): string[] {
  const keys = fileKeysOf(code.type as QrTypeId, parseJson<unknown>(code.content, {}));
  const design = parseJson<{ logo?: { key?: unknown } | null }>(code.design, {});
  if (typeof design.logo?.key === 'string') keys.push(design.logo.key);
  return [...new Set(keys.filter((k) => isOrgFileKey(k, code.org_id)))];
}

/**
 * Permanently deletes codes trashed more than 30 days ago (their feedback goes with them; raw scans stay until the
 * 13-month retention removes them so org totals don't jump; their slugs are retired for good). R2 files are deleted
 * best effort, and only when no
 * other code, saved design, or brand kit still references the key (duplicated codes share files); their
 * bytes go back to the org's storage counter.
 *
 * The scan cache is not touched: a trashed code already resolves as "not found" and its trash action invalidated
 * the cache 30+ days ago (entries live 60 s), so the purge changes nothing a scanner can see.
 */
async function purgeTrashedCodes(env: Env, now: number): Promise<{ codes: number; files: number }> {
  const cutoff = now - TRASH_RETENTION_DAYS * DAY;
  const codes = await all<TrashedCode>(
    env.DB,
    `SELECT id, org_id, type, content, design FROM qr_codes
      WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at ASC LIMIT ?`,
    cutoff,
    PURGE_CODES_PER_RUN,
  );
  if (codes.length === 0) return { codes: 0, files: 0 };

  const statements: D1PreparedStatement[] = [];
  const deletes: number[] = [];
  for (let i = 0; i < codes.length; i += D1_MAX_PARAMS) {
    const ids = codes.slice(i, i + D1_MAX_PARAMS).map((c) => c.id);
    const marks = ids.map(() => '?').join(', ');
    // Re-check the trash condition everywhere so a code restored meanwhile survives.
    const trashed = `id IN (${marks}) AND deleted_at IS NOT NULL AND deleted_at < ?`;
    statements.push(stmt(env.DB, `DELETE FROM feedback WHERE code_id IN (${marks})`, ...ids));
    // Its short link stays taken forever (nobody can take over the printed codes).
    statements.push(retireSlugsStatement(env.DB, trashed, [...ids, cutoff], now));
    deletes.push(statements.length);
    statements.push(stmt(env.DB, `DELETE FROM qr_codes WHERE ${trashed}`, ...ids, cutoff));
  }
  const results = await batch(env.DB, statements);
  const purged = deletes.reduce((n, i) => n + changes(results[i]), 0);

  // Candidate files per org → deleted when nothing references them any more (lib/storage).
  const byOrg = new Map<string, string[]>();
  for (const code of codes) byOrg.set(code.org_id, [...(byOrg.get(code.org_id) ?? []), ...codeFileKeys(code)]);
  let files = 0;
  for (const [orgId, keys] of byOrg) files += (await deleteUnreferencedFiles(env, orgId, keys)).files;
  return { codes: purged, files };
}

// ───────────────────────── 3. expired rows ─────────────────────────

async function purgeExpiredRows(
  env: Env,
  now: number,
): Promise<{ sessions: number; authTokens: number; invites: number; webhookEvents: number }> {
  const [sessions, tokens, invites, events] = await batch(env.DB, [
    stmt(env.DB, 'DELETE FROM sessions WHERE expires_at < ?', now),
    stmt(env.DB, 'DELETE FROM auth_tokens WHERE expires_at < ?', now),
    stmt(env.DB, 'DELETE FROM invites WHERE expires_at < ?', now - INVITE_GRACE_DAYS * DAY),
    stmt(env.DB, 'DELETE FROM webhook_events WHERE received_at < ?', now - WEBHOOK_EVENT_RETENTION_DAYS * DAY),
  ]);
  return {
    sessions: changes(sessions),
    authTokens: changes(tokens),
    invites: changes(invites),
    webhookEvents: changes(events),
  };
}

// ───────────────────────── 4. scan retention ─────────────────────────

/** Start of the UTC day 13 calendar months before `now`. */
export function scanRetentionCutoff(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - SCAN_RETENTION_MONTHS, d.getUTCDate());
}

/**
 * Deletes scans with `ts < cutoff`, walking the OLDEST rowids (scan ids grow with time — migration 0003 — so no ts
 * index is needed, which saves a row write on every recorded scan): each statement looks at the next
 * SCAN_DELETE_CHUNK oldest rows and deletes the expired ones; a chunk that was not entirely expired means the old
 * rows are gone. At most SCAN_PURGE_MAX_QUERIES statements per run; the rest waits for the next run.
 */
export async function purgeOldScans(db: D1Database, cutoff: number): Promise<number> {
  let deleted = 0;
  for (let q = 0; q < SCAN_PURGE_MAX_QUERIES; q++) {
    const n = changes(
      await run(
        db,
        'DELETE FROM scans WHERE id IN (SELECT id FROM scans ORDER BY id LIMIT ?2) AND ts < ?1',
        cutoff,
        SCAN_DELETE_CHUNK,
      ),
    );
    deleted += n;
    if (n < SCAN_DELETE_CHUNK) break;
  }
  return deleted;
}

// ───────────────────────── 5. orphan sweep ─────────────────────────

/**
 * One bounded slice of the orphan sweep (see the module comment). Lists up to ORPHAN_LIST_PAGES_PER_RUN pages of
 * `o/` starting after the key saved by the previous run, checks at most ORPHAN_MAX_CHECKS_PER_RUN files older than
 * ORPHAN_MIN_AGE_MS against the database in one batch, deletes the unreferenced ones and saves where it stopped
 * (back to the start once the whole bucket was walked).
 */
export async function sweepOrphanFiles(
  env: Env,
  now: number,
): Promise<{ checked: number; deleted: number; bytes: number; finished: boolean }> {
  const db = env.DB;
  const state = await first<{ value: string | null }>(
    db,
    'SELECT value FROM cron_state WHERE key = ?',
    ORPHAN_SWEEP_STATE_KEY,
  );
  let startAfter = state?.value || undefined;
  const candidates: { key: string; orgId: string; size: number }[] = [];
  let finished = false;

  pages: for (let page = 0; page < ORPHAN_LIST_PAGES_PER_RUN; page++) {
    const listing = await env.FILES.list({ prefix: 'o/', startAfter, limit: 1000 });
    for (const obj of listing.objects) {
      startAfter = obj.key;
      const orgId = orgIdOfKey(obj.key);
      // Only well-formed upload keys, and only once they are old enough.
      if (!orgId || !isOrgFileKey(obj.key, orgId) || obj.uploaded.getTime() > now - ORPHAN_MIN_AGE_MS) continue;
      candidates.push({ key: obj.key, orgId, size: obj.size });
      if (candidates.length >= ORPHAN_MAX_CHECKS_PER_RUN) break pages;
    }
    if (!listing.truncated) {
      // Reached the end of the bucket (breaking out mid-page above skips this: the next run resumes there).
      finished = true;
      break;
    }
  }

  let deleted = 0;
  let bytes = 0;
  if (candidates.length) {
    const used = await findReferencedKeys(db, candidates);
    const orphans = candidates.filter((c) => !used.has(c.key));
    if (orphans.length) {
      const r = await deleteSizedFiles(env, orphans);
      deleted = r.files;
      bytes = r.bytes;
    }
  }

  await run(
    db,
    `INSERT INTO cron_state (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ORPHAN_SWEEP_STATE_KEY,
    finished ? '' : (startAfter ?? ''),
    now,
  );
  return { checked: candidates.length, deleted, bytes, finished };
}

// ───────────────────────── 6. tickets & domain claims ─────────────────────────

/**
 * Support data does not grow forever: screenshots (R2 `t/…`) of tickets older than TICKET_ATTACHMENT_RETENTION_DAYS
 * are deleted (the ticket keeps its text), and closed tickets older than CLOSED_TICKET_RETENTION_DAYS are deleted with
 * their thread. Both steps are bounded per run and use idx_tickets_status (status, created_at).
 */
export async function purgeOldTickets(
  env: Pick<Env, 'DB' | 'FILES'>,
  now: number,
): Promise<{ attachments: number; tickets: number }> {
  const db = env.DB;
  const withFiles = await all<{ id: string; attachment_key: string }>(
    db,
    `SELECT id, attachment_key FROM tickets
      WHERE status IN ('open', 'pending', 'closed') AND created_at < ? AND attachment_key IS NOT NULL
      LIMIT ?`,
    now - TICKET_ATTACHMENT_RETENTION_DAYS * DAY,
    TICKET_PURGE_PER_RUN,
  );
  const closed = await all<{ id: string; attachment_key: string | null }>(
    db,
    `SELECT id, attachment_key FROM tickets WHERE status = 'closed' AND created_at < ? LIMIT ?`,
    now - CLOSED_TICKET_RETENTION_DAYS * DAY,
    TICKET_PURGE_PER_RUN,
  );
  const keys = [
    ...new Set([...withFiles, ...closed].map((t) => t.attachment_key).filter((k): k is string => !!k)),
  ].filter((k) => k.startsWith('t/'));
  for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));

  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < withFiles.length; i += D1_MAX_PARAMS) {
    const ids = withFiles.slice(i, i + D1_MAX_PARAMS).map((t) => t.id);
    statements.push(
      stmt(db, `UPDATE tickets SET attachment_key = NULL WHERE id IN (${ids.map(() => '?').join(', ')})`, ...ids),
    );
  }
  const deleteFrom = statements.length;
  for (let i = 0; i < closed.length; i += D1_MAX_PARAMS) {
    const ids = closed.slice(i, i + D1_MAX_PARAMS).map((t) => t.id);
    const marks = ids.map(() => '?').join(', ');
    statements.push(stmt(db, `DELETE FROM ticket_messages WHERE ticket_id IN (${marks})`, ...ids));
    statements.push(stmt(db, `DELETE FROM tickets WHERE id IN (${marks}) AND status = 'closed'`, ...ids));
  }
  const results = await batch(db, statements);
  const tickets = results
    .slice(deleteFrom)
    .filter((_, i) => i % 2 === 1)
    .reduce((n, r) => n + changes(r), 0);
  return { attachments: keys.length, tickets };
}

/**
 * Releases custom-domain claims whose ownership TXT record never showed up within PENDING_DOMAIN_TTL_DAYS (otherwise
 * anyone could squat a customer's hostname with a pending claim). Their Cloudflare hostname goes too.
 */
export async function expireUnverifiedDomains(env: Env, now: number): Promise<number> {
  const stale = await all<{ id: string; cf_custom_hostname_id: string | null }>(
    env.DB,
    `SELECT id, cf_custom_hostname_id FROM domains
      WHERE verified_at IS NULL AND status <> 'active' AND created_at < ? ORDER BY created_at LIMIT ?`,
    now - PENDING_DOMAIN_TTL_DAYS * DAY,
    DOMAIN_EXPIRE_PER_RUN,
  );
  let expired = 0;
  for (const d of stale) {
    if (d.cf_custom_hostname_id && cloudflareConfigured(env)) {
      try {
        await deleteCustomHostname(env, d.cf_custom_hostname_id);
      } catch (err) {
        console.error('[cron] could not delete the Cloudflare hostname of an expired domain claim', d.id, err);
        continue; // keep the row: the next run retries
      }
    }
    const res = await batch(env.DB, [
      stmt(env.DB, 'UPDATE qr_codes SET domain_id = NULL WHERE domain_id = ?', d.id),
      stmt(env.DB, 'DELETE FROM domains WHERE id = ? AND verified_at IS NULL', d.id),
    ]);
    expired += changes(res[1]);
  }
  return expired;
}
