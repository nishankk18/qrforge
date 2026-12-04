/**
 * Plan expiry & data retention (product rules of 2026-09-27, hardened after the review of 2026-09-28). Run by the daily
 * cron (src/cron.ts); the Polar webhook and admin plan changes keep `orgs.expired_at` in sync as soon as access comes
 * back.
 *
 * A workspace is EXPIRED when its effective plan is 'none': the trial ended without paying, or its subscription ended
 * (canceled after the paid period, revoked, unpaid). An admin plan override, or a subscription that is active,
 * trialing, past_due or canceled but still inside its paid period, is not expired. Then everything stops: dynamic codes
 * show the expired page (routes/scan.ts), files are not served (routes/files.ts) and the dashboard API is locked
 * (lib/context.ts requireOrg → 402 plan_expired).
 *
 * Dates are UTC calendar days. The data is kept until the END of its "last day kept" (dataKeptUntilDay, shared): the
 * UTC day on which DATA_RETENTION_AFTER_EXPIRY_DAYS after `expired_at` run out, or a later day already promised in a
 * deletion email (`orgs.data_kept_until`, never lowered). Nothing is deleted before that whole day is over.
 *
 *  1. recordExpiries — `orgs.expired_at` is set for workspaces newly seen without a plan (expiryToRecord: the trial end
 *     or the last period end, backdated at most EXPIRY_BACKDATE_LIMIT_DAYS — then recorded as an estimate,
 *     `expired_at_exact` = 0) and cleared, with everything sent / promised for it, for workspaces whose access came back.
 *  2. sendExpiryNotices — owners and admins get "your plan has ended" (stage 1), "deleted in 30 days" (2) and "deleted
 *     in 7 days" (3), 30 and 7 days before the last day kept, each once per expiry. Claim ≠ delivery: an email is
 *     first claimed (`expiry_notice_claimed_at`, together with the date it states → `data_kept_until`), then sent, and
 *     only a real delivery raises `expiry_notice` (and, for the final one, sets `final_notice_sent_at`). A failed send
 *     releases the claim; a claim older than NOTICE_CLAIM_STALE_MS (a run that died) is released by the next run. In
 *     production a missing RESEND_API_KEY means nothing can be delivered: nothing is claimed and staff are alerted. A
 *     late final warning promises at least DATA_DELETION_FINAL_WARNING_DAYS full days. Own cap per run
 *     (CRON_EXPIRY_EMAILS_PER_RUN); what is left over is logged as a backlog.
 *  3. wipeExpiredOrgs — a workspace that passes wipeGuard (last day kept is over, still no plan / override /
 *     access-granting subscription, final warning delivered at least a day ago, no checkout or billing portal opened
 *     in the last 24 hours) is deleted — people who were only in that workspace go with it:
 *       a. each renewing Polar subscription (e.g. `unpaid`) is re-read at Polar first — if Polar says it grants access
 *          again (paid a minute ago in the portal, webhook not in yet) the workspace is left alone — then revoked
 *          (failure → skipped, retried next run);
 *       b. its rows, inside a per-run D1 row-write budget (WIPE_ROW_WRITES_PER_RUN): the big tables (raw scans, daily
 *          rollups, feedback, usage counters) in bounded chunks over as many runs as needed — every chunk re-checks
 *          the guard inside its batch, the workspace stays locked meanwhile and a renewal stops the deletion — then
 *          the rest (codes, whose slugs are retired for good, folders, templates, domains, subscriptions, invites,
 *          memberships, the org) in ONE guarded D1 batch (all or nothing);
 *       c. then the clean-up outside D1: Cloudflare custom hostnames, R2 files (`o/<orgId>/`, `q/<orgId>/`), and the
 *          people who were only in that workspace (not staff) with their sessions, tokens, tickets and screenshots
 *          (ticketsOfUser). That work is queued in `cron_state` (WIPE_CLEANUP_STATE_KEY) just before the final batch
 *          and retried by later runs until done; an entry whose workspace still exists (the batch never committed) is
 *          dropped without touching anything.
 *     Bounded per run (WIPE_ORGS_PER_RUN workspaces, WIPE_EXTERNAL_CALLS_PER_RUN Polar/Cloudflare calls, the row-write
 *     budget), safe to re-run. Scan and plan caches are not touched: a wiped workspace already resolved to the expired
 *     page (plan 'none'), and an unknown workspace resolves to 'none' too; cached code rows turn into "not found"
 *     within 60 s.
 */
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  DATA_DELETION_FINAL_WARNING_DAYS,
  DATA_DELETION_WARNING_DAYS,
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  PLAN_IDS,
  dataKeptUntilDay,
  startOfUtcDay,
  subscriptionGrantsAccess,
  workspaceAppUrl,
} from '@qrforge/shared';
import { dataDeletionWarningEmail, planEndedEmail } from '../emails/expiry';
import type { Env } from '../env';
import { cloudflareConfigured, deleteCustomHostname } from './cloudflare';
import {
  expiryToRecord,
  getOrgPlan,
  isAdminUser,
  orgPlanInput,
  resolvePlan,
  subscriptionPlanInput,
} from './context';
import {
  all,
  batch,
  changes,
  count,
  first,
  parseJson,
  run,
  stmt,
  type OrgRow,
  type SubscriptionRow,
  type UserRow,
} from './db';
import { sendEmail } from './email';
import {
  RENEWING_STATUSES,
  bulkDeletionChunk,
  bulkWriteCost,
  eraseUserStatements,
  finalWriteCost,
  orgCustomHostnames,
  orgDeletionStatements,
  orgSize,
  purgeOrgFiles,
  ticketsOfUser,
  type OrgDeletionGuard,
} from './orgs';
import { PolarApiError, getSubscription, polarConfigured, revokeSubscription } from './polar';
import { DAY, HOUR } from './time';

