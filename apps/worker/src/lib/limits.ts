/**
 * Plan limit enforcement (SPEC §3), owner: W-CODES. Over-limit → 402 plan_limit {limit}; expired plan → 402
 * plan_expired. Limits and features always come from the effective PlanInfo (packages/shared plans), never
 * hard-coded numbers.
 *
 * Shared contract used by other builders: assertCanAddSeats (W-AUTH invites), assertCanAddDomain (W-OPS),
 * assertCanCreateCodes / assertBulkRows / assertCodeFeatures.
 *
 * Counting rules: codes in the trash (`deleted_at IS NOT NULL`) never count; blocked/paused codes do count.
 */
import {
  LIMIT_LABELS,
  canUse,
  featuresRequiredByRules,
  formatLimit,
  hasPixels,
  hasUtm,
  withinLimit,
  type PlanInfo,
  type PublicRules,
  type QrMode,
  type Rules,
  type RulesInput,
} from '@qrforge/shared';
import type { Pixels, Utm } from '@qrforge/shared/tracking';
import { getUsage } from './context';
import type { SqlValue } from './db';
import { planExpired, planLimit } from './http';

type CodeLimitKey = 'dynamicCodes' | 'staticCodes';

export function codeLimitKey(mode: QrMode): CodeLimitKey {
  return mode === 'dynamic' ? 'dynamicCodes' : 'staticCodes';
}

function limitMessage(limit: number | null, what: string): string {
  return `Your plan allows ${formatLimit(limit)} ${what}. Upgrade to add more.`;
}

/** The 402 thrown when `mode` codes are over the limit. */
export function codeLimitError(plan: PlanInfo, mode: QrMode) {
  const key = codeLimitKey(mode);
  return planLimit(key, limitMessage(plan.limits[key], LIMIT_LABELS[key]));
}

/** Create/restore/duplicate `count` codes of `mode`. */
export async function assertCanCreateCodes(
  db: D1Database,
  orgId: string,
  plan: PlanInfo,
  mode: QrMode,
  count = 1,
): Promise<void> {
  await assertCanCreateCodeMix(db, orgId, plan, mode === 'dynamic' ? { dynamic: count } : { static: count });
}

/** Create a mix of dynamic and static codes at once (bulk). One usage query for both checks. */
export async function assertCanCreateCodeMix(
  db: D1Database,
  orgId: string,
  plan: PlanInfo,
  counts: { dynamic?: number; static?: number },
): Promise<void> {
  if (plan.plan === 'none') throw planExpired();
  const dynamic = counts.dynamic ?? 0;
  const statics = counts.static ?? 0;
  if (dynamic <= 0 && statics <= 0) return;
  const usage = await getUsage(db, orgId);
  if (dynamic > 0 && !withinLimit(plan.limits.dynamicCodes, usage.dynamicCodes, dynamic)) {
    throw codeLimitError(plan, 'dynamic');
  }
  if (statics > 0 && !withinLimit(plan.limits.staticCodes, usage.staticCodes, statics)) {
    throw codeLimitError(plan, 'static');
  }
}

/**
 * SQL guard that keeps a write inside the plan limit even under concurrent requests. Append to an
 * `INSERT … SELECT … WHERE <guard>` or `UPDATE … WHERE … AND <guard>`; when the statement changes 0 rows the org
 * was at its limit. Counting happens inside the statement (D1 serialises writes), so two racing creates can't
 * both slip past the last free slot.
 *
 *   const g = codeLimitGuard(orgId, plan, 'dynamic');
 *   `INSERT INTO qr_codes (…) SELECT ?, ?, … WHERE ${g.sql}`, …values, ...g.params
 */
export function codeLimitGuard(
  orgId: string,
  plan: PlanInfo,
  mode: QrMode,
): { sql: string; params: SqlValue[] } {
  const limit = plan.limits[codeLimitKey(mode)];
  if (limit === null) return { sql: '1 = 1', params: [] };
  return {
    sql: `(SELECT COUNT(*) FROM qr_codes WHERE org_id = ? AND mode = ? AND deleted_at IS NULL) < ?`,
    params: [orgId, mode, limit],
  };
}

/** Invite `count` more people (seats = members + pending invites). */
export async function assertCanAddSeats(
  db: D1Database,
  orgId: string,
  plan: PlanInfo,
  count = 1,
): Promise<void> {
  if (plan.plan === 'none') throw planExpired();
  const usage = await getUsage(db, orgId);
  if (!withinLimit(plan.limits.seats, usage.seats, count)) {
    throw planLimit('seats', limitMessage(plan.limits.seats, LIMIT_LABELS.seats));
  }
}

/** Add one custom domain. */
export async function assertCanAddDomain(db: D1Database, orgId: string, plan: PlanInfo): Promise<void> {
  if (plan.plan === 'none') throw planExpired();
  if (!canUse(plan, 'customDomain'))
    throw planLimit('customDomain', 'Custom domains are available on Professional.');
  const usage = await getUsage(db, orgId);
  if (!withinLimit(plan.limits.customDomains, usage.domains, 1)) {
    throw planLimit('customDomains', limitMessage(plan.limits.customDomains, LIMIT_LABELS.customDomains));
  }
}

/** Bulk upload row count. */
export function assertBulkRows(plan: PlanInfo, rows: number): void {
  if (plan.plan === 'none') throw planExpired();
  if (!canUse(plan, 'bulk') || plan.limits.bulkRows === 0)
    throw planLimit('bulk', 'Bulk creation is available on Advanced and Professional.');
  if (rows > plan.limits.bulkRows)
    throw planLimit('bulkRows', limitMessage(plan.limits.bulkRows, LIMIT_LABELS.bulkRows));
}

/** Optional code settings that need a plan feature. Only pass what the request sets or changes. */
export interface CodeFeatureInput {
  rules?: RulesInput | Rules | PublicRules | null;
  utm?: Utm | null;
  pixels?: Pixels | null;
  slug?: string | null;
  domainId?: string | null;
}

/** Feature gates for a code's optional settings (rules, UTM/pixels, custom slug, custom domain). */
export function assertCodeFeatures(plan: PlanInfo, input: CodeFeatureInput): void {
  if (plan.plan === 'none') throw planExpired();
  if (input.rules) {
    for (const f of featuresRequiredByRules(input.rules)) {
      if (!canUse(plan, f)) {
        throw planLimit(
          f,
          f === 'smartRedirects'
            ? 'Smart redirects are available on Professional.'
            : 'Passwords, expiry dates and scan limits are available on Advanced and Professional.',
        );
      }
    }
  }
  if (
    (hasUtm(input.utm as Utm | null | undefined) || hasPixels(input.pixels)) &&
    !canUse(plan, 'utmPixels')
  ) {
    throw planLimit(
      'utmPixels',
      'UTM parameters and tracking pixels are available on Advanced and Professional.',
    );
  }
  if (input.slug && !canUse(plan, 'customSlug'))
    throw planLimit('customSlug', 'Custom short links are available on Professional.');
  if (input.domainId && !canUse(plan, 'customDomain'))
    throw planLimit('customDomain', 'Custom domains are available on Professional.');
}
