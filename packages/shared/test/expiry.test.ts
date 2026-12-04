/**
 * Plan expiry & data retention (product rules of 2026-09-27): PlanInfo.expiredAt / dataDeletionAt, estimateExpiredAt,
 * the API allowlist of a locked workspace and the "static link codes can't be created any more" rule.
 */
import { describe, expect, it } from 'vitest';
import {
  CreateCodeInputSchema,
  DATA_DELETION_FINAL_WARNING_DAYS,
  DATA_DELETION_WARNING_DAYS,
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  DEFAULT_ERROR_MESSAGES,
  EXPIRED_WORKSPACE_ALLOWED_API,
  LEGACY_STATIC_TYPE_IDS,
  PLAN_EXPIRED_MESSAGE,
  QR_TYPES,
  QR_TYPE_IDS,
  QR_TYPE_SAMPLES,
  dataDeletionTime,
  dataKeptUntilDay,
  encodeStaticPayload,
  estimateExpiredAt,
  getEffectivePlan,
  isAllowedWhenExpired,
  isExpired,
  isLegacyStaticType,
  modeProblem,
  parseContent,
  startOfUtcDay,
  type EffectivePlanSubscription,
} from '../src';

const NOW = Date.UTC(2026, 8, 27, 12);
const DAY = 86_400_000;

const sub = (over: Partial<EffectivePlanSubscription>): EffectivePlanSubscription => ({
  plan: 'advanced',
  interval: 'month',
  status: 'active',
  currentPeriodEnd: NOW + 20 * DAY,
  cancelAtPeriodEnd: false,
  ...over,
});

describe('retention constants', () => {
  it('keeps data a year, warns 30 and 7 days before', () => {
    expect(DATA_RETENTION_AFTER_EXPIRY_DAYS).toBe(365);
    expect(DATA_DELETION_WARNING_DAYS).toBe(30);
    expect(DATA_DELETION_FINAL_WARNING_DAYS).toBe(7);
    expect(dataDeletionTime(NOW)).toBe(NOW + 365 * DAY);
  });
});

describe('estimateExpiredAt', () => {
  it('uses the recorded expiry when there is one', () => {
    expect(estimateExpiredAt({ expiredAt: NOW - 3 * DAY, trialEndsAt: NOW - 10 * DAY }, [], NOW)).toBe(
      NOW - 3 * DAY,
    );
  });

  it('else the trial end, for a trial that ran out', () => {
    expect(estimateExpiredAt({ trialEndsAt: NOW - 2 * DAY }, [], NOW)).toBe(NOW - 2 * DAY);
  });

  it('else the latest of the trial end and every subscription period end', () => {
    const subs = [
      sub({ status: 'canceled', currentPeriodEnd: NOW - 5 * DAY }),
      sub({ status: 'revoked', currentPeriodEnd: NOW - 40 * DAY }),
      sub({ status: 'unpaid', currentPeriodEnd: null }),
    ];
    expect(estimateExpiredAt({ trialEndsAt: NOW - 90 * DAY }, subs, NOW)).toBe(NOW - 5 * DAY);
  });

  it('never lies in the future (a subscription revoked mid-period ended now)', () => {
    const subs = [sub({ status: 'revoked', currentPeriodEnd: NOW + 12 * DAY })];
    expect(estimateExpiredAt({ trialEndsAt: NOW - 90 * DAY }, subs, NOW)).toBe(NOW);
  });

  it('now when nothing is known (no trial, no subscription)', () => {
    expect(estimateExpiredAt({}, [], NOW)).toBe(NOW);
    expect(estimateExpiredAt({ trialEndsAt: null, expiredAt: null }, [], NOW)).toBe(NOW);
  });
});

