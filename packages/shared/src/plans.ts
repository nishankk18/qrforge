/**
 * Plans, prices, limits, feature flags and effective-plan resolution (SPEC §3).
 *
 * Limits use `null` for "unlimited" so they survive JSON serialisation (Infinity becomes null anyway).
 * Always go through `limitFor` / `withinLimit` / `canUse` instead of reading raw tables.
 */
import { startOfUtcDay } from './utils';

export const PLAN_IDS = ['starter', 'advanced', 'professional'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
/** Effective plan: a paid plan, or `'none'` once the trial expired without a subscription. */
export type EffectivePlanId = PlanId | 'none';

export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

export type PlanSource = 'trial' | 'subscription' | 'override' | 'none';

/** Length of the no-card trial every new org gets. */
export const TRIAL_DAYS = 7;
/** Limits used during the trial. */
export const TRIAL_PLAN: PlanId = 'advanced';
/** Show the trial-ending banner when this many days (or fewer) are left. */
export const TRIAL_WARNING_DAYS = 3;
/** Yearly discount (20 %). */
export const YEARLY_DISCOUNT = 0.2;

export type AnalyticsLevel = 'none' | 'basic' | 'full';

export interface PlanLimits {
  /** Max active (non-trashed) dynamic codes; null = unlimited. */
  dynamicCodes: number | null;
  /** Max active (non-trashed) static codes; null = unlimited. */
  staticCodes: number | null;
  /** Scans recorded per calendar month (UTC); null = unlimited. Redirects never stop. */
  scansPerMonth: number | null;
  /** Members + pending invites. */
  seats: number | null;
  /** Rows per bulk upload; 0 = bulk not available. */
  bulkRows: number;
  /** Custom short-link domains. */
  customDomains: number;
  /** Max analytics range in days (basic = 30). */
  analyticsDays: number;
  /** Uploaded files (logos, PDFs, images, audio, video) stored for the workspace, in bytes. */
  storageBytes: number;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export type LimitKey = Exclude<keyof PlanLimits, 'analyticsDays'>;

export interface PlanFeatures {
  /** 'basic' = last 30 days, totals/countries/devices; 'full' = everything. */
  analytics: AnalyticsLevel;
  csvExport: boolean;
  folders: boolean;
  /** Saved designs + brand kit. */
  templates: boolean;
  /** Password, expiry date, scan limit, pause schedule. */
  passwordExpiry: boolean;
  /** UTM builder + Meta/Google pixels. */
  utmPixels: boolean;
  /** Geo / device / language / schedule / A-B rules. */
  smartRedirects: boolean;
  customDomain: boolean;
  /** Custom short-link slug (3–32 chars). */
  customSlug: boolean;
  prioritySupport: boolean;
  /** Hide the "Made with …" footer on landing pages. */
  removeBranding: boolean;
  /** Bulk creation from CSV. */
  bulk: boolean;
}

export type FeatureKey = keyof PlanFeatures;
/** Features that are plain on/off switches. */
export type BooleanFeatureKey = Exclude<FeatureKey, 'analytics'>;

export interface PlanPrices {
  /** Monthly price in USD cents. */
  month: number;
  /** Yearly total in USD cents. */
  year: number;
  /** Yearly price expressed per month, in cents (for "$7.99/mo billed yearly"). */
  yearMonthly: number;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  tagline: string;
  prices: PlanPrices;
  limits: PlanLimits;
  features: PlanFeatures;
  /** Marketing bullet points (pricing page / upgrade dialog). */
  highlights: string[];
  /** Highlighted on the pricing page. */
  recommended?: boolean;
}

export const PLANS: Record<PlanId, PlanDefinition> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    tagline: 'For a single menu, flyer or business card.',
    prices: { month: 999, year: 9588, yearMonthly: 799 },
    limits: {
      dynamicCodes: 2,
      staticCodes: 100,
      scansPerMonth: 10_000,
      seats: 1,
      bulkRows: 0,
      customDomains: 0,
      analyticsDays: 30,
      storageBytes: 100 * MB,
    },
    features: {
      analytics: 'basic',
      csvExport: false,
      folders: true,
      templates: true,
      passwordExpiry: false,
      utmPixels: false,
      smartRedirects: false,
      customDomain: false,
      customSlug: false,
      prioritySupport: false,
      removeBranding: false,
      bulk: false,
    },
    highlights: [
      '2 dynamic QR codes',
      '100 static QR codes',
      '10,000 scans / month',
      'Basic analytics (30 days)',
      'PNG, SVG, PDF & EPS downloads',
      '100 MB file storage',
    ],
  },
  advanced: {
    id: 'advanced',
    name: 'Advanced',
    tagline: 'For growing businesses running campaigns.',
    prices: { month: 1999, year: 19188, yearMonthly: 1599 },
    limits: {
      dynamicCodes: 50,
      staticCodes: 1_000,
      scansPerMonth: null,
      seats: 2,
      bulkRows: 100,
      customDomains: 0,
      analyticsDays: 366,
      storageBytes: 1 * GB,
    },
    features: {
      analytics: 'full',
      csvExport: true,
      folders: true,
      templates: true,
      passwordExpiry: true,
      utmPixels: true,
      smartRedirects: false,
      customDomain: false,
      customSlug: false,
      prioritySupport: false,
      removeBranding: true,
      bulk: true,
    },
    highlights: [
      '50 dynamic QR codes',
      '1,000 static QR codes',
      'Unlimited scans',
      'Full analytics + CSV export',
      'Password, expiry & scan limits',
      'UTM builder & tracking pixels',
      'Bulk creation (100 rows)',
      '2 team seats',
      '1 GB file storage',
    ],
    recommended: true,
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    tagline: 'For agencies and multi-location brands.',
    prices: { month: 3599, year: 34788, yearMonthly: 2899 },
    limits: {
      dynamicCodes: 250,
      staticCodes: null,
      scansPerMonth: null,
      seats: 5,
      bulkRows: 500,
      customDomains: 1,
      analyticsDays: 366,
      storageBytes: 5 * GB,
    },
    features: {
      analytics: 'full',
      csvExport: true,
      folders: true,
      templates: true,
      passwordExpiry: true,
      utmPixels: true,
      smartRedirects: true,
      customDomain: true,
      customSlug: true,
      prioritySupport: true,
      removeBranding: true,
      bulk: true,
    },
    highlights: [
      '250 dynamic QR codes',
      'Unlimited static QR codes',
      'Smart redirects (geo, device, language, schedule, A/B)',
      'Custom short-link domain',
      'Custom slugs',
      'Bulk creation (500 rows)',
      '5 team seats',
      'Priority support',
      '5 GB file storage',
    ],
  },
};

