import { describe, expect, it } from 'vitest';
import {
  NONE_LIMITS,
  PLANS,
  canUse,
  formatLimitValue,
  formatStorage,
  getEffectivePlan,
  limitFor,
  minimumPlanFor,
  trialDaysLeft,
  withinLimit,
  type EffectivePlanSubscription,
} from '../src';

const NOW = Date.UTC(2026, 8, 26, 12);
const DAY = 86_400_000;

const sub = (over: Partial<EffectivePlanSubscription>): EffectivePlanSubscription => ({
  plan: 'starter',
  interval: 'month',
  status: 'active',
  currentPeriodEnd: NOW + 20 * DAY,
  cancelAtPeriodEnd: false,
  ...over,
});

describe('plan table', () => {
  it('matches the SPEC prices and limits', () => {
    expect(PLANS.starter.prices).toEqual({ month: 999, year: 9588, yearMonthly: 799 });
    expect(PLANS.advanced.prices).toEqual({ month: 1999, year: 19188, yearMonthly: 1599 });
    expect(PLANS.professional.prices).toEqual({ month: 3599, year: 34788, yearMonthly: 2899 });
    expect(limitFor('starter', 'dynamicCodes')).toBe(2);
    expect(limitFor('starter', 'scansPerMonth')).toBe(10_000);
    expect(limitFor('advanced', 'scansPerMonth')).toBeNull();
    expect(limitFor('professional', 'staticCodes')).toBeNull();
    expect(limitFor('professional', 'customDomains')).toBe(1);
    expect(limitFor('starter', 'bulkRows')).toBe(0);
  });

  it('feature flags', () => {
    expect(canUse('starter', 'analytics')).toBe(true);
    expect(PLANS.starter.features.analytics).toBe('basic');
    expect(canUse('starter', 'csvExport')).toBe(false);
    expect(canUse('advanced', 'passwordExpiry')).toBe(true);
    expect(canUse('advanced', 'smartRedirects')).toBe(false);
    expect(canUse('professional', 'smartRedirects')).toBe(true);
    expect(canUse('none', 'folders')).toBe(false);
    expect(minimumPlanFor('smartRedirects')).toBe('professional');
    expect(minimumPlanFor('utmPixels')).toBe('advanced');
    expect(minimumPlanFor('analytics')).toBe('advanced');
  });

  it('file storage: Starter 100 MB, Advanced 1 GB (also the trial), Professional 5 GB, none when expired', () => {
    expect(limitFor('starter', 'storageBytes')).toBe(100 * 1024 * 1024);
    expect(limitFor('advanced', 'storageBytes')).toBe(1024 ** 3);
    expect(limitFor('professional', 'storageBytes')).toBe(5 * 1024 ** 3);
    expect(NONE_LIMITS.storageBytes).toBe(0);
    expect(getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW).limits.storageBytes).toBe(1024 ** 3);
    expect(formatStorage(PLANS.starter.limits.storageBytes)).toBe('100 MB');
    expect(formatStorage(PLANS.advanced.limits.storageBytes)).toBe('1 GB');
    expect(formatStorage(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatStorage(2048)).toBe('2 KB');
    expect(formatLimitValue('storageBytes', 5 * 1024 ** 3)).toBe('5 GB');
    expect(formatLimitValue('dynamicCodes', 1000)).toBe('1,000');
  });

  it('withinLimit treats null as unlimited', () => {
    expect(withinLimit(null, 1_000_000)).toBe(true);
    expect(withinLimit(2, 1)).toBe(true);
    expect(withinLimit(2, 2)).toBe(false);
    expect(withinLimit(2, 0, 3)).toBe(false);
  });
});

describe('getEffectivePlan', () => {
  it('override wins over everything', () => {
    const p = getEffectivePlan(
      { planOverride: 'professional', trialEndsAt: NOW + DAY },
      [sub({ plan: 'starter' })],
      NOW,
    );
    expect(p.plan).toBe('professional');
    expect(p.source).toBe('override');
    expect(p.limits).toEqual(PLANS.professional.limits);
    // subscription details are still reported
    expect(p.subscription?.status).toBe('active');
  });

  it('ignores an invalid override', () => {
    const p = getEffectivePlan({ planOverride: 'gold', trialEndsAt: NOW + DAY }, [], NOW);
    expect(p.source).toBe('trial');
  });

  it('active subscription', () => {
    const p = getEffectivePlan(
      { trialEndsAt: NOW + DAY },
      [sub({ plan: 'advanced', interval: 'year' })],
      NOW,
    );
    expect(p).toMatchObject({ plan: 'advanced', source: 'subscription' });
    expect(p.subscription).toEqual({
      status: 'active',
      interval: 'year',
      currentPeriodEnd: NOW + 20 * DAY,
      cancelAtPeriodEnd: false,
    });
    expect(p.features).toEqual(PLANS.advanced.features);
  });

  it('trialing and past_due subscriptions count (grace)', () => {
    expect(getEffectivePlan({}, [sub({ status: 'trialing' })], NOW).plan).toBe('starter');
    expect(getEffectivePlan({}, [sub({ status: 'past_due', plan: 'professional' })], NOW).plan).toBe(
      'professional',
    );
  });

  it('canceled subscription keeps access until the period ends', () => {
    const inPeriod = getEffectivePlan({}, [sub({ status: 'canceled', currentPeriodEnd: NOW + DAY })], NOW);
    expect(inPeriod).toMatchObject({ plan: 'starter', source: 'subscription' });
    expect(inPeriod.subscription?.cancelAtPeriodEnd).toBe(true);
    const over = getEffectivePlan({}, [sub({ status: 'canceled', currentPeriodEnd: NOW - 1 })], NOW);
    expect(over).toMatchObject({ plan: 'none', source: 'none', subscription: null });
  });

  it('unpaid / revoked / incomplete do not count', () => {
    for (const status of ['unpaid', 'revoked', 'incomplete']) {
      expect(getEffectivePlan({}, [sub({ status })], NOW).plan).toBe('none');
    }
  });

  it('picks the highest plan when several subscriptions grant access', () => {
    const p = getEffectivePlan(
      {},
      [sub({ plan: 'starter' }), sub({ plan: 'professional' }), sub({ plan: 'advanced' })],
      NOW,
    );
    expect(p.plan).toBe('professional');
  });

  it('trial gives Advanced limits', () => {
    const p = getEffectivePlan({ trialEndsAt: NOW + 5 * DAY - 1000 }, [], NOW);
    expect(p).toMatchObject({
      plan: 'advanced',
      source: 'trial',
      trialEndsAt: NOW + 5 * DAY - 1000,
      subscription: null,
    });
    expect(trialDaysLeft(p, NOW)).toBe(5);
  });

  it('expired trial without subscription → none', () => {
    const p = getEffectivePlan({ trialEndsAt: NOW - 1 }, [], NOW);
    expect(p).toMatchObject({ plan: 'none', source: 'none', trialEndsAt: NOW - 1 });
    expect(p.limits.dynamicCodes).toBe(0);
    expect(p.features.analytics).toBe('basic');
    expect(trialDaysLeft(p, NOW)).toBe(0);
  });

  it('subscription wins over an active trial', () => {
    const p = getEffectivePlan({ trialEndsAt: NOW + DAY }, [sub({ plan: 'starter' })], NOW);
    expect(p).toMatchObject({ plan: 'starter', source: 'subscription' });
  });
});
