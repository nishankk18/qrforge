import type { Me } from '@qrforge/shared/api';
import { describe, expect, it } from 'vitest';
import { loginErrorMessage, resolvePostLogin, sanitizeRedirect } from '../src/app/pages/auth/authHelpers';
import { onboardingProgress } from '../src/app/pages/onboarding/onboarding';

type MeLike = Pick<Me, 'org' | 'usage' | 'role'>;

function me(
  patch: {
    onboarding?: Me['org']['onboarding'];
    usage?: Partial<Me['usage']>;
    role?: Me['role'];
    brand?: boolean;
  } = {},
): MeLike {
  return {
    role: patch.role ?? 'owner',
    org: {
      id: 'o1',
      name: 'Acme',
      brandDesign: patch.brand ? ({ fg: '#000000' } as Me['org']['brandDesign']) : null,
      onboarding: patch.onboarding ?? {},
      createdAt: 0,
    },
    usage: { dynamicCodes: 0, staticCodes: 0, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0, ...patch.usage },
  };
}

describe('onboardingProgress', () => {
  it('starts with nothing done', () => {
    const p = onboardingProgress(me());
    expect(p.doneCount).toBe(0);
    expect(p.total).toBe(5);
    expect(p.visible).toBe(true);
    expect(p.steps.find((s) => s.id === 'download')?.actionable).toBe(false);
  });

  it('derives steps from data as well as flags', () => {
    const p = onboardingProgress(
      me({
        usage: { staticCodes: 1, scansThisMonth: 3, seats: 2 },
        brand: true,
        onboarding: { downloaded: true },
      }),
    );
    expect(p.allDone).toBe(true);
    expect(p.doneCount).toBe(5);
  });

  it('uses flags when data is missing', () => {
    const p = onboardingProgress(
      me({ onboarding: { createdCode: true, testedScan: true, invitedTeam: true } }),
    );
    expect(p.steps.filter((s) => s.done).map((s) => s.id)).toEqual(['create', 'scan', 'invite']);
  });

  it('hides for viewers and after dismissing; limits admin-only steps', () => {
    expect(onboardingProgress(me({ role: 'viewer' })).visible).toBe(false);
    expect(onboardingProgress(me({ onboarding: { dismissed: true } })).visible).toBe(false);
    const editor = onboardingProgress(me({ role: 'editor' }));
    expect(editor.visible).toBe(true);
    expect(editor.steps.find((s) => s.id === 'invite')?.actionable).toBe(false);
    expect(editor.steps.find((s) => s.id === 'brand')?.actionable).toBe(false);
  });
});

describe('auth helpers', () => {
  it('keeps only safe same-site redirects', () => {
    expect(sanitizeRedirect('/app/codes/abc?tab=rules')).toBe('/app/codes/abc?tab=rules');
    expect(sanitizeRedirect('//evil.example')).toBeUndefined();
    expect(sanitizeRedirect('https://evil.example')).toBeUndefined();
    expect(sanitizeRedirect('/\\evil.example')).toBeUndefined();
    expect(sanitizeRedirect('/app/login?redirect=/app')).toBeUndefined();
    expect(sanitizeRedirect('')).toBeUndefined();
    expect(sanitizeRedirect(null)).toBeUndefined();
  });

  it('resolves where to go after sign-in', () => {
    expect(resolvePostLogin(undefined)).toEqual({ kind: 'spa', to: '/' });
    expect(resolvePostLogin('/app')).toEqual({ kind: 'spa', to: '/' });
    expect(resolvePostLogin('/app/invite?token=abc')).toEqual({ kind: 'spa', to: '/invite?token=abc' });
    expect(resolvePostLogin('/app?trash=1')).toEqual({ kind: 'spa', to: '/?trash=1' });
    expect(resolvePostLogin('/help/billing')).toEqual({ kind: 'site', href: '/help/billing' });
    expect(resolvePostLogin('/apple')).toEqual({ kind: 'site', href: '/apple' });
  });

  it('maps login error codes to friendly copy', () => {
    expect(loginErrorMessage('link_expired')).toMatch(/expired/);
    expect(loginErrorMessage('<script>')).toBe('Sign-in did not complete. Please try again.');
    expect(loginErrorMessage(null)).toBeNull();
  });
});