/**
 * Limits/features when nothing is active (trial or subscription ended). The workspace is locked then (402
 * `plan_expired` on every workspace endpoint except billing, the account and support), so these only matter for
 * display.
 */
export const NONE_LIMITS: PlanLimits = {
  dynamicCodes: 0,
  staticCodes: 0,
  scansPerMonth: 0,
  seats: 0,
  bulkRows: 0,
  customDomains: 0,
  analyticsDays: 30,
  storageBytes: 0,
};

export const NONE_FEATURES: PlanFeatures = {
  analytics: 'basic',
  csvExport: false,
  folders: false,
  templates: false,
  passwordExpiry: false,
  utmPixels: false,
  smartRedirects: false,
  customDomain: false,
  customSlug: false,
  prioritySupport: false,
  removeBranding: false,
  bulk: false,
};

export const PLAN_RANK: Record<EffectivePlanId, number> = {
  none: 0,
  starter: 1,
  advanced: 2,
  professional: 3,
};

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

export function planName(plan: EffectivePlanId): string {
  return plan === 'none' ? 'No plan' : PLANS[plan].name;
}

export function limitsOf(plan: EffectivePlanId): PlanLimits {
  return plan === 'none' ? NONE_LIMITS : PLANS[plan].limits;
}

export function featuresOf(plan: EffectivePlanId): PlanFeatures {
  return plan === 'none' ? NONE_FEATURES : PLANS[plan].features;
}

