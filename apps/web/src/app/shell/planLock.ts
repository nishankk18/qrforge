/**
 * Workspaces whose plan has ended: the effective plan is 'none' (a trial that ended without paying, or a subscription
 * that ended, was revoked or went unpaid). Product rules of 2026-09-27: everything stops.
 *
 * - Dynamic codes show an "expired" page to people who scan them (codes a member paused keep their paused page);
 *   uploaded files are no longer served through our links.
 * - The dashboard is locked: the worker answers workspace endpoints with 402 `plan_expired`, and the app shows the
 *   "Your plan has ended" screen everywhere except Billing, Settings (Profile + Privacy & data), Support, invites and,
 *   for staff, Admin.
 * - The data is kept for DATA_RETENTION_AFTER_EXPIRY_DAYS after the plan ended: in full until the end of the UTC day
 *   PlanInfo.dataKeptUntil, then the daily cron deletes it at its first run after that day. Renewing before then
 *   restores everything instantly (same short links).
 *
 * Dates (review of 2026-09-28): every plan-end and retention date is a UTC calendar day, shown as
 * "Oct 3, 2027 (UTC)" (formatPlanDate), exactly like the emails. The deletion date shown is the LAST day the data is
 * kept ("kept until the end of <date> (UTC)"), never the moment the retention period runs out. "Ended on <date>" is
 * only said when PlanInfo.expiredAtExact is true. Once that last day is over, no past date is shown: the data is
 * "due for deletion" until the (rate-limited) wipe has run.
 *
 * Pure helpers (unit-tested in apps/web/test/plan-ended.test.tsx): which routes, nav items and settings tabs stay
 * usable, the end / retention dates, the countdown and the counts in the copy.
 */
import {
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  dataKeptUntilDay,
  formatNumber,
  formatUtcDate,
  startOfUtcDay,
  trimTrailingSlashes,
  type EffectivePlanId,
  type PlanInfo,
} from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';

export const DAY_MS = 86_400_000;

/** Heading (and document title) of the lock screen. */
export const PLAN_ENDED_TITLE = 'Your plan has ended';

/** True when the workspace's plan has ended (effective plan 'none'). */
export function isPlanEnded(plan: Pick<PlanInfo, 'plan'> | null | undefined): boolean {
  return plan?.plan === 'none';
}

// ───────────────────────── what stays usable ─────────────────────────

export interface OpenRoute {
  /** Path relative to the /app basename. */
  path: string;
  /** Also every path below it (`/support/:id`, `/admin/orgs/:id`). */
  nested?: boolean;
  /** Only for staff (users.is_admin / ADMIN_EMAILS). */
  staffOnly?: boolean;
}

/**
 * Routes that keep working after the plan ended. Default-deny: every other route (and every route added later) shows
 * the lock screen, matching the worker, which locks every workspace endpoint that is not explicitly allowed.
 */
export const ROUTES_OPEN_WHEN_PLAN_ENDED: readonly OpenRoute[] = [
  { path: '/billing' },
  { path: '/settings' },
  { path: '/support', nested: true },
  { path: '/invite' },
  { path: '/login' },
  { path: '/admin', nested: true, staffOnly: true },
];