// ───────────────────────── tunables ─────────────────────────

/** `orgs.expiry_notice`: the last expiry email DELIVERED for the current expiry. */
export const EXPIRY_NOTICE = { NONE: 0, ENDED: 1, WARNING: 2, FINAL: 3 } as const;
export type ExpiryNoticeStage = 1 | 2 | 3;

/** Newly expired workspaces recorded per run. */
export const RECORD_EXPIRY_PER_RUN = 500;
/** Expiry emails per cron run unless CRON_EXPIRY_EMAILS_PER_RUN says otherwise (each one is a Resend subrequest). */
export const DEFAULT_EXPIRY_EMAILS_PER_RUN = 15;
/** A claimed expiry email older than this belongs to a run that died: the next run releases the claim. */
export const NOTICE_CLAIM_STALE_MS = HOUR;
/** Workspaces handled by the wipe per run (each: a few D1 statements, R2 listing pages, maybe a Cloudflare / Polar call). */
export const WIPE_ORGS_PER_RUN = 10;
/**
 * Polar reads + revokes + Cloudflare hostname deletions per run. Workers Free allows 50 external subrequests per
 * invocation (Cache API calls included); the cron's emails and domain-claim expiry use the rest.
 */
export const WIPE_EXTERNAL_CALLS_PER_RUN = 10;
/**
 * D1 rows the wipe may write per run unless WIPE_ROW_WRITES_PER_RUN says otherwise (estimated, index entries included:
 * D1 counts each one as a row written). Workers Free stops EVERY query of the account for the rest of the UTC day
 * after 100k row writes, so the wipe keeps to a fifth of that; bigger workspaces take several runs.
 */
export const DEFAULT_WIPE_ROW_WRITES_PER_RUN = 20_000;
/** Rows one chunk statement of the wipe deletes at most. */
export const WIPE_CHUNK_MAX_ROWS = 5_000;
/** No wipe within this long after an owner or admin opened a Polar checkout or the billing portal. */
export const CHECKOUT_GRACE_MS = DAY;
/** The final warning must have been delivered at least this long before the wipe. */
export const FINAL_NOTICE_MIN_AGE_MS = DAY;
/** cron_state key: clean-up of wiped workspaces that still has to happen outside D1 (JSON WipeCleanup[]). */
export const WIPE_CLEANUP_STATE_KEY = 'wipe_cleanup';

const RETENTION_MS = DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY;
const D1_MAX_PARAMS = 90;

/** A positive whole number from an env var (e.g. "20000"), else `fallback`; never above `max`. */
export function intVar(value: string | undefined, fallback: number, max = 1_000_000_000): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback;
}

/** Expiry emails the cron may send per run (CRON_EXPIRY_EMAILS_PER_RUN, default 15). */
export function expiryEmailsPerRun(env: Pick<Env, 'CRON_EXPIRY_EMAILS_PER_RUN'>): number {
  return intVar(env.CRON_EXPIRY_EMAILS_PER_RUN, DEFAULT_EXPIRY_EMAILS_PER_RUN, 1000);
}

/** D1 row writes the wipe may use per run (WIPE_ROW_WRITES_PER_RUN, default 20000). */
export function wipeRowWritesPerRun(env: Pick<Env, 'WIPE_ROW_WRITES_PER_RUN'>): number {
  return intVar(env.WIPE_ROW_WRITES_PER_RUN, DEFAULT_WIPE_ROW_WRITES_PER_RUN);
}

// ───────────────────────── SQL mirrors of the plan rules ─────────────────────────

const PLAN_IDS_SQL = PLAN_IDS.map((p) => `'${p}'`).join(', ');
const GRANTING_STATUSES_SQL = ACTIVE_SUBSCRIPTION_STATUSES.map((s) => `'${s}'`).join(', ');

/**
 * SQL over the alias `o` (an orgs row) that is true exactly when getEffectivePlan(...).plan is 'none': no valid plan
 * override, no running trial, no subscription that grants access (subscriptionGrantsAccess). `now` is the placeholder
 * for the current time (e.g. '?1'; with plain '?' it appears twice, bind the time twice).
 */
export function noPlanSql(now: string): string {
  return `(o.plan_override IS NULL OR o.plan_override NOT IN (${PLAN_IDS_SQL}))
    AND (o.trial_ends_at IS NULL OR o.trial_ends_at <= ${now})
    AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.org_id = o.id
      AND (s.status IN (${GRANTING_STATUSES_SQL}) OR (s.status = 'canceled' AND s.current_period_end > ${now})))`;
}

/**
 * SQL over the alias `o`: the workspace's last day kept (dataKeptUntilDay: the UTC day its retention runs out, or a
 * later promised day in `data_kept_until`) lies before the UTC day starting at `dayStart` (a placeholder bound to a
 * 00:00 UTC time; used twice). With dayStart = today: its data may be deleted today.
 */
export function retentionOverSql(dayStart: string): string {
  return `(o.expired_at IS NOT NULL AND o.expired_at < (${dayStart} - ${RETENTION_MS})
    AND (o.data_kept_until IS NULL OR o.data_kept_until < ${dayStart}))`;
}

