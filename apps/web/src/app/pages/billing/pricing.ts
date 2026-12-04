/**
 * Billing copy and price formatting (pure; tested in apps/web/test/billing.test.ts).
 * Prices always come from the shared PLANS table or the server's `prices` (USD cents) — never hard-coded here.
 */
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  PLANS,
  planName,
  trialDaysLeft,
  type BillingInterval,
  type PlanId,
  type PlanInfo,
  type PlanPrices,
} from '@qrforge/shared';
import { PLAN_ENDED_TITLE, retentionPeriod } from '../../shell/planLock';

const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const USD_WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/** USD from cents: 999 → '$9.99'; whole dollars drop the cents when `trim` (2400 → '$24'). */
export function formatUsd(cents: number, trim = false): string {
  if (!Number.isFinite(cents)) return '—';
  return trim && cents % 100 === 0 ? USD_WHOLE.format(cents / 100) : USD.format(cents / 100);
}

export function pricesFor(plan: PlanId, server?: Partial<Record<PlanId, PlanPrices>>): PlanPrices {
  return server?.[plan] ?? PLANS[plan].prices;
}

/** Price shown big on the card, per month: yearly → the yearly total expressed per month. */
export function monthlyDisplayCents(prices: PlanPrices, interval: BillingInterval): number {
  return interval === 'year' ? prices.yearMonthly : prices.month;
}

/** What a year costs less when paying yearly (never negative). */
export function yearlySavingsCents(prices: PlanPrices): number {
  return Math.max(0, prices.month * 12 - prices.year);
}

/** 'Billed $95.88 yearly · you save $24' / 'Billed monthly'. */
export function billedLine(prices: PlanPrices, interval: BillingInterval): string {
  if (interval === 'month') return 'Billed monthly';
  const save = yearlySavingsCents(prices);
  return `Billed ${formatUsd(prices.year)} yearly${save > 0 ? ` · you save ${formatUsd(save, true)}` : ''}`;
}

/** Largest yearly discount across plans, as a whole percent (for the "Yearly · save 20%" toggle). */
export function yearlyDiscountPercent(prices: Record<PlanId, PlanPrices>): number {
  let best = 0;
  for (const p of Object.values(prices)) {
    if (p.month > 0) best = Math.max(best, 1 - p.year / (p.month * 12));
  }
  return Math.round(best * 100);
}

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export function formatDate(ms: number | null | undefined): string {
  return ms ? DATE.format(ms) : '';
}

/** True when this card is the org's current paid plan and interval. */
export function isCurrentPlan(plan: PlanInfo, id: PlanId, interval: BillingInterval): boolean {
  return (
    plan.plan === id &&
    (plan.source === 'override' ||
      (plan.source === 'subscription' && plan.subscription?.interval === interval))
  );
}

/**
 * Whether the org has a Polar subscription that is still billing (active, trialing or past_due), so plan changes
 * must go through the portal. Matches the server, which refuses a new checkout (409) while such a subscription
 * exists. A subscription cancelled at the period end keeps status 'active' until then: it still counts, and the
 * portal is where it can be reopened or changed. (`cancelAtPeriodEnd` is not used: it is also true for 'canceled'.)
 */
export function hasActiveSubscription(plan: PlanInfo): boolean {
  const status = plan.subscription?.status;
  return !!status && (ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/** Whether that still-billing subscription is set to end at the period end (it can be reopened in the portal). */
export function subscriptionEnding(plan: PlanInfo): boolean {
  return hasActiveSubscription(plan) && !!plan.subscription?.cancelAtPeriodEnd;
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'info';

export interface PlanStatus {
  title: string;
  detail: string;
  tone: StatusTone;
}

/** Headline + one line of detail for the current-plan card. */
export function planStatus(plan: PlanInfo, now: number = Date.now()): PlanStatus {
  const name = planName(plan.plan);
  const sub = plan.subscription;
  switch (plan.source) {
    case 'trial': {
      const left = trialDaysLeft(plan, now);
      return {
        title: `Free trial · ${name} features`,
        detail:
          left <= 1
            ? `Your trial ends today${plan.trialEndsAt ? ` (${formatDate(plan.trialEndsAt)})` : ''}. Choose a plan to keep your dynamic codes working.`
            : `${left} days left, until ${formatDate(plan.trialEndsAt)}. No card needed until you choose a plan.`,
        tone: left <= 3 ? 'warning' : 'info',
      };
    }
    case 'subscription': {
      const interval = sub?.interval === 'year' ? 'yearly' : 'monthly';
      const end = formatDate(sub?.currentPeriodEnd);
      if (sub?.status === 'past_due') {
        return {
          title: `${name} · billed ${interval}`,
          detail: 'Your last payment did not go through. Update your payment method to keep your plan.',
          tone: 'danger',
        };
      }
      if (sub?.cancelAtPeriodEnd) {
        return {
          title: `${name} · billed ${interval}`,
          detail: end
            ? `Cancelled. Your plan stays active until ${end}.`
            : 'Cancelled at the end of this period.',
          tone: 'warning',
        };
      }
      return {
        title: `${name} · billed ${interval}`,
        detail: end ? `Renews on ${end}.` : 'Active.',
        tone: 'success',
      };
    }
    case 'override':
      return {
        title: `${name}`,
        detail: 'Your plan was set up by our team. Contact us if you have questions about it.',
        tone: 'success',
      };
    default:
      return {
        title: PLAN_ENDED_TITLE,
        detail: `Dynamic codes show an “expired” page and the dashboard is locked until you renew. Your data is kept for ${retentionPeriod()} after the plan ends.`,
        tone: 'danger',
      };
  }
}

/** Label for a plan card's button. */
export function planCtaLabel(plan: PlanInfo, id: PlanId, interval: BillingInterval): string {
  if (isCurrentPlan(plan, id, interval)) return 'Current plan';
  if (plan.plan === id && plan.source === 'subscription') {
    return interval === 'year' ? 'Switch to yearly' : 'Switch to monthly';
  }
  const rank = { starter: 1, advanced: 2, professional: 3 } as const;
  if (plan.source === 'subscription' && plan.plan !== 'none') {
    return rank[id] > rank[plan.plan] ? `Upgrade to ${PLANS[id].name}` : `Switch to ${PLANS[id].name}`;
  }
  return `Choose ${PLANS[id].name}`;
}
