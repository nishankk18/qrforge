/**
 * Request context: auth / org / role / plan middlewares and helpers.
 *
 *   app.get('/things', requireOrg(), handler)            // any member (viewer+)
 *   app.post('/things', requireOrg('editor'), handler)    // editor+
 *   app.get('/billing', requireOrg('viewer', { allowExpired: true }), handler)   // keeps working after expiry
 *   const { user, org, role, plan } = getOrgContext(c);
 *
 * Active org = `X-Org-Id` header (must be a membership → else 403) or the user's first membership.
 *
 * Expired workspaces (effective plan 'none') are LOCKED: requireOrg answers 402 `plan_expired` unless the route opted
 * in with `allowExpired` (default-deny — the allowlist is EXPIRED_WORKSPACE_ALLOWED_API in packages/shared).
 */
import {
  PLAN_EXPIRED_MESSAGE,
  canUse,
  estimateExpiry,
  featuresOf,
  getEffectivePlan,
  monthKey,
  type EffectivePlanOrg,
  type EffectivePlanSubscription,
  type ExpiryEstimate,
  type FeatureKey,
  type PlanInfo,
} from '@qrforge/shared';
import { hasRole, type Role, type Usage } from '@qrforge/shared/api';
import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv, Env } from '../env';
import { all, first, type OrgRow, type SessionRow, type SubscriptionRow, type UserRow } from './db';
import { forbidden, planExpired, planLimit, unauthenticated } from './http';
import { readSession } from './session';
import { DAY } from './time';

// ───────────────────────── plan & usage ─────────────────────────

/**
 * Org columns the effective plan depends on (select them all, or `o.*`). `expired_at_exact` and `data_kept_until`
 * (migration 0005) only refine the dates of an ended plan.
 */
export type OrgPlanFields = Pick<OrgRow, 'plan_override' | 'trial_ends_at' | 'expired_at'> &
  Partial<Pick<OrgRow, 'expired_at_exact' | 'data_kept_until'>>;

export function orgPlanInput(org: OrgPlanFields): EffectivePlanOrg {
  return {
    planOverride: org.plan_override,
    trialEndsAt: org.trial_ends_at,
    expiredAt: org.expired_at ?? null,
    expiredAtExact: org.expired_at_exact === 1,
    dataKeptUntil: org.data_kept_until ?? null,
  };
}

/**
 * A newly seen expiry is backdated at most this far. Normally the cron records it within a day of the real end (trial
 * end / period end), but a workspace whose admin override was removed, or one that expired before migration 0004,
 * would otherwise be dated years back and lose its whole year of grace (and every warning email) at once. A clamped
 * date is not the real end any more: it is recorded as an estimate (PlanInfo.expiredAtExact false).
 */
export const EXPIRY_BACKDATE_LIMIT_DAYS = 30;

/**
 * The expiry to record for a workspace that is now without a plan: the shared estimate (estimateExpiry), backdated
 * ≤ 30 days — and then no longer exact. A recorded expiry is returned as recorded.
 */
export function expiryToRecord(
  org: EffectivePlanOrg,
  subscriptions: readonly EffectivePlanSubscription[],
  now: number,
): ExpiryEstimate {
  if (org.expiredAt) return { at: org.expiredAt, exact: org.expiredAtExact === true };
  const estimate = estimateExpiry(org, subscriptions, now);
  const floor = now - EXPIRY_BACKDATE_LIMIT_DAYS * DAY;
  return estimate.at >= floor ? estimate : { at: floor, exact: false };
}

/**
 * getEffectivePlan for an org row. While an expiry is not recorded yet, PlanInfo.expiredAt / expiredAtExact /
 * dataKeptUntil / dataDeletionAt show the values the cron will record (expiryToRecord), so they never jump once it is.
 */
export function resolvePlan(
  org: OrgPlanFields,
  subscriptions: readonly EffectivePlanSubscription[],
  now = Date.now(),
): PlanInfo {
  const input = orgPlanInput(org);
  const plan = getEffectivePlan(input, subscriptions, now);
  if (plan.plan !== 'none' || input.expiredAt) return plan;
  const expiry = expiryToRecord(input, subscriptions, now);
  return getEffectivePlan({ ...input, expiredAt: expiry.at, expiredAtExact: expiry.exact }, subscriptions, now);
}