/** Subscription details exposed to the client. */
export interface PlanSubscriptionInfo {
  status: string;
  interval: BillingInterval;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
}

/** Effective plan of an org (`Me.plan`, `GET /billing`). */
export interface PlanInfo {
  plan: EffectivePlanId;
  source: PlanSource;
  /** ms epoch; null when the org never had a trial. */
  trialEndsAt: number | null;
  limits: PlanLimits;
  features: PlanFeatures;
  subscription: PlanSubscriptionInfo | null;
  /**
   * Only when plan is 'none': when access ended (ms epoch). orgs.expired_at when the cron has recorded it, else the
   * best estimate (trial end or the latest subscription period end; the worker backdates it at most 30 days, the same
   * value its cron will record). null for active plans. It is the start of the retention period; whether it is also
   * the real end of the plan says `expiredAtExact`.
   */
  expiredAt: number | null;
  /**
   * True only when `expiredAt` is the real end of the plan (a trial end, a subscription period end, or the moment an
   * admin change took access away). False when it is an estimate: backdated at most 30 days for workspaces that ended
   * long before (EXPIRY_BACKDATE_LIMIT_DAYS in the worker), or "when we noticed" because the real end is unknown (e.g.
   * a subscription revoked mid-period). False for active plans. Only say "ended on <date>" when this is true.
   * Always sent by the API (typed optional so older fixtures compile).
   */
  expiredAtExact?: boolean;
  /**
   * Only when plan is 'none': the LAST UTC calendar day on which the workspace's data is still kept, as ms epoch of
   * 00:00:00.000 UTC of that day (dataKeptUntilDay = startOfUtcDay(dataDeletionAt)): the UTC day on which
   * DATA_RETENTION_AFTER_EXPIRY_DAYS after `expiredAt` run out, or a later day already promised in a deletion email.
   * Nothing is deleted before that whole UTC day is over. THE date to show people: formatUtcDate(dataKeptUntil) —
   * "kept until the end of <date> (UTC)" — never in local time. null for active plans. Always sent by the API (typed
   * optional so older fixtures compile).
   */
  dataKeptUntil?: number | null;
  /**
   * Only when plan is 'none': when the retention period runs out (ms epoch) = expiredAt + DATA_RETENTION_AFTER_EXPIRY_DAYS,
   * or the start (00:00 UTC) of a later last day already promised in a deletion email (retentionRunsOut). Its UTC day
   * is `dataKeptUntil` (always startOfUtcDay(dataDeletionAt)) and is still kept IN FULL: nothing is deleted before
   * dataKeptUntil + 1 day, and the daily cron (09:00 UTC) deletes at its first run from then on, once the final warning
   * was delivered at least a day earlier. Do not show this instant to people; show `dataKeptUntil` as a UTC date. For a
   * countdown to the deletion use dataKeptUntil + 1 day.
   */
  dataDeletionAt: number | null;
}

/** Anything with limits+features (a PlanInfo, or a bare plan id). */
export type PlanLike = EffectivePlanId | Pick<PlanInfo, 'limits' | 'features'>;

function resolve(plan: PlanLike): Pick<PlanInfo, 'limits' | 'features'> {
  return typeof plan === 'string' ? { limits: limitsOf(plan), features: featuresOf(plan) } : plan;
}

/** Whether a plan includes a feature (`analytics` → true unless 'none'). */
export function canUse(plan: PlanLike, feature: FeatureKey): boolean {
  const f = resolve(plan).features[feature];
  return typeof f === 'boolean' ? f : f !== 'none';
}

/** Numeric limit for a plan; null = unlimited. */
export function limitFor(plan: PlanLike, key: LimitKey): number | null {
  return resolve(plan).limits[key];
}

/** True when `current + adding` stays within `limit` (null = unlimited). */
export function withinLimit(limit: number | null, current: number, adding = 1): boolean {
  return limit === null || current + adding <= limit;
}

/** `"50"` / `"Unlimited"`. */
export function formatLimit(limit: number | null): string {
  return limit === null ? 'Unlimited' : limit.toLocaleString('en-US');
}

