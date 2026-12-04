import { PLANS, getEffectivePlan, type PlanInfo } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  billedLine,
  formatUsd,
  hasActiveSubscription,
  isCurrentPlan,
  monthlyDisplayCents,
  planCtaLabel,
  planStatus,
  pricesFor,
  subscriptionEnding,
  yearlyDiscountPercent,
  yearlySavingsCents,
} from '../src/app/pages/billing/pricing';

const NOW = Date.UTC(2026, 8, 26, 12);
const DAY = 86_400_000;

function subscribed(
  plan: 'starter' | 'advanced' | 'professional',
  extra: Partial<{ interval: string; status: string; cancel: boolean }> = {},
): PlanInfo {
  return getEffectivePlan(
    {},
    [
      {
        plan,
        interval: extra.interval ?? 'year',
        status: extra.status ?? 'active',
        currentPeriodEnd: NOW + 30 * DAY,
        cancelAtPeriodEnd: extra.cancel ?? false,
      },
    ],
    NOW,
  );
}

describe('price formatting', () => {
  it('formats cents as USD, trimming whole dollars when asked', () => {
    expect(formatUsd(999)).toBe('$9.99');
    expect(formatUsd(34788)).toBe('$347.88');
    expect(formatUsd(2400)).toBe('$24.00');
    expect(formatUsd(2400, true)).toBe('$24');
    expect(formatUsd(2401, true)).toBe('$24.01');
    expect(formatUsd(Number.NaN)).toBe('—');
  });

  it('matches the pricing mockup for every plan, straight from the shared PLANS table', () => {
    expect(billedLine(PLANS.starter.prices, 'year')).toBe('Billed $95.88 yearly · you save $24');
    expect(billedLine(PLANS.advanced.prices, 'year')).toBe('Billed $191.88 yearly · you save $48');
    expect(billedLine(PLANS.professional.prices, 'year')).toBe('Billed $347.88 yearly · you save $84');
    expect(billedLine(PLANS.starter.prices, 'month')).toBe('Billed monthly');
    expect(formatUsd(monthlyDisplayCents(PLANS.starter.prices, 'year'))).toBe('$7.99');
    expect(formatUsd(monthlyDisplayCents(PLANS.starter.prices, 'month'))).toBe('$9.99');
    expect(formatUsd(monthlyDisplayCents(PLANS.professional.prices, 'year'))).toBe('$28.99');
  });

  it('computes savings and the headline discount', () => {
    expect(yearlySavingsCents({ month: 1000, year: 13000, yearMonthly: 1083 })).toBe(0);
    expect(yearlySavingsCents(PLANS.advanced.prices)).toBe(4800);
    const all = {
      starter: PLANS.starter.prices,
      advanced: PLANS.advanced.prices,
      professional: PLANS.professional.prices,
    };
    expect(yearlyDiscountPercent(all)).toBe(20);
  });

  it('prefers server prices and falls back to the shared table', () => {
    const server = { starter: { month: 1, year: 2, yearMonthly: 3 } };
    expect(pricesFor('starter', server)).toEqual({ month: 1, year: 2, yearMonthly: 3 });
    expect(pricesFor('advanced', server)).toBe(PLANS.advanced.prices);
    expect(pricesFor('advanced')).toBe(PLANS.advanced.prices);
  });
});