describe('PlanInfo.expiredAt / dataDeletionAt', () => {
  it('are null while a plan is active (trial, subscription, override, canceled in period)', () => {
    const cases = [
      getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW),
      getEffectivePlan({ trialEndsAt: NOW - DAY }, [sub({})], NOW),
      getEffectivePlan({ trialEndsAt: NOW - DAY }, [sub({ status: 'trialing' })], NOW),
      getEffectivePlan({ trialEndsAt: NOW - DAY }, [sub({ status: 'past_due' })], NOW),
      getEffectivePlan(
        { trialEndsAt: NOW - DAY },
        [sub({ status: 'canceled', currentPeriodEnd: NOW + DAY })],
        NOW,
      ),
      getEffectivePlan(
        { trialEndsAt: NOW - DAY, planOverride: 'starter', expiredAt: NOW - 50 * DAY },
        [],
        NOW,
      ),
    ];
    for (const p of cases) {
      expect(p.plan).not.toBe('none');
      expect(isExpired(p)).toBe(false);
      expect(p.expiredAt).toBeNull();
      expect(p.dataDeletionAt).toBeNull();
    }
  });

  it('a trial that ran out: estimated from the trial end until the cron records it', () => {
    const p = getEffectivePlan({ trialEndsAt: NOW - 2 * DAY }, [], NOW);
    expect(isExpired(p)).toBe(true);
    expect(p.expiredAt).toBe(NOW - 2 * DAY);
    // the 365 days run out at dataDeletionAt; that whole UTC day (dataKeptUntil) is kept, deletion from the next day
    expect(p.dataKeptUntil).toBe(startOfUtcDay(NOW - 2 * DAY + 365 * DAY));
    expect(p.dataDeletionAt).toBe(NOW - 2 * DAY + 365 * DAY);
  });

  it('a recorded expiry wins over the estimate', () => {
    const p = getEffectivePlan({ trialEndsAt: NOW - 90 * DAY, expiredAt: NOW - 10 * DAY }, [], NOW);
    expect(p.expiredAt).toBe(NOW - 10 * DAY);
    expect(p.dataKeptUntil).toBe(dataKeptUntilDay(NOW - 10 * DAY));
    expect(p.dataDeletionAt).toBe(dataDeletionTime(NOW - 10 * DAY));
  });

  it('a subscription that ended: its period end', () => {
    const p = getEffectivePlan(
      { trialEndsAt: NOW - 100 * DAY },
      [sub({ status: 'canceled', currentPeriodEnd: NOW - DAY })],
      NOW,
    );
    expect(p).toMatchObject({ plan: 'none', source: 'none', expiredAt: NOW - DAY });
    expect(p.dataDeletionAt).toBe(NOW - DAY + 365 * DAY);
    expect(p.dataKeptUntil).toBe(startOfUtcDay(NOW - DAY + 365 * DAY));
  });

  it('unpaid / revoked subscriptions do not keep a workspace alive', () => {
    for (const status of ['unpaid', 'revoked', 'incomplete']) {
      const p = getEffectivePlan(
        { trialEndsAt: NOW - 100 * DAY },
        [sub({ status, currentPeriodEnd: NOW - 3 * DAY })],
        NOW,
      );
      expect(p.plan).toBe('none');
      expect(p.expiredAt).toBe(NOW - 3 * DAY);
    }
  });
});