/**
 * What a workspace must still be for the wipe (plain '?' placeholders), checked by the candidate query and again by
 * every deleting statement inside its batch: its last day kept is over (UTC), the final warning was DELIVERED at least
 * FINAL_NOTICE_MIN_AGE_MS ago, nobody opened a checkout or the billing portal in the last CHECKOUT_GRACE_MS, NO plan
 * override at all, and without a plan (no trial, no access-granting subscription).
 */
export function wipeGuard(now: number): OrgDeletionGuard {
  const today = startOfUtcDay(now);
  return {
    sql: `${retentionOverSql('?')} AND o.expiry_notice >= ${EXPIRY_NOTICE.FINAL}
      AND o.final_notice_sent_at IS NOT NULL AND o.final_notice_sent_at <= ?
      AND (o.checkout_started_at IS NULL OR o.checkout_started_at <= ?)
      AND o.plan_override IS NULL AND ${noPlanSql('?')}`,
    params: [today, today, now - FINAL_NOTICE_MIN_AGE_MS, now - CHECKOUT_GRACE_MS, now, now],
  };
}

// ───────────────────────── keeping expired_at in sync ─────────────────────────

/** SET clause that forgets a recorded expiry and everything sent, claimed or promised for it. */
const RESET_EXPIRY = `expired_at = NULL, expired_at_exact = NULL, expiry_notice = 0, expiry_notice_claimed_at = NULL,
  final_notice_sent_at = NULL, data_kept_until = NULL`;
/** A recorded expiry, or anything sent, claimed or promised for one. */
const HAS_EXPIRY_STATE = `(expired_at IS NOT NULL OR expiry_notice <> 0 OR expiry_notice_claimed_at IS NOT NULL
  OR final_notice_sent_at IS NOT NULL OR data_kept_until IS NOT NULL)`;

function hasExpiryState(org: OrgRow): boolean {
  return (
    org.expired_at !== null ||
    !!org.expiry_notice ||
    (org.expiry_notice_claimed_at ?? null) !== null ||
    (org.final_notice_sent_at ?? null) !== null ||
    (org.data_kept_until ?? null) !== null
  );
}

/**
 * After a subscription, override or trial change: when the workspace has a plan again, forget its recorded expiry and
 * the expiry emails sent (and dates promised) for it — a later expiry starts fresh. Returns true when something was
 * cleared.
 */
export async function clearExpiryIfActive(
  env: Pick<Env, 'DB'>,
  orgId: string,
  now = Date.now(),
): Promise<boolean> {
  const loaded = await getOrgPlan(env.DB, orgId, now);
  if (!loaded || loaded.plan.plan === 'none') return false;
  if (!hasExpiryState(loaded.org)) return false;
  const res = await run(
    env.DB,
    `UPDATE orgs SET ${RESET_EXPIRY} WHERE id = ? AND ${HAS_EXPIRY_STATE}`,
    orgId,
  );
  return changes(res) > 0;
}

/**
 * After an admin plan change (override / trial end): access back → like clearExpiryIfActive; access taken away by this
 * very change (`hadPlan` before it) → the expiry is recorded as `now` (the real end: exact), never at an old trial or
 * period end, so the workspace gets its whole retention year and every warning.
 */
export async function syncExpiryAfterChange(
  env: Pick<Env, 'DB'>,
  orgId: string,
  hadPlan: boolean,
  now = Date.now(),
): Promise<void> {
  const loaded = await getOrgPlan(env.DB, orgId, now);
  if (!loaded) return;
  if (loaded.plan.plan !== 'none') {
    if (hasExpiryState(loaded.org)) await run(env.DB, `UPDATE orgs SET ${RESET_EXPIRY} WHERE id = ?`, orgId);
  } else if (hadPlan) {
    await run(
      env.DB,
      `UPDATE orgs SET expired_at = ?, expired_at_exact = 1, expiry_notice = 0, expiry_notice_claimed_at = NULL,
              final_notice_sent_at = NULL, data_kept_until = NULL
        WHERE id = ?`,
      now,
      orgId,
    );
  }
}

async function subscriptionsOf(db: D1Database, orgIds: string[]): Promise<Map<string, SubscriptionRow[]>> {
  const map = new Map<string, SubscriptionRow[]>();
  for (let i = 0; i < orgIds.length; i += D1_MAX_PARAMS) {
    const chunk = orgIds.slice(i, i + D1_MAX_PARAMS);
    const rows = await all<SubscriptionRow>(
      db,
      `SELECT * FROM subscriptions WHERE org_id IN (${chunk.map(() => '?').join(', ')})`,
      ...chunk,
    );
    for (const r of rows) map.set(r.org_id, [...(map.get(r.org_id) ?? []), r]);
  }
  return map;
}

/**
 * Cron step 1: clears `expired_at` (+ everything sent / promised for it) of workspaces that have a plan again (safety
 * net: webhooks and admin changes clear it at once), then records it for up to RECORD_EXPIRY_PER_RUN workspaces newly
 * seen without a plan. The value is expiryToRecord (lib/context.ts): the trial end or the last subscription period end
 * (exact), backdated at most EXPIRY_BACKDATE_LIMIT_DAYS (then an estimate) — the same date PlanInfo already showed.
 */