/** `/Billing/` → `/billing` (react-router matches paths case-insensitively). */
function normalizePath(pathname: string): string {
  const path = trimTrailingSlashes(pathname.split(/[?#]/)[0].toLowerCase());
  return path || '/';
}

/** Whether `pathname` (relative to /app) is still usable after the plan ended. */
export function isPathOpenWhenPlanEnded(pathname: string, isStaff: boolean): boolean {
  const path = normalizePath(pathname);
  return ROUTES_OPEN_WHEN_PLAN_ENDED.some(
    (r) => (!r.staffOnly || isStaff) && (path === r.path || (!!r.nested && path.startsWith(`${r.path}/`))),
  );
}

/** Whether `pathname` shows the lock screen for this user: only while the plan has ended. */
export function isRouteLocked(pathname: string, me: Pick<Me, 'plan' | 'user'>): boolean {
  return isPlanEnded(me.plan) && !isPathOpenWhenPlanEnded(pathname, me.user.isAdmin);
}

/** The billing page itself (it explains the ended plan, so the shell banner stays away there). */
export function isBillingPath(pathname: string): boolean {
  return normalizePath(pathname) === '/billing';
}

/** Settings tabs that stay usable: the others read or change the workspace, whose endpoints are locked. */
export const SETTINGS_TABS_OPEN_WHEN_PLAN_ENDED: readonly string[] = ['profile', 'privacy'];

export function isSettingsTabOpen(tab: string, plan: Pick<PlanInfo, 'plan'>): boolean {
  return !isPlanEnded(plan) || SETTINGS_TABS_OPEN_WHEN_PLAN_ENDED.includes(tab);
}

// ───────────────────────── dates ─────────────────────────

/**
 * The plan-end fields the helpers below read: a PlanInfo, or anything shaped like it (AdminOrgSummary). All but
 * `plan` are optional so older responses and fixtures still work.
 */
export interface PlanEndFields {
  plan: EffectivePlanId;
  expiredAt?: number | null;
  expiredAtExact?: boolean;
  dataKeptUntil?: number | null;
  dataDeletionAt?: number | null;
}

export interface PlanEndDates {
  /**
   * When the plan ended (ms): only when that is the real end of the plan (PlanInfo.expiredAtExact). null when unknown
   * or only estimated, so the copy says "has ended" instead of "ended on <date>".
   */
  endedAt: number | null;
  /** 00:00 UTC of the LAST UTC day the data is kept in full (PlanInfo.dataKeptUntil); null when unknown. */
  keptUntil: number | null;
  /** The end of that day (keptUntil + 1 day): from then on the data may be deleted. The countdown's target. */
  deletableFrom: number | null;
}

/**
 * The last UTC day a workspace's data is kept: PlanInfo.dataKeptUntil, else what the server derives it from
 * (the UTC day of dataDeletionAt, or of expiredAt + DATA_RETENTION_AFTER_EXPIRY_DAYS) for older responses.
 */
export function lastDayKept(plan: Omit<PlanEndFields, 'plan'>): number | null {
  if (plan.dataKeptUntil != null) return startOfUtcDay(plan.dataKeptUntil);
  if (plan.dataDeletionAt != null) return startOfUtcDay(plan.dataDeletionAt);
  if (plan.expiredAt != null) return dataKeptUntilDay(plan.expiredAt);
  return null;
}

/** End and retention dates of an ended plan (all null for active plans). */
export function planEndDates(plan: PlanEndFields): PlanEndDates {
  if (!isPlanEnded(plan)) return { endedAt: null, keptUntil: null, deletableFrom: null };
  const endedAt = plan.expiredAtExact === true ? (plan.expiredAt ?? null) : null;
  const keptUntil = lastDayKept(plan);
  return { endedAt, keptUntil, deletableFrom: keptUntil === null ? null : keptUntil + DAY_MS };
}

/** `Oct 3, 2027 (UTC)`: the UTC calendar day of a plan-end or retention date, whatever the viewer's time zone. */
export function formatPlanDate(ms: number): string {
  return `${formatUtcDate(ms)} (UTC)`;
}

/** `the end of Oct 3, 2027 (UTC)`, for "Your data is kept until …". */
export function keptUntilText(keptUntil: number): string {
  return `the end of ${formatPlanDate(keptUntil)}`;
}

/** Whole days until `ms` (rounded up, never negative). */
export function daysUntil(ms: number, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((ms - now) / DAY_MS));
}

/**
 * `365 days left` / `1 day left` (the last day kept) / `less than a day left`, counted to `deletableFrom` (the end of
 * the last day kept). Once that moment has passed the data is due for deletion: show DATA_DUE_TEXT instead.
 */
export function deletionCountdown(deletableFrom: number, now: number = Date.now()): string {
  const days = daysUntil(deletableFrom, now);
  if (days === 0) return 'less than a day left';
  if (days === 1) return '1 day left';
  return `${formatNumber(days)} days left`;
}

/** Said instead of a (past) date once the last day kept is over but the daily wipe hasn't run yet. */
export const DATA_DUE_TEXT =
  'Your data is due for deletion and may be removed at any time. Renew now to keep it.';

/** What to say about an ended workspace's data now. */
export type RetentionStatus =
  /** No date known: say how long data is kept after a plan ends. */
  | { kind: 'unknown' }
  /** Kept until the end of `keptUntil` (a UTC day); `countdown` is "355 days left". */
  | { kind: 'kept'; keptUntil: number; countdown: string }
  /** The last day kept is over: the data may be deleted at any time (no date is shown). */
  | { kind: 'due' };

export function retentionStatus(plan: PlanEndFields, now: number = Date.now()): RetentionStatus {
  const { keptUntil, deletableFrom } = planEndDates(plan);
  if (keptUntil === null || deletableFrom === null) return { kind: 'unknown' };
  if (now >= deletableFrom) return { kind: 'due' };
  return { kind: 'kept', keptUntil, countdown: deletionCountdown(deletableFrom, now) };
}

/** How long data is kept after a plan ends, in words: `1 year` (365 days), `2 years`, `90 days`. */
export function retentionPeriod(days: number = DATA_RETENTION_AFTER_EXPIRY_DAYS): string {
  if (days >= 365 && days % 365 === 0) {
    const years = days / 365;
    return years === 1 ? '1 year' : `${years} years`;
  }
  return days === 1 ? '1 day' : `${formatNumber(days)} days`;
}

// ───────────────────────── counts in the copy ─────────────────────────

/**
 * What people who scan the workspace's dynamic codes see now. Codes a member paused keep showing their paused page
 * (the worker checks the pause before the ended plan), so no count of "expired" codes is claimed.
 */
export function dynamicCodesOffText(count: number): string {
  if (count === 1)
    return 'Your dynamic code shows an “expired” page to people who scan it. If you paused it, it stays paused.';
  if (count > 1)
    return 'Your dynamic codes show an “expired” page to people who scan them. Codes you paused stay paused.';
  return 'Dynamic codes show an “expired” page to people who scan them.';
}

/** Heading of the static-codes note on the lock screen. */
export function staticCodesKeepWorkingTitle(count: number): string {
  if (count === 1) return 'Your static code keeps working';
  if (count > 1) return `Your ${formatNumber(count)} static codes keep working`;
  return 'Static codes keep working';
}

/** `12 dynamic codes`, `1 static code`. */
export function codeCount(count: number, kind: 'dynamic' | 'static'): string {
  return `${formatNumber(count)} ${kind} code${count === 1 ? '' : 's'}`;
}