export function subscriptionPlanInput(sub: SubscriptionRow): EffectivePlanSubscription {
  return {
    plan: sub.plan,
    interval: sub.interval,
    status: sub.status,
    currentPeriodEnd: sub.current_period_end,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
  };
}

/** Effective plan for an org row (one query for its subscriptions). */
export async function loadPlanInfo(
  db: D1Database,
  org: Pick<OrgRow, 'id'> & OrgPlanFields,
  now = Date.now(),
): Promise<PlanInfo> {
  const subs = await all<SubscriptionRow>(db, 'SELECT * FROM subscriptions WHERE org_id = ?', org.id);
  return resolvePlan(org, subs.map(subscriptionPlanInput), now);
}

/** Loads an org and its effective plan (null when the org does not exist). Used by the scan path & cron. */
export async function getOrgPlan(
  db: D1Database,
  orgId: string,
  now = Date.now(),
): Promise<{ org: OrgRow; plan: PlanInfo } | null> {
  const org = await first<OrgRow>(db, 'SELECT * FROM orgs WHERE id = ?', orgId);
  if (!org) return null;
  return { org, plan: await loadPlanInfo(db, org, now) };
}

/**
 * Usage counters for limits and the dashboard (single query).
 * Codes exclude trash; seats = members + pending (unexpired, unaccepted) invites; storage = orgs.storage_bytes.
 */
export async function getUsage(db: D1Database, orgId: string, now = Date.now()): Promise<Usage> {
  const row = await first<{
    dynamic_codes: number;
    static_codes: number;
    scans: number;
    members: number;
    invites: number;
    domains: number;
    storage: number;
  }>(
    db,
    `SELECT
       (SELECT COUNT(*) FROM qr_codes WHERE org_id = ?1 AND deleted_at IS NULL AND mode = 'dynamic') AS dynamic_codes,
       (SELECT COUNT(*) FROM qr_codes WHERE org_id = ?1 AND deleted_at IS NULL AND mode = 'static') AS static_codes,
       (SELECT COALESCE(SUM(scans), 0) FROM usage_monthly WHERE org_id = ?1 AND month = ?2) AS scans,
       (SELECT COUNT(*) FROM memberships WHERE org_id = ?1) AS members,
       (SELECT COUNT(*) FROM invites WHERE org_id = ?1 AND accepted_at IS NULL AND expires_at > ?3) AS invites,
       (SELECT COUNT(*) FROM domains WHERE org_id = ?1) AS domains,
       (SELECT COALESCE(storage_bytes, 0) FROM orgs WHERE id = ?1) AS storage`,
    orgId,
    monthKey(now),
    now,
  );
  return {
    dynamicCodes: row?.dynamic_codes ?? 0,
    staticCodes: row?.static_codes ?? 0,
    scansThisMonth: row?.scans ?? 0,
    seats: (row?.members ?? 0) + (row?.invites ?? 0),
    domains: row?.domains ?? 0,
    storageBytes: row?.storage ?? 0,
  };
}

// ───────────────────────── admin ─────────────────────────

/** users.is_admin OR email listed in ADMIN_EMAILS (comma-separated, case-insensitive). */
export function isAdminUser(
  env: Pick<Env, 'ADMIN_EMAILS'>,
  user: Pick<UserRow, 'is_admin' | 'email'>,
): boolean {
  if (user.is_admin === 1) return true;
  const list = (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(user.email.toLowerCase());
}

// ───────────────────────── org resolution ─────────────────────────

type OrgWithRole = OrgRow & { m_role: Role };

/**
 * Resolves the active org for a user: `requestedOrgId` must be a membership (null otherwise);
 * without it, the oldest membership is used.
 */
export async function resolveOrgForUser(
  db: D1Database,
  userId: string,
  requestedOrgId?: string | null,
): Promise<{ org: OrgRow; role: Role } | null> {
  const row = requestedOrgId
    ? await first<OrgWithRole>(
        db,
        `SELECT o.*, m.role AS m_role FROM memberships m JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = ? AND m.org_id = ?`,
        userId,
        requestedOrgId,
      )
    : await first<OrgWithRole>(
        db,
        `SELECT o.*, m.role AS m_role FROM memberships m JOIN orgs o ON o.id = m.org_id
          WHERE m.user_id = ? ORDER BY m.created_at ASC, m.org_id ASC LIMIT 1`,
        userId,
      );
  if (!row) return null;
  const { m_role, ...org } = row;
  return { org: org as OrgRow, role: m_role };
}

// ───────────────────────── middlewares ─────────────────────────

/** 401 unless a valid session cookie is present. Sets c.var.user / c.var.session. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ctx = await readSession(c);
  if (!ctx) throw unauthenticated();
  await next();
};

/** Loads the session when present (never fails). Useful for public endpoints that behave differently when logged in. */
export const optionalAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  await readSession(c);
  await next();
};