export async function recordExpiries(
  env: Pick<Env, 'DB'>,
  now: number,
): Promise<{ recorded: number; cleared: number }> {
  const db = env.DB;
  const cleared = changes(
    await run(
      db,
      `UPDATE orgs SET ${RESET_EXPIRY}
        WHERE id IN (SELECT o.id FROM orgs o WHERE o.expired_at IS NOT NULL AND NOT (${noPlanSql('?1')}))`,
      now,
    ),
  );

  const candidates = await all<OrgRow>(
    db,
    `SELECT o.* FROM orgs o WHERE o.expired_at IS NULL AND ${noPlanSql('?1')}
      ORDER BY o.trial_ends_at ASC, o.id ASC LIMIT ?2`,
    now,
    RECORD_EXPIRY_PER_RUN,
  );
  if (candidates.length === 0) return { recorded: 0, cleared };

  const subs = await subscriptionsOf(
    db,
    candidates.map((o) => o.id),
  );
  const updates: D1PreparedStatement[] = [];
  for (const org of candidates) {
    const orgSubs = (subs.get(org.id) ?? []).map(subscriptionPlanInput);
    // The SQL is a pre-filter; the shared rules decide.
    if (resolvePlan(org, orgSubs, now).plan !== 'none') continue;
    const expiry = expiryToRecord(orgPlanInput(org), orgSubs, now);
    updates.push(
      stmt(
        db,
        `UPDATE orgs SET expired_at = ?, expired_at_exact = ?, expiry_notice = 0, expiry_notice_claimed_at = NULL,
                final_notice_sent_at = NULL, data_kept_until = NULL
          WHERE id = ? AND expired_at IS NULL`,
        expiry.at,
        expiry.exact ? 1 : 0,
        org.id,
      ),
    );
  }
  const results = await batch(db, updates);
  return { recorded: results.reduce((n, r) => n + changes(r), 0), cleared };
}

// ───────────────────────── expiry emails ─────────────────────────

/** Emails the cron may still send in this run (the expiry emails and the trial reminder each have their own). */
export interface EmailBudget {
  left: number;
}

/**
 * The expiry email due for a workspace that expired at `expiredAt`: 1 plan ended · 2 deleted in 30 days · 3 in 7 days
 * — counted in UTC days before its last day kept (the 09:00 run of that day sends it).
 */
export function noticeStageFor(expiredAt: number, now: number): ExpiryNoticeStage {
  const lastDay = dataKeptUntilDay(expiredAt);
  if (now >= lastDay - DATA_DELETION_FINAL_WARNING_DAYS * DAY) return 3;
  if (now >= lastDay - DATA_DELETION_WARNING_DAYS * DAY) return 2;
  return 1;
}

/**
 * The last day kept that an expiry email of `stage` sent at `now` states (and promises): the workspace's last day kept,
 * but for the final warning never less than DATA_DELETION_FINAL_WARNING_DAYS full UTC days after today (a late one).
 */
export function promisedLastDay(
  org: Pick<OrgRow, 'data_kept_until'> & { expired_at: number },
  stage: ExpiryNoticeStage,
  now: number,
): number {
  const lastDay = dataKeptUntilDay(org.expired_at, org.data_kept_until);
  return stage === EXPIRY_NOTICE.FINAL
    ? Math.max(lastDay, startOfUtcDay(now) + DATA_DELETION_FINAL_WARNING_DAYS * DAY)
    : lastDay;
}

export interface ExpiryNoticeResult {
  /** Emails delivered per stage. */
  ended: number;
  warning: number;
  final: number;
  failures: number;
  /** Claims of an earlier run that died, released at the start of this one. */
  released: number;
  /** Workspaces still due an expiry email after this run (cap reached, failures, nothing deliverable). */
  backlog: number;
}

type DueOrg = Pick<OrgRow, 'id' | 'name' | 'expiry_notice' | 'expired_at_exact' | 'data_kept_until'> & {
  expired_at: number;
};

/** Owner and admin emails per workspace (owners first). */
async function managersOf(db: D1Database, orgIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  for (let i = 0; i < orgIds.length; i += D1_MAX_PARAMS) {
    const chunk = orgIds.slice(i, i + D1_MAX_PARAMS);
    const rows = await all<{ org_id: string; email: string }>(
      db,
      `SELECT m.org_id, u.email FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.role IN ('owner', 'admin') AND m.org_id IN (${chunk.map(() => '?').join(', ')})
        ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END, m.created_at ASC`,
      ...chunk,
    );
    for (const r of rows) map.set(r.org_id, [...(map.get(r.org_id) ?? []), r.email]);
  }
  return map;
}

/**
 * SQL over the alias `o`: an expiry email is due and not delivered yet (stage from noticeStageFor > expiry_notice).
 * ?1 = now, ?2 / ?3 = the expired_at bounds of stages 2 / 3 (dueNoticeParams).
 */
const DUE_NOTICE_SQL = `o.expired_at IS NOT NULL AND o.expiry_notice < ${EXPIRY_NOTICE.FINAL}
  AND (o.expiry_notice = 0 OR (o.expiry_notice = 1 AND o.expired_at < ?2) OR (o.expiry_notice = 2 AND o.expired_at < ?3))
  AND ${noPlanSql('?1')}`;

/** [now, stage-2 bound, stage-3 bound]: stage N is due once startOfUtcDay(expired_at + 365 d) - N days <= now. */
function dueNoticeParams(now: number): [number, number, number] {
  const today = startOfUtcDay(now);
  return [
    now,
    today + (DATA_DELETION_WARNING_DAYS + 1) * DAY - RETENTION_MS,
    today + (DATA_DELETION_FINAL_WARNING_DAYS + 1) * DAY - RETENTION_MS,
  ];
}

