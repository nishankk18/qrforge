/**
 * Expiry hardening contracts (review of 2026-09-28): UTC "last day kept" dates (WIPE-04 / TRUTH-07), the exactness
 * of the end date (TRUTH-08), the ?org= link convention (TRUTH-05) and the brand tagline (TRUTH-09).
 */
import { describe, expect, it } from 'vitest';
import {
  BRAND,
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  ORG_QUERY_PARAM,
  dataKeptUntilDay,
  formatUtcDate,
  getEffectivePlan,
  planLapsed,
  retentionRunsOut,
  startOfUtcDay,
  workspaceAppUrl,
  type EffectivePlanSubscription,
} from '../src';

const DAY = 86_400_000;
const RETENTION = DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY;

describe('UTC calendar dates', () => {
  it('startOfUtcDay floors to 00:00 UTC', () => {
    expect(startOfUtcDay(Date.UTC(2027, 9, 3, 23, 59, 59, 999))).toBe(Date.UTC(2027, 9, 3));
    expect(startOfUtcDay(Date.UTC(2027, 9, 3))).toBe(Date.UTC(2027, 9, 3));
  });

  it('formatUtcDate shows the UTC day whatever the local zone (short by default, long for emails)', () => {
    const lateEvening = Date.UTC(2027, 9, 3, 23, 30); // already Oct 4 in Europe and Asia, still Oct 3 in UTC
    const earlyMorning = Date.UTC(2027, 9, 4, 0, 30); // still Oct 3 in the Americas, Oct 4 in UTC
    expect(formatUtcDate(lateEvening)).toBe('Oct 3, 2027');
    expect(formatUtcDate(earlyMorning)).toBe('Oct 4, 2027');
    expect(formatUtcDate(lateEvening, 'en-US', { month: 'long' })).toBe('October 3, 2027');
    expect(formatUtcDate(earlyMorning, 'de-DE', { month: 'long' })).toBe('4. Oktober 2027');
  });
});

describe('last day the data is kept (PlanInfo.dataKeptUntil / dataDeletionAt)', () => {
  it('is the UTC day on which the retention period runs out, kept in full', () => {
    const expiredAt = Date.UTC(2026, 9, 3, 5); // 05:00 UTC
    expect(dataKeptUntilDay(expiredAt)).toBe(Date.UTC(2027, 9, 3));
    const late = Date.UTC(2026, 9, 3, 23, 59);
    expect(dataKeptUntilDay(late)).toBe(Date.UTC(2027, 9, 3));
  });

  it('never earlier than a date already promised to the owners (a late final warning)', () => {
    const expiredAt = Date.UTC(2026, 9, 3, 5);
    expect(dataKeptUntilDay(expiredAt, Date.UTC(2027, 9, 12))).toBe(Date.UTC(2027, 9, 12));
    expect(dataKeptUntilDay(expiredAt, Date.UTC(2027, 9, 1))).toBe(Date.UTC(2027, 9, 3));
    expect(dataKeptUntilDay(expiredAt, Date.UTC(2027, 9, 12, 15))).toBe(Date.UTC(2027, 9, 12));
    expect(dataKeptUntilDay(expiredAt, null)).toBe(Date.UTC(2027, 9, 3));
  });

  it('PlanInfo carries both: when the retention runs out, and its UTC day (the last day kept, kept in full)', () => {
    const now = Date.UTC(2026, 9, 10, 12);
    const expiredAt = Date.UTC(2026, 9, 3, 5);
    const p = getEffectivePlan({ trialEndsAt: expiredAt }, [], now);
    expect(p.dataDeletionAt).toBe(expiredAt + RETENTION); // 2027-10-03 05:00 UTC
    expect(p.dataKeptUntil).toBe(Date.UTC(2027, 9, 3));
    expect(p.dataKeptUntil).toBe(startOfUtcDay(p.dataDeletionAt!));
    // a later last day promised by email moves both
    const promised = getEffectivePlan(
      { trialEndsAt: expiredAt, expiredAt, dataKeptUntil: Date.UTC(2027, 9, 12) },
      [],
      now,
    );
    expect(promised.dataKeptUntil).toBe(Date.UTC(2027, 9, 12));
    expect(promised.dataDeletionAt).toBe(Date.UTC(2027, 9, 12));
    expect(retentionRunsOut(expiredAt, Date.UTC(2027, 9, 12))).toBe(Date.UTC(2027, 9, 12));
    expect(retentionRunsOut(expiredAt, Date.UTC(2027, 9, 1))).toBe(expiredAt + RETENTION);
    const active = getEffectivePlan({ trialEndsAt: now + DAY }, [], now);
    expect(active).toMatchObject({ dataKeptUntil: null, dataDeletionAt: null, expiredAtExact: false });
  });
});