describe('plan status', () => {
  it('describes a trial with days left', () => {
    const trial = getEffectivePlan({ trialEndsAt: NOW + 5 * DAY }, [], NOW);
    const s = planStatus(trial, NOW);
    expect(s.title).toBe('Free trial · Advanced features');
    expect(s.detail).toMatch(/^5 days left, until Oct 1, 2026/);
    expect(s.tone).toBe('info');
    expect(planStatus(getEffectivePlan({ trialEndsAt: NOW + 2 * DAY }, [], NOW), NOW).tone).toBe('warning');
    expect(planStatus(getEffectivePlan({ trialEndsAt: NOW + 3600_000 }, [], NOW), NOW).detail).toMatch(
      /ends today/,
    );
  });

  it('describes renewals, cancellations and failed payments', () => {
    expect(planStatus(subscribed('advanced'), NOW)).toMatchObject({
      title: 'Advanced · billed yearly',
      detail: 'Renews on Oct 26, 2026.',
      tone: 'success',
    });
    expect(planStatus(subscribed('starter', { interval: 'month', cancel: true }), NOW)).toMatchObject({
      title: 'Starter · billed monthly',
      detail: 'Cancelled. Your plan stays active until Oct 26, 2026.',
      tone: 'warning',
    });
    expect(planStatus(subscribed('professional', { status: 'past_due' }), NOW).tone).toBe('danger');
  });

  it('describes overrides and expired workspaces', () => {
    expect(planStatus(getEffectivePlan({ planOverride: 'professional' }, [], NOW), NOW).title).toBe(
      'Professional',
    );
    const none = planStatus(getEffectivePlan({ trialEndsAt: NOW - DAY }, [], NOW), NOW);
    expect(none.title).toBe('Your plan has ended');
    expect(none.detail).toContain('“expired” page');
    expect(none.detail).toContain('kept for 1 year');
    expect(none.detail).not.toMatch(/paused/);
    expect(none.tone).toBe('danger');
  });
});

describe('plan cards', () => {
  it('marks the current plan only for the same interval (or any interval for overrides)', () => {
    const adv = subscribed('advanced', { interval: 'year' });
    expect(isCurrentPlan(adv, 'advanced', 'year')).toBe(true);
    expect(isCurrentPlan(adv, 'advanced', 'month')).toBe(false);
    expect(isCurrentPlan(adv, 'starter', 'year')).toBe(false);
    const trial = getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW);
    expect(isCurrentPlan(trial, 'advanced', 'year')).toBe(false);
    const override = getEffectivePlan({ planOverride: 'starter' }, [], NOW);
    expect(isCurrentPlan(override, 'starter', 'month')).toBe(true);
  });

  it('labels the buttons plainly', () => {
    const trial = getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW);
    expect(planCtaLabel(trial, 'advanced', 'year')).toBe('Choose Advanced');
    const adv = subscribed('advanced', { interval: 'month' });
    expect(planCtaLabel(adv, 'advanced', 'month')).toBe('Current plan');
    expect(planCtaLabel(adv, 'advanced', 'year')).toBe('Switch to yearly');
    expect(planCtaLabel(adv, 'professional', 'month')).toBe('Upgrade to Professional');
    expect(planCtaLabel(adv, 'starter', 'month')).toBe('Switch to Starter');
  });

  it('knows when plan changes must go through the portal', () => {
    expect(hasActiveSubscription(subscribed('advanced'))).toBe(true);
    expect(hasActiveSubscription(subscribed('advanced', { status: 'trialing' }))).toBe(true);
    expect(hasActiveSubscription(subscribed('advanced', { status: 'past_due' }))).toBe(true);
    expect(hasActiveSubscription(getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW))).toBe(false);
    expect(hasActiveSubscription(getEffectivePlan({ trialEndsAt: NOW - DAY }, [], NOW))).toBe(false);
  });

  it('sends a subscription cancelled at the period end to the portal, like the server does (BILL-3)', () => {
    // Polar keeps status 'active' with cancel_at_period_end until the period is over. The server still counts it
    // (status IN active/trialing/past_due) and answers a new checkout with 409, so the cards must use the portal.
    const ending = subscribed('advanced', { interval: 'month', cancel: true });
    expect(ending.subscription).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    expect(hasActiveSubscription(ending)).toBe(true);
    expect(subscriptionEnding(ending)).toBe(true);
    expect(subscriptionEnding(subscribed('advanced'))).toBe(false);

    // Really cancelled (status 'canceled'), with paid time left: the server lets a checkout through, so do we.
    const canceled = subscribed('advanced', { status: 'canceled' });
    expect(canceled.source).toBe('subscription');
    expect(hasActiveSubscription(canceled)).toBe(false);
    expect(subscriptionEnding(canceled)).toBe(false);

    // A plan set by our team on top of a paying subscription: a checkout would still be refused.
    const override = getEffectivePlan(
      { planOverride: 'professional' },
      [
        {
          plan: 'starter',
          interval: 'year',
          status: 'active',
          currentPeriodEnd: NOW + DAY,
          cancelAtPeriodEnd: 0,
        },
      ],
      NOW,
    );
    expect(hasActiveSubscription(override)).toBe(true);
  });
});