describe('locked workspace: API allowlist', () => {
  it('plan_expired carries the lock message', () => {
    expect(DEFAULT_ERROR_MESSAGES.plan_expired).toBe(PLAN_EXPIRED_MESSAGE);
    expect(PLAN_EXPIRED_MESSAGE).toMatch(/plan has ended/);
  });

  it('allows billing, the account, support, reading the team and leaving it', () => {
    const allowed: [string, string][] = [
      ['GET', '/api/me'],
      ['PATCH', '/api/me'],
      ['DELETE', '/api/me'],
      ['GET', '/api/me/deletion-preview'],
      ['GET', '/api/me/export'],
      ['POST', '/api/me/join-notices/dismiss'],
      ['POST', '/api/auth/magic-link'],
      ['GET', '/api/auth/google/start'],
      ['GET', '/api/billing'],
      ['POST', '/api/billing/checkout'],
      ['POST', '/api/billing/portal'],
      ['POST', '/api/support/tickets'],
      ['GET', '/api/support/tickets/abc'],
      ['GET', '/api/team'],
      ['DELETE', '/api/team/members/u1'],
      ['POST', '/api/invites/accept'],
      ['GET', '/api/admin/orgs'],
      ['POST', '/api/webhooks/polar'],
    ];
    for (const [m, p] of allowed) expect(isAllowedWhenExpired(m, p, 'u1'), `${m} ${p}`).toBe(true);
  });

  it('locks everything else (default-deny)', () => {
    const locked: [string, string][] = [
      ['GET', '/api/codes'],
      ['POST', '/api/codes'],
      ['GET', '/api/codes/abc'],
      ['GET', '/api/analytics'],
      ['GET', '/api/folders'],
      ['GET', '/api/templates'],
      ['POST', '/api/uploads'],
      ['GET', '/api/domains'],
      ['PATCH', '/api/org'],
      ['POST', '/api/team/invites'],
      ['PATCH', '/api/team/members/u1'],
      ['DELETE', '/api/team/members/someone-else'],
      ['POST', '/api/billing'],
      ['GET', '/api/billing/checkout'],
      ['GET', '/api/something-new'],
    ];
    for (const [m, p] of locked) expect(isAllowedWhenExpired(m, p, 'u1'), `${m} ${p}`).toBe(false);
    // without knowing who is asking, removing a member is never "leaving"
    expect(isAllowedWhenExpired('DELETE', '/api/team/members/u1')).toBe(false);
    expect(EXPIRED_WORKSPACE_ALLOWED_API.length).toBeGreaterThan(10);
  });
});

describe('static link codes are dynamic-only now', () => {
  it('link types lost their static mode; wifi / vcard / event / text keep it', () => {
    expect([...LEGACY_STATIC_TYPE_IDS].sort()).toEqual([
      'email',
      'location',
      'phone',
      'sms',
      'url',
      'whatsapp',
    ]);
    for (const id of LEGACY_STATIC_TYPE_IDS) {
      expect(QR_TYPES[id].modes).toEqual(['dynamic']);
      expect(QR_TYPES[id].defaultMode).toBe('dynamic');
      expect(isLegacyStaticType(id)).toBe(true);
    }
    expect(QR_TYPES.wifi.modes).toEqual(['static']);
    for (const id of ['vcard', 'event', 'text'] as const)
      expect(QR_TYPES[id].modes).toEqual(['static', 'dynamic']);
    expect(isLegacyStaticType('vcard')).toBe(false);
  });

  it('existing static rows of link types still encode (a printed pattern never changes)', () => {
    expect(encodeStaticPayload('url', parseContent('url', { url: 'example.com' }))).toBe(
      'https://example.com',
    );
    expect(encodeStaticPayload('phone', parseContent('phone', { number: '+1 555 010 0200' }))).toBe(
      'tel:+15550100200',
    );
    for (const id of LEGACY_STATIC_TYPE_IDS) {
      expect(encodeStaticPayload(id, parseContent(id, QR_TYPE_SAMPLES[id])).length).toBeGreaterThan(3);
    }
  });

  it('modeProblem explains why a new static link code is refused', () => {
    expect(modeProblem('url', 'dynamic')).toBeNull();
    expect(modeProblem('text', 'static')).toBeNull();
    expect(modeProblem('url', 'static')).toBe(
      'Static Website URL codes can no longer be created. Create a dynamic code instead: you can change where it points at any time.',
    );
    for (const id of LEGACY_STATIC_TYPE_IDS)
      expect(modeProblem(id, 'static')).toMatch(/can no longer be created/);
    expect(modeProblem('wifi', 'dynamic')).toBe('WiFi codes can only be static');
    expect(modeProblem('pdf', 'static')).toBe('PDF codes can only be dynamic');
  });

  it('CreateCodeInputSchema rejects them with fields.mode', () => {
    for (const id of QR_TYPE_IDS) {
      const r = CreateCodeInputSchema.safeParse({
        name: 'x',
        type: id,
        mode: 'static',
        content: QR_TYPE_SAMPLES[id],
      });
      const allowed = QR_TYPES[id].modes.includes('static');
      expect(r.success, id).toBe(allowed);
      if (!r.success) {
        const issue = r.error.issues.find((i) => i.path[0] === 'mode');
        expect(issue?.message).toBe(modeProblem(id, 'static'));
      }
    }
  });
});