/** Storage sizes for plan tables and meters: `100 MB`, `1 GB`, `5 GB`, `1.5 GB` (binary units, like formatBytes). */
export function formatStorage(bytes: number | null): string {
  if (bytes === null) return 'Unlimited';
  if (bytes >= GB) return `${Math.round((bytes / GB) * 10) / 10} GB`;
  if (bytes >= MB) return `${Math.round((bytes / MB) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** A limit value in its natural unit (`file storage` → `1 GB`, everything else → `formatLimit`). */
export function formatLimitValue(key: LimitKey, value: number | null): string {
  return key === 'storageBytes' ? formatStorage(value) : formatLimit(value);
}

/** Human names for limits (used in upgrade dialogs and 402 messages). */
export const LIMIT_LABELS: Record<LimitKey, string> = {
  dynamicCodes: 'dynamic QR codes',
  staticCodes: 'static QR codes',
  scansPerMonth: 'scans per month',
  seats: 'team seats',
  bulkRows: 'rows per bulk upload',
  customDomains: 'custom domains',
  storageBytes: 'file storage',
};

/** Human names for features (upgrade dialog, feature gates). */
export const FEATURE_LABELS: Record<FeatureKey, string> = {
  analytics: 'Analytics',
  csvExport: 'CSV export',
  folders: 'Folders',
  templates: 'Saved designs & brand kit',
  passwordExpiry: 'Password, expiry & scan limits',
  utmPixels: 'UTM builder & tracking pixels',
  smartRedirects: 'Smart redirects',
  customDomain: 'Custom domain',
  customSlug: 'Custom short-link slug',
  prioritySupport: 'Priority support',
  removeBranding: 'Remove branding',
  bulk: 'Bulk creation',
};

/** Cheapest plan that unlocks a feature (for "Available on Advanced" hints). */
export function minimumPlanFor(feature: FeatureKey): PlanId | null {
  for (const id of PLAN_IDS) {
    if (canUse(id, feature) && (feature !== 'analytics' || PLANS[id].features.analytics === 'full'))
      return id;
  }
  return null;
}

/** Cheapest plan whose limit fits `needed`. */
export function minimumPlanForLimit(key: LimitKey, needed: number): PlanId | null {
  for (const id of PLAN_IDS) {
    if (withinLimit(PLANS[id].limits[key], 0, needed)) return id;
  }
  return null;
}

/** Price in cents for a plan & interval. */
export function priceFor(plan: PlanId, interval: BillingInterval): number {
  return PLANS[plan].prices[interval];
}

// ───────────────────────── Effective plan resolution ─────────────────────────

/** Org fields needed to resolve the plan (camelCase; map DB rows before calling). */
export interface EffectivePlanOrg {
  planOverride?: string | null;
  trialEndsAt?: number | null;
  /** orgs.expired_at: when the workspace was first seen without an active plan (set by the daily cron). */
  expiredAt?: number | null;
  /** orgs.expired_at_exact: the recorded expiredAt is the real end of the plan (not an estimate). Unknown = false. */
  expiredAtExact?: boolean | null;
  /**
   * orgs.data_kept_until: the last UTC day (00:00 UTC ms) already promised to the owners in a deletion email; the
   * workspace's dataKeptUntil is never earlier than this.
   */
  dataKeptUntil?: number | null;
}

/**
 * After a workspace's plan ends (trial over without paying, or subscription ended), everything stops: dynamic codes
 * show an "expired" page, hosted files stop being served and the dashboard is locked except billing, data export and
 * support. Renewing within this many days restores everything; after it, the cron deletes the workspace's data.
 */
export const DATA_RETENTION_AFTER_EXPIRY_DAYS = 365;

/**
 * Owners and admins of an expired workspace get three emails: "plan ended" when it expires, then a warning this many
 * days before the deletion, and a last one DATA_DELETION_FINAL_WARNING_DAYS before it.
 */
export const DATA_DELETION_WARNING_DAYS = 30;
export const DATA_DELETION_FINAL_WARNING_DAYS = 7;

/** When the retention period of a workspace that expired at `expiredAt` runs out (expiredAt + 365 days, exact ms). */
export function dataDeletionTime(expiredAt: number): number {
  return expiredAt + DATA_RETENTION_AFTER_EXPIRY_DAYS * 86_400_000;
}

/**
 * The last UTC calendar day (00:00 UTC ms) on which the data of a workspace that expired at `expiredAt` is kept: the
 * UTC day on which its retention period runs out, or `promised` (a later last day already stated in a deletion email)
 * when that is later. The data is kept for that whole UTC day; the cron may delete it from the next UTC day on
 * (PlanInfo.dataKeptUntil / dataDeletionAt; the worker's wipe guard uses the same rule).
 */
export function dataKeptUntilDay(expiredAt: number, promised?: number | null): number {
  return startOfUtcDay(retentionRunsOut(expiredAt, promised));
}

/**
 * When the retention period of a workspace that expired at `expiredAt` runs out (PlanInfo.dataDeletionAt):
 * expiredAt + DATA_RETENTION_AFTER_EXPIRY_DAYS, or the start (00:00 UTC) of a later last day already `promised` in a
 * deletion email. Its UTC day is the last day kept: startOfUtcDay(retentionRunsOut(…)) === dataKeptUntilDay(…).
 */
export function retentionRunsOut(expiredAt: number, promised?: number | null): number {
  const computed = dataDeletionTime(expiredAt);
  return promised ? Math.max(computed, startOfUtcDay(promised)) : computed;
}

/** Subscription fields needed to resolve the plan. */
export interface EffectivePlanSubscription {
  plan: string;
  interval: string;
  /** Polar status: incomplete|trialing|active|past_due|canceled|unpaid|revoked */
  status: string;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean | number;
}

/** Statuses that grant access (past_due = grace period). */
export const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

/** Whether a subscription currently grants its plan. */
export function subscriptionGrantsAccess(sub: EffectivePlanSubscription, now: number = Date.now()): boolean {
  if (!isPlanId(sub.plan)) return false;
  if ((ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status)) return true;
  // canceled at period end: keeps access until the period is over
  return sub.status === 'canceled' && sub.currentPeriodEnd !== null && sub.currentPeriodEnd > now;
}

function toSubscriptionInfo(sub: EffectivePlanSubscription): PlanSubscriptionInfo {
  return {
    status: sub.status,
    interval: sub.interval === 'year' ? 'year' : 'month',
    currentPeriodEnd: sub.currentPeriodEnd ?? null,
    cancelAtPeriodEnd: sub.status === 'canceled' || !!sub.cancelAtPeriodEnd,
  };
}

function build(
  plan: EffectivePlanId,
  source: PlanSource,
  org: EffectivePlanOrg,
  sub: EffectivePlanSubscription | null,
  expiry: ExpiryEstimate | null = null,
): PlanInfo {
  const ended = plan === 'none' && expiry !== null;
  // The retention period runs out 365 days after the end, or at the start of a later last day already promised.
  const runsOut = ended ? retentionRunsOut(expiry.at, org.dataKeptUntil) : null;
  return {
    plan,
    source,
    trialEndsAt: org.trialEndsAt ?? null,
    limits: limitsOf(plan),
    features: featuresOf(plan),
    subscription: sub ? toSubscriptionInfo(sub) : null,
    expiredAt: ended ? expiry.at : null,
    expiredAtExact: ended ? expiry.exact : false,
    dataKeptUntil: runsOut === null ? null : startOfUtcDay(runsOut),
    dataDeletionAt: runsOut,
  };
}

/** When a workspace's plan ended, and whether that is the real end or only an estimate (PlanInfo.expiredAtExact). */
export interface ExpiryEstimate {
  at: number;
  exact: boolean;
}

/**
 * When an org without an active plan lost access: the recorded orgs.expired_at (exact when recorded as exact), else
 * the latest of the trial end and every subscription's period end (exact), capped at `now` (then only an estimate:
 * e.g. a subscription revoked before its period end), else `now` (estimate: nothing is known).
 */
export function estimateExpiry(
  org: EffectivePlanOrg,
  subscriptions: readonly EffectivePlanSubscription[],
  now: number = Date.now(),
): ExpiryEstimate {
  if (org.expiredAt) return { at: org.expiredAt, exact: org.expiredAtExact === true };
  const ends = [org.trialEndsAt ?? 0, ...subscriptions.map((s) => s.currentPeriodEnd ?? 0)].filter((t) => t > 0);
  if (!ends.length) return { at: now, exact: false };
  const latest = Math.max(...ends);
  return latest <= now ? { at: latest, exact: true } : { at: now, exact: false };
}

/**
 * When an org without an active plan lost access: the recorded orgs.expired_at, else the latest of the trial end and
 * every subscription's period end (capped at `now`), else `now`. (estimateExpiry also says whether it is exact.)
 */
export function estimateExpiredAt(
  org: EffectivePlanOrg,
  subscriptions: readonly EffectivePlanSubscription[],
  now: number = Date.now(),
): number {
  return estimateExpiry(org, subscriptions, now).at;
}

/**
 * Resolves an org's effective plan (SPEC §3):
 * 1. `planOverride` → that plan (source 'override');
 * 2. best subscription with status active|trialing|past_due, or canceled but still inside its paid period
 *    (source 'subscription'); the highest plan wins, ties → latest period end;
 * 3. `trialEndsAt > now` → Advanced limits (source 'trial');
 * 4. otherwise 'none'.
 */
export function getEffectivePlan(
  org: EffectivePlanOrg,
  subscriptions: readonly EffectivePlanSubscription[],
  now: number = Date.now(),
): PlanInfo {
  const granting = subscriptions
    .filter((s) => subscriptionGrantsAccess(s, now))
    .sort(
      (a, b) =>
        PLAN_RANK[b.plan as PlanId] - PLAN_RANK[a.plan as PlanId] ||
        (b.currentPeriodEnd ?? 0) - (a.currentPeriodEnd ?? 0),
    );
  const best = granting[0] ?? null;

  if (org.planOverride && isPlanId(org.planOverride)) return build(org.planOverride, 'override', org, best);
  if (best) return build(best.plan as PlanId, 'subscription', org, best);
  if (org.trialEndsAt && org.trialEndsAt > now) return build(TRIAL_PLAN, 'trial', org, null);
  return build('none', 'none', org, null, estimateExpiry(org, subscriptions, now));
}

/**
 * True when a PlanInfo computed earlier (e.g. a cached copy) can be seen to have run out by now from its own dates: a
 * trial whose end has passed, or a subscription canceled at period end whose paid period is over. Override and
 * active / trialing / past_due subscriptions never lapse this way (only a new event changes them).
 */
export function planLapsed(
  plan: Pick<PlanInfo, 'plan' | 'source' | 'trialEndsAt' | 'subscription'>,
  now: number = Date.now(),
): boolean {
  if (plan.plan === 'none') return false;
  if (plan.source === 'trial') return plan.trialEndsAt === null || plan.trialEndsAt <= now;
  if (plan.source === 'subscription') {
    const sub = plan.subscription;
    return !!sub && sub.status === 'canceled' && (sub.currentPeriodEnd ?? 0) <= now;
  }
  return false;
}

/** Whole days left in the trial (rounded up), 0 when over or not trialing. */
export function trialDaysLeft(
  plan: Pick<PlanInfo, 'source' | 'trialEndsAt'>,
  now: number = Date.now(),
): number {
  if (plan.source !== 'trial' || !plan.trialEndsAt) return 0;
  return Math.max(0, Math.ceil((plan.trialEndsAt - now) / 86_400_000));
}

/**
 * True when the workspace's plan has ended (trial over without paying, or the subscription ended): its dynamic codes
 * show an expired page, its files are not served and the dashboard is locked (API: 402 `plan_expired`).
 */
export function isExpired(plan: Pick<PlanInfo, 'plan'>): boolean {
  return plan.plan === 'none';
}