export interface RequireOrgOptions {
  /**
   * Opt this route into the expired-workspace allowlist (EXPIRED_WORKSPACE_ALLOWED_API in packages/shared): `true`
   * always, or a function deciding per request (e.g. only a member removing themselves). Without it, a workspace whose
   * plan has ended gets 402 `plan_expired` — every new route is locked unless it opts in.
   */
  allowExpired?: boolean | ((c: Context<AppEnv>, user: UserRow) => boolean);
}

/**
 * Auth + active org + expiry lock + role check + effective plan.
 * 401 no session · 403 X-Org-Id not a membership / no workspace · 402 plan_expired when the workspace's plan has ended
 * and the route is not on the allowlist · 403 role below `minRole`.
 */
export function requireOrg(minRole: Role = 'viewer', opts: RequireOrgOptions = {}): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ctx = await readSession(c);
    if (!ctx) throw unauthenticated();
    const requested = c.req.header('X-Org-Id')?.trim() || null;
    const resolved = await resolveOrgForUser(c.env.DB, ctx.user.id, requested);
    if (!resolved) {
      throw forbidden(
        requested ? 'You are not a member of this workspace.' : 'You are not a member of any workspace.',
      );
    }
    const plan = await loadPlanInfo(c.env.DB, resolved.org);
    if (plan.plan === 'none') {
      const allow = opts.allowExpired;
      const allowed = typeof allow === 'function' ? allow(c, ctx.user) : allow === true;
      if (!allowed) throw planExpired(PLAN_EXPIRED_MESSAGE);
    }
    if (!hasRole(resolved.role, minRole)) {
      throw forbidden(`This action needs the ${minRole} role or higher (you are ${resolved.role}).`);
    }
    c.set('org', resolved.org);
    c.set('role', resolved.role);
    c.set('plan', plan);
    await next();
  };
}

/** Staff only: 401 without session, 403 unless isAdminUser. */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ctx = await readSession(c);
  if (!ctx) throw unauthenticated();
  if (!isAdminUser(c.env, ctx.user)) throw forbidden('Staff only.');
  await next();
};

/**
 * Throws 402 plan_expired when nothing is active, 402 plan_limit (limit=feature) when the plan lacks it. (requireOrg
 * already locks expired workspaces; this stays as a second line for allowlisted routes and direct callers.)
 */
export function assertFeature(plan: PlanInfo, feature: FeatureKey, message?: string): void {
  if (plan.plan === 'none') throw planExpired();
  if (!canUse(plan, feature)) throw planLimit(feature, message ?? `Your plan does not include this feature.`);
}

/** Throws 402 plan_expired when the plan has ended (blocks all creation; requireOrg normally stops such requests). */
export function assertNotExpired(plan: PlanInfo): void {
  if (plan.plan === 'none') throw planExpired();
}

/** Route-level feature gate; use after requireOrg(). */
export function requireFeature(feature: FeatureKey): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    assertFeature(getOrgContext(c).plan, feature);
    await next();
  };
}

// ───────────────────────── typed accessors ─────────────────────────

/** After requireAuth/requireOrg/requireAdmin: the logged-in user (500 if the middleware is missing). */
export function getAuth(c: Context<AppEnv>): { user: UserRow; session: SessionRow } {
  const user = c.get('user');
  const session = c.get('session');
  if (!user || !session) throw new Error('getAuth() used without requireAuth/requireOrg middleware');
  return { user, session };
}

/** After requireOrg: user, active org, role and effective plan. */
export function getOrgContext(c: Context<AppEnv>): {
  user: UserRow;
  org: OrgRow;
  role: Role;
  plan: PlanInfo;
} {
  const user = c.get('user');
  const org = c.get('org');
  const role = c.get('role');
  const plan = c.get('plan');
  if (!user || !org || !role || !plan) throw new Error('getOrgContext() used without requireOrg middleware');
  return { user, org, role, plan };
}

/** Plan features of the active org (convenience). */
export function orgFeatures(c: Context<AppEnv>) {
  return getOrgContext(c).plan.features ?? featuresOf('none');
}