/** Expiry emails can reach people: Resend is configured, or this is local development (mail is only logged there). */
export function canDeliverExpiryNotices(env: Pick<Env, 'RESEND_API_KEY' | 'ENVIRONMENT'>): boolean {
  return !!env.RESEND_API_KEY || env.ENVIRONMENT === 'development';
}

/**
 * Cron step 2: the expiry emails that are due, one per workspace and run (the most urgent stage when several are due),
 * at most `budget.left`. See the module comment for claim ≠ delivery. Workspaces without owners or admins count as
 * told (nobody to warn). Logs an alert when due emails are left over (backlog) or cannot be delivered at all.
 */
export async function sendExpiryNotices(
  env: Env,
  now: number,
  budget: EmailBudget,
): Promise<ExpiryNoticeResult> {
  const result: ExpiryNoticeResult = { ended: 0, warning: 0, final: 0, failures: 0, released: 0, backlog: 0 };
  const db = env.DB;
  const dueParams = dueNoticeParams(now);
  const countDue = () => count(db, `SELECT COUNT(*) AS n FROM orgs o WHERE ${DUE_NOTICE_SQL}`, ...dueParams);

  // 0. Claims of a run that died between claiming and recording (the email may or may not have gone out: it is sent
  //    again rather than counted as delivered).
  result.released = changes(
    await run(
      db,
      `UPDATE orgs SET expiry_notice_claimed_at = NULL
        WHERE expiry_notice_claimed_at IS NOT NULL AND expiry_notice_claimed_at < ?`,
      now - NOTICE_CLAIM_STALE_MS,
    ),
  );
  if (result.released) {
    console.warn(
      `[cron] released ${result.released} expiry email claim(s) of an earlier run that did not finish`,
    );
  }

  if (!canDeliverExpiryNotices(env)) {
    result.backlog = await countDue();
    if (result.backlog) {
      console.error(
        `[cron] ALERT expiry notices cannot be delivered: RESEND_API_KEY is not set (ENVIRONMENT=${env.ENVIRONMENT}). ` +
          `${result.backlog} workspace(s) are waiting for one; none of them is deleted before its final warning is delivered.`,
      );
    }
    return result;
  }

  if (budget.left > 0) {
    const due = await all<DueOrg>(
      db,
      `SELECT o.id, o.name, o.expired_at, o.expired_at_exact, o.expiry_notice, o.data_kept_until FROM orgs o
        WHERE ${DUE_NOTICE_SQL} AND o.expiry_notice_claimed_at IS NULL
        ORDER BY o.expired_at ASC, o.id ASC LIMIT ?4`,
      ...dueParams,
      budget.left,
    );
    const jobs = due
      .map((org) => {
        const stage = noticeStageFor(org.expired_at, now);
        return { org, stage, lastDay: promisedLastDay(org, stage, now) };
      })
      .filter((j) => j.stage > j.org.expiry_notice);

    if (jobs.length) {
      const recipients = await managersOf(
        db,
        jobs.map((j) => j.org.id),
      );
      // Claim first (conditional: nobody else is sending it, the expiry did not change meanwhile), with the date the
      // email is going to state: the wipe honours it even if the run dies right after sending.
      const claims = await batch(
        db,
        jobs.map((j) =>
          stmt(
            db,
            `UPDATE orgs SET expiry_notice_claimed_at = ?1, data_kept_until = MAX(COALESCE(data_kept_until, 0), ?2)
              WHERE id = ?3 AND expiry_notice = ?4 AND expired_at = ?5 AND expiry_notice_claimed_at IS NULL`,
            now,
            j.lastDay,
            j.org.id,
            j.org.expiry_notice,
            j.org.expired_at,
          ),
        ),
      );

      const outcomes: D1PreparedStatement[] = [];
      const delivered = (j: (typeof jobs)[number]) =>
        stmt(
          db,
          `UPDATE orgs SET expiry_notice = ?1, expiry_notice_claimed_at = NULL,
                  final_notice_sent_at = CASE WHEN ?1 >= ${EXPIRY_NOTICE.FINAL} THEN ?2 ELSE final_notice_sent_at END
            WHERE id = ?3 AND expired_at = ?4 AND expiry_notice_claimed_at = ?2`,
          j.stage,
          now,
          j.org.id,
          j.org.expired_at,
        );
      for (let i = 0; i < jobs.length; i++) {
        if (changes(claims[i]) === 0) continue; // another run is sending it, or the workspace changed meanwhile
        const j = jobs[i];
        const { org, stage, lastDay } = j;
        const to = recipients.get(org.id) ?? [];
        if (to.length === 0) {
          console.warn(`[cron] expiry email ${stage} for org ${org.id}: no owner or admin to tell`);
          outcomes.push(delivered(j));
          continue;
        }
        budget.left--;
        const billingUrl = workspaceAppUrl(env.APP_URL, '/billing', org.id);
        const privacyUrl = workspaceAppUrl(env.APP_URL, '/settings', org.id, { tab: 'privacy' });
        const content =
          stage === EXPIRY_NOTICE.ENDED
            ? planEndedEmail({ orgName: org.name, keptUntil: lastDay, billingUrl, privacyUrl })
            : dataDeletionWarningEmail({
                orgName: org.name,
                endedAt: org.expired_at_exact === 1 ? org.expired_at : null,
                keptUntil: lastDay,
                daysLeft: Math.round((lastDay - startOfUtcDay(now)) / DAY),
                billingUrl,
                privacyUrl,
              });
        const res = await sendEmail(env, {
          to,
          ...content,
          tags: [{ name: 'category', value: `expiry_${stage}` }],
          idempotencyKey: `expiry-${stage}-${org.id}-${org.expired_at}`,
          priority: 'low',
        });
        // Only a real delivery counts (a logged-only "send" is fine in local development only).
        if (res.ok && (!res.logged || env.ENVIRONMENT === 'development')) {
          outcomes.push(delivered(j));
          if (stage === EXPIRY_NOTICE.ENDED) result.ended++;
          else if (stage === EXPIRY_NOTICE.WARNING) result.warning++;
          else result.final++;
        } else {
          console.error(
            `[cron] expiry email ${stage} for org ${org.id} failed: ${res.error ?? (res.logged ? 'not delivered (logged only)' : 'unknown')}`,
          );
          result.failures++;
          outcomes.push(
            stmt(
              db,
              'UPDATE orgs SET expiry_notice_claimed_at = NULL WHERE id = ? AND expiry_notice_claimed_at = ?',
              org.id,
              now,
            ),
          );
        }
      }
      if (outcomes.length) await batch(db, outcomes);
    }
  }

  result.backlog = await countDue();
  if (result.backlog) {
    console.warn(
      `[cron] ALERT expiry notice backlog: ${result.backlog} workspace(s) are still due an expiry email ` +
        `(cap ${expiryEmailsPerRun(env)} per run, CRON_EXPIRY_EMAILS_PER_RUN); their deletion waits for it.`,
    );
  }
  return result;
}