describe('PlanInfo.expiredAtExact', () => {
  const NOW = Date.UTC(2026, 9, 10, 12);
  const sub = (over: Partial<EffectivePlanSubscription>): EffectivePlanSubscription => ({
    plan: 'advanced',
    interval: 'month',
    status: 'canceled',
    currentPeriodEnd: NOW - 3 * DAY,
    cancelAtPeriodEnd: true,
    ...over,
  });

  it('true when the end is a real trial end or period end', () => {
    expect(getEffectivePlan({ trialEndsAt: NOW - 2 * DAY }, [], NOW).expiredAtExact).toBe(true);
    expect(getEffectivePlan({ trialEndsAt: NOW - 90 * DAY }, [sub({})], NOW)).toMatchObject({
      expiredAt: NOW - 3 * DAY,
      expiredAtExact: true,
    });
  });

  it('false when it is only an estimate (nothing known, or a subscription revoked mid-period)', () => {
    expect(getEffectivePlan({}, [], NOW)).toMatchObject({ expiredAt: NOW, expiredAtExact: false });
    expect(
      getEffectivePlan(
        { trialEndsAt: NOW - 90 * DAY },
        [sub({ status: 'revoked', currentPeriodEnd: NOW + 9 * DAY })],
        NOW,
      ),
    ).toMatchObject({ expiredAt: NOW, expiredAtExact: false });
  });

  it('a recorded expiry is exact only when recorded as exact', () => {
    const recorded = { trialEndsAt: NOW - 400 * DAY, expiredAt: NOW - 30 * DAY };
    expect(getEffectivePlan({ ...recorded, expiredAtExact: false }, [], NOW).expiredAtExact).toBe(false);
    expect(getEffectivePlan({ ...recorded, expiredAtExact: true }, [], NOW).expiredAtExact).toBe(true);
    expect(getEffectivePlan(recorded, [], NOW).expiredAtExact).toBe(false);
  });
});

describe('planLapsed (a cached PlanInfo re-checked against its own dates)', () => {
  const T = Date.UTC(2026, 9, 10, 12);
  const sub = (status: string, currentPeriodEnd: number): EffectivePlanSubscription => ({
    plan: 'starter',
    interval: 'month',
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd: status === 'canceled',
  });

  it('a trial past its end, or a canceled subscription past its paid period, has lapsed', () => {
    const trial = getEffectivePlan({ trialEndsAt: T + DAY }, [], T);
    expect(planLapsed(trial, T)).toBe(false);
    expect(planLapsed(trial, T + DAY)).toBe(true);
    const canceled = getEffectivePlan({}, [sub('canceled', T + DAY)], T);
    expect(canceled.plan).toBe('starter');
    expect(planLapsed(canceled, T + DAY - 1)).toBe(false);
    expect(planLapsed(canceled, T + DAY)).toBe(true);
  });

  it('overrides, running subscriptions and ended plans never lapse by date', () => {
    expect(planLapsed(getEffectivePlan({ planOverride: 'advanced' }, [], T), T + 999 * DAY)).toBe(false);
    expect(planLapsed(getEffectivePlan({}, [sub('active', T - DAY)], T), T + 30 * DAY)).toBe(false);
    expect(planLapsed(getEffectivePlan({}, [sub('past_due', T - DAY)], T), T + 30 * DAY)).toBe(false);
    expect(planLapsed(getEffectivePlan({ trialEndsAt: T - DAY }, [], T), T)).toBe(false);
  });
});

describe('links into a workspace (?org=)', () => {
  it('builds APP_URL/app/<path>?…&org=<orgId>', () => {
    expect(ORG_QUERY_PARAM).toBe('org');
    expect(workspaceAppUrl('https://qrforge.example/', '/billing', 'org_1')).toBe(
      'https://qrforge.example/app/billing?org=org_1',
    );
    expect(workspaceAppUrl('https://qrforge.example', '/settings', 'org 2', { tab: 'privacy' })).toBe(
      'https://qrforge.example/app/settings?tab=privacy&org=org+2',
    );
  });
});

describe('brand tagline', () => {
  it('no longer promises that codes keep working (they stop when a plan ends)', () => {
    expect(BRAND.tagline).toBe('Dynamic QR codes you can change after printing.');
    expect(BRAND.tagline).not.toMatch(/keep working/i);
  });
});