// ───────────────────────── the wipe ─────────────────────────

/** Work left for a wiped workspace outside D1 (queued in cron_state until done). */
export interface WipeCleanup {
  orgId: string;
  /** Cloudflare custom-hostname ids still to delete. */
  hostnames: string[];
  /** R2 `o/<orgId>/` and `q/<orgId>/` still to delete. */
  files: boolean;
  /** Former members: erased when they are left without any workspace (staff excepted). */
  users: string[];
  /** Ticket screenshots (R2 `t/…`) still to delete. */
  attachments: string[];
}

export interface WipeResult {
  /** Workspaces deleted completely this run. */
  orgs: number;
  /** Workspaces partly deleted this run (big tables in chunks); the deletion continues next run. */
  inProgress: number;
  /** Estimated D1 rows written by the deletions of this run (index entries included). */
  rowWrites: number;
  /** Accounts erased (people who were only in wiped workspaces). */
  users: number;
  /** R2 objects deleted (uploads, quarantined files, ticket screenshots). */
  files: number;
  /** Candidates left alone this run (plan came back, Polar unreachable or says it is paid, budget used up). */
  skipped: number;
  /** Clean-ups still queued for a later run. */
  pending: number;
}

async function loadCleanups(db: D1Database): Promise<WipeCleanup[]> {
  const row = await first<{ value: string | null }>(
    db,
    'SELECT value FROM cron_state WHERE key = ?',
    WIPE_CLEANUP_STATE_KEY,
  );
  const list = parseJson<unknown>(row?.value, []);
  if (!Array.isArray(list)) return [];
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
  return list
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof c.orgId === 'string')
    .map((c) => ({
      orgId: c.orgId as string,
      hostnames: strings(c.hostnames),
      files: c.files === true,
      users: strings(c.users),
      attachments: strings(c.attachments),
    }));
}

async function saveCleanups(db: D1Database, list: WipeCleanup[], now: number): Promise<void> {
  await run(
    db,
    `INSERT INTO cron_state (key, value, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    WIPE_CLEANUP_STATE_KEY,
    JSON.stringify(list),
    now,
  );
}

function cleanupDone(c: WipeCleanup): boolean {
  return !c.files && c.hostnames.length === 0 && c.users.length === 0 && c.attachments.length === 0;
}

interface WipeBudget {
  /** Polar + Cloudflare calls left this run. */
  external: number;
  /** Estimated D1 row writes left this run. */
  rows: number;
  /** The whole per-run row budget. */
  total: number;
}

/**
 * Runs whatever is left of one clean-up (mutates it): custom hostnames, R2 files, orphaned accounts, screenshots.
 * Every step is retried by a later run when it fails.
 */
async function runCleanup(env: Env, c: WipeCleanup, budget: WipeBudget, out: WipeResult): Promise<void> {
  // The entry is queued just before the deleting transaction: if that never committed (interrupted run, or the
  // workspace changed meanwhile) the workspace still exists and nothing of it may be touched.
  if (await first<{ id: string }>(env.DB, 'SELECT id FROM orgs WHERE id = ?', c.orgId)) {
    c.hostnames = [];
    c.files = false;
    c.users = [];
    c.attachments = [];
    return;
  }
  if (c.hostnames.length && !cloudflareConfigured(env)) {
    console.warn(
      `[cron] wipe ${c.orgId}: CF_API_TOKEN / CF_ZONE_ID not set, custom hostnames left at Cloudflare`,
      c.hostnames,
    );
    c.hostnames = [];
  }
  const hostnames = [...c.hostnames];
  for (const id of hostnames) {
    if (budget.external <= 0) break;
    budget.external--;
    try {
      await deleteCustomHostname(env, id);
      c.hostnames = c.hostnames.filter((h) => h !== id);
    } catch (err) {
      console.error(`[cron] wipe ${c.orgId}: could not delete custom hostname ${id}; retrying next run`, err);
    }
  }

  if (c.files) {
    try {
      out.files += await purgeOrgFiles(env, c.orgId);
      c.files = false;
    } catch (err) {
      console.error(`[cron] wipe ${c.orgId}: R2 clean-up failed; retrying next run`, err);
    }
  }

  // The people who were only in that workspace (staff excepted), with everything personal: their sessions, sign-in
  // tokens, support tickets (ticketsOfUser) and ticket screenshots.
  for (const userId of [...c.users]) {
    try {
      const user = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', userId);
      const stillMember = user
        ? await first<{ ok: number }>(
            env.DB,
            'SELECT 1 AS ok FROM memberships WHERE user_id = ? LIMIT 1',
            userId,
          )
        : null;
      if (user && !stillMember && !isAdminUser(env, user)) {
        const tickets = await ticketsOfUser(env.DB, user);
        await batch(
          env.DB,
          eraseUserStatements(
            env.DB,
            user,
            tickets.map((t) => t.id),
          ),
        );
        c.attachments.push(...tickets.map((t) => t.attachment_key).filter((k): k is string => !!k));
        out.users++;
      }
      c.users = c.users.filter((u) => u !== userId);
    } catch (err) {
      console.error(
        `[cron] wipe ${c.orgId}: could not erase former member ${userId}; retrying next run`,
        err,
      );
    }
  }

  if (c.attachments.length) {
    try {
      const keys = [...new Set(c.attachments)];
      for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));
      out.files += keys.length;
      c.attachments = [];
    } catch (err) {
      console.error(`[cron] wipe ${c.orgId}: could not delete ticket screenshots; retrying next run`, err);
    }
  }
}

/** Polar statuses (still billing) that must be revoked before a workspace is deleted. */
function isRenewing(s: SubscriptionRow): boolean {
  return (RENEWING_STATUSES as readonly string[]).includes(s.status) && !s.cancel_at_period_end;
}

function polarDetail(err: unknown): unknown {
  return err instanceof PolarApiError ? `${err.status} ${err.body.slice(0, 300)}` : err;
}

/**
 * Step a: nothing may keep billing a deleted workspace. Each renewing subscription is re-read at Polar first: when
 * Polar says it grants access (paid a moment ago; the webhook will restore the plan) the workspace must be left alone.
 * Returns false when the workspace has to wait (Polar says paid, Polar unreachable, not enough calls left this run).
 */
async function revokeRenewing(
  env: Env,
  org: OrgRow,
  subs: SubscriptionRow[],
  budget: WipeBudget,
  now: number,
): Promise<boolean> {
  const renewing = subs.filter(isRenewing);
  if (!renewing.length) return true;
  if (!polarConfigured(env)) {
    console.warn(
      `[cron] wipe ${org.id}: POLAR_ACCESS_TOKEN is not set, ${renewing.length} subscription(s) not revoked`,
    );
    return true;
  }
  if (budget.external < renewing.length * 2) return false;
  for (const sub of renewing) {
    budget.external--;
    try {
      const remote = await getSubscription(env, sub.id);
      if (remote && (ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(remote.status)) {
        console.warn(
          `[cron] wipe ${org.id}: Polar reports subscription ${sub.id} as ${remote.status} (not ${sub.status}); ` +
            'left alone, its webhook restores the plan',
        );
        return false;
      }
    } catch (err) {
      console.error(
        `[cron] wipe ${org.id}: reading subscription ${sub.id} at Polar failed; retrying next run`,
        polarDetail(err),
      );
      return false;
    }
    budget.external--;
    try {
      await revokeSubscription(env, sub.id);
      await run(
        env.DB,
        `UPDATE subscriptions SET status = 'revoked', updated_at = ? WHERE id = ?`,
        now,
        sub.id,
      );
    } catch (err) {
      console.error(
        `[cron] wipe ${org.id}: revoking subscription ${sub.id} failed; retrying next run`,
        polarDetail(err),
      );
      return false;
    }
  }
  return true;
}

/**
 * Cron step 3 (see the module comment): deletes the workspaces whose data may go (wipeGuard) — completely when it fits
 * this run's row-write budget, else their big tables in bounded chunks (continued by the next runs) — then works
 * through the queued clean-ups. Never touches a workspace with a plan override, an access-granting subscription, a
 * recent checkout or an undelivered final warning (checked in the candidate query, again in code, and again by every
 * deleting statement inside its batch).
 */
export async function wipeExpiredOrgs(env: Env, now: number): Promise<WipeResult> {
  const db = env.DB;
  const out: WipeResult = {
    orgs: 0,
    inProgress: 0,
    rowWrites: 0,
    users: 0,
    files: 0,
    skipped: 0,
    pending: 0,
  };
  const rowBudget = wipeRowWritesPerRun(env);
  const budget: WipeBudget = { external: WIPE_EXTERNAL_CALLS_PER_RUN, rows: rowBudget, total: rowBudget };
  const cleanups = await loadCleanups(db);
  const guard = wipeGuard(now);

  const candidates = await all<OrgRow>(
    db,
    `SELECT o.* FROM orgs o WHERE ${guard.sql} ORDER BY o.expired_at ASC, o.id ASC LIMIT ?`,
    ...guard.params,
    WIPE_ORGS_PER_RUN,
  );

  for (const org of candidates) {
    if (budget.rows < 4) {
      out.skipped++; // this run's row budget is used up; the next run continues
      continue;
    }
    const subs = await all<SubscriptionRow>(db, 'SELECT * FROM subscriptions WHERE org_id = ?', org.id);
    const planSubs = subs.map(subscriptionPlanInput);
    if (
      org.plan_override !== null ||
      planSubs.some((s) => subscriptionGrantsAccess(s, now)) ||
      resolvePlan(org, planSubs, now).plan !== 'none'
    ) {
      out.skipped++;
      continue;
    }

    // a. Nothing may keep billing a deleted workspace (and a payment that just went through must win).
    if (!(await revokeRenewing(env, org, subs, budget, now))) {
      out.skipped++;
      continue;
    }

    // b. Rows. Everything in one guarded batch when it fits this run's budget; else a bounded slice of the big tables.
    const size = await orgSize(db, org.id);
    const bulkCost = bulkWriteCost(size);
    const finalCost = finalWriteCost(size);
    // A workspace whose final part alone is bigger than a whole run's budget (thousands of codes) goes in one batch
    // once its big tables are empty, as the first deletion of a run: at most one such overshoot per run.
    const oversizedFinal = bulkCost === 0 && finalCost > budget.total && budget.rows === budget.total;
    if (bulkCost + finalCost > budget.rows && !oversizedFinal) {
      const chunk = bulkDeletionChunk(db, org.id, size, budget.rows, guard, WIPE_CHUNK_MAX_ROWS);
      if (chunk.statements.length === 0) {
        out.skipped++; // not even the final part fits what is left of this run's budget
        continue;
      }
      const results = await batch(db, chunk.statements);
      const deleted: Record<string, number> = {};
      let written = 0;
      results.forEach((r, i) => {
        const n = changes(r);
        written += n * chunk.costs[i];
        deleted[chunk.tables[i]] = (deleted[chunk.tables[i]] ?? 0) + n;
      });
      if (written === 0) {
        // The guard failed inside the batch: renewed (or a checkout opened) a moment ago. Nothing was deleted.
        console.warn(`[cron] wipe ${org.id}: skipped, the workspace changed meanwhile`);
        out.skipped++;
        continue;
      }
      budget.rows -= written;
      out.rowWrites += written;
      out.inProgress++;
      console.log(
        `[cron] wipe ${org.id}: deleted ${Object.entries(deleted)
          .map(([t, n]) => `${t}=${n}`)
          .join(
            ' ',
          )} (~${written} row writes); ~${bulkCost + finalCost - written} row writes left, continuing next run`,
      );
      continue;
    }
    if (oversizedFinal) {
      console.warn(
        `[cron] wipe ${org.id}: its codes and settings (~${finalCost} row writes) exceed the per-run budget of ` +
          `${budget.total}; deleting them in one batch`,
      );
    }

    // What has to go outside D1 afterwards is read now (the rows are gone after the transaction) and queued BEFORE it,
    // so an interrupted run leaves the clean-up to the next one (runCleanup skips it while the workspace still exists).
    const [hostnames, members, danglingFiles] = await Promise.all([
      orgCustomHostnames(db, org.id),
      all<{ user_id: string }>(db, 'SELECT user_id FROM memberships WHERE org_id = ?', org.id),
      all<{ attachment_key: string }>(
        db,
        `SELECT attachment_key FROM tickets t WHERE t.org_id = ? AND t.attachment_key IS NOT NULL
           AND (t.user_id IS NULL OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = t.user_id))`,
        org.id,
      ),
    ]);
    const cleanup: WipeCleanup = {
      orgId: org.id,
      hostnames: hostnames.map((h) => h.cf_custom_hostname_id).filter((id): id is string => !!id),
      files: true,
      users: members.map((m) => m.user_id),
      attachments: danglingFiles.map((t) => t.attachment_key),
    };
    cleanups.push(cleanup);
    await saveCleanups(db, cleanups, now);

    // All the rest, all or nothing, re-checked inside the transaction (codes' slugs are retired in the same batch).
    const results = await batch(
      db,
      orgDeletionStatements(db, org.id, { guard, deleteDanglingTickets: true, now }),
    );
    if (changes(results[results.length - 1]) === 0) {
      // Renewed (or changed) between the checks and the transaction: nothing was deleted.
      console.warn(`[cron] wipe ${org.id}: skipped, the workspace changed meanwhile`);
      cleanups.splice(cleanups.indexOf(cleanup), 1);
      await saveCleanups(db, cleanups, now);
      out.skipped++;
      continue;
    }
    const written = bulkCost + finalCost;
    budget.rows -= written;
    out.rowWrites += written;
    out.orgs++;
    console.log(
      `[cron] wiped workspace ${org.id} (expired ${new Date(org.expired_at ?? 0).toISOString()}, ` +
        `${members.length} member(s), ~${written} row writes)`,
    );
  }
  // c. Everything outside D1, for this run's deletions and whatever earlier runs left.
  for (const c of cleanups) {
    if (!cleanupDone(c)) await runCleanup(env, c, budget, out);
  }
  const left = cleanups.filter((c) => !cleanupDone(c));
  if (cleanups.length) await saveCleanups(db, left, now);
  out.pending = left.length;
  return out;
}

/** The clean-ups still queued (tests, ops). */
export async function pendingWipeCleanups(db: D1Database): Promise<WipeCleanup[]> {
  return loadCleanups(db);
}
