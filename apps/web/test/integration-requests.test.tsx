/**
 * Web side of the worker hardening (final integration): joined-workspace notices, domain ownership status, the
 * multi-part CSV export, Turnstile in the CSP, the admin stats refresh, the file takedown screen and the coupon
 * preview's "ended" state. Server-rendered like the other page tests (no DOM library, no network).
 */
import { couponEnded, getEffectivePlan, type PlanInfo } from '@qrforge/shared';
import type { AdminStats, Domain, DomainsResponse, JoinedNotice, Me } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, collectExportParts, queryKeys } from '../src/app/api/client';
import { LandingMock, localTodayKey } from '../src/app/components/preview/LandingMock';
import AdminPage from '../src/app/pages/admin/AdminPage';
import { fetchFreshAdminStats } from '../src/app/pages/admin/AdminOverview';
import DomainsPage from '../src/app/pages/domains/DomainsPage';
import { ShellBanners, joinedNoticeText } from '../src/app/shell/Banners';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';
import { TURNSTILE_ORIGIN, buildCsp } from '../src/components/site/htaccess';

const NOW = Date.now();
const DAY = 86_400_000;

function plan(kind: 'trial' | 'professional'): PlanInfo {
  if (kind === 'trial') return getEffectivePlan({ trialEndsAt: NOW + 5 * DAY }, [], NOW);
  return getEffectivePlan(
    {},
    [{ plan: kind, interval: 'year', status: 'active', currentPeriodEnd: NOW + 30 * DAY, cancelAtPeriodEnd: false }],
    NOW,
  );
}

function makeMe(p: PlanInfo = plan('trial'), patch: Partial<Me> = {}): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: true,
      marketingOptIn: false,
      createdAt: NOW - 10 * DAY,
    },
    org: { id: 'o1', name: 'Ann’s workspace', brandDesign: null, onboarding: {}, createdAt: NOW - 2 * DAY },
    role: 'owner',
    orgs: [{ id: 'o1', name: 'Ann’s workspace', role: 'owner' }],
    plan: p,
    usage: { dynamicCodes: 0, staticCodes: 0, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 },
    ...patch,
  };
}

function render(ui: ReactNode, { path, entry, seed }: { path: string; entry: string; seed: (qc: QueryClient) => void }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(qc);
  return renderToString(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path={path} element={ui} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  ).replaceAll('<!-- -->', '');
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(() => new Promise(() => undefined));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

// ───────────────────────── joined-workspace notices ─────────────────────────

describe('Me.joinedNotices banner', () => {
  const notice: JoinedNotice = {
    orgId: 'o2',
    orgName: 'Beta Cafe',
    role: 'editor',
    invitedByEmail: 'boss@beta.example',
    joinedAt: NOW - 1000,
  };

  it('says who added the user, with Leave and OK', () => {
    const html = render(<ShellBanners me={makeMe(plan('trial'), { joinedNotices: [notice] })} />, {
      path: '/',
      entry: '/',
      seed: () => undefined,
    });
    expect(html).toContain('You were added to Beta Cafe');
    expect(html).toContain('boss@beta.example invited you as Editor');
    expect(html).toContain('>Leave<');
    expect(html).toContain('>OK<');
  });

  it('does not render without notices, and copes with a deleted inviter', () => {
    const html = render(<ShellBanners me={makeMe(plan('trial'), { joinedNotices: [] })} />, {
      path: '/',
      entry: '/',
      seed: () => undefined,
    });
    expect(html).not.toContain('You were added');
    expect(joinedNoticeText({ ...notice, invitedByEmail: null })).toMatch(/^You were invited as Editor/);
  });
});

// ───────────────────────── domains: ownership TXT ─────────────────────────

describe('DomainsPage ownership status', () => {
  const domain = (ownershipVerified: boolean): Domain => ({
    id: 'd1',
    hostname: 'qr.acme.com',
    status: 'pending',
    verification: [
      { type: 'CNAME', name: 'qr.acme.com', value: 'domains.qrforge.example', purpose: 'Routing' },
      { type: 'TXT', name: '_qrforge-verify.qr.acme.com', value: 'qrforge-verify=abc', purpose: 'Ownership check' },
    ],
    ownershipVerified,
    createdAt: NOW - DAY,
    updatedAt: NOW,
  });
  const page = (d: Domain) =>
    render(<DomainsPage />, {
      path: '/domains',
      entry: '/domains',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(plan('professional')));
        const res: DomainsResponse = { items: [d], total: 1, cnameTarget: 'domains.qrforge.example', limit: 1 };
        qc.setQueryData(queryKeys.domains, res);
      },
    });

  it('asks for the TXT record until ownership is confirmed', () => {
    const html = page(domain(false));
    expect(html).toContain('_qrforge-verify.qr.acme.com');
    expect(html).toContain('Ownership not confirmed yet');
    expect(html).toContain('released after 7 days');
  });

  it('shows confirmed ownership while the routing record is still pending', () => {
    const html = page(domain(true));
    expect(html).toContain('Ownership confirmed');
    expect(html).not.toContain('Ownership not confirmed yet');
  });
});

// ───────────────────────── CSV export parts ─────────────────────────

describe('collectExportParts (X-Next-Cursor)', () => {
  it('follows the cursor until the last part and keeps the order', async () => {
    const cursors: (string | null)[] = [];
    const next: Record<string, string | null> = { start: '10:1', '10:1': '20:2', '20:2': null };
    const seen: number[] = [];
    const parts = await collectExportParts(
      async (cursor) => {
        cursors.push(cursor);
        return { blob: new Blob([`part-${cursor ?? 'first'}\n`]), next: next[cursor ?? 'start'] };
      },
      (n) => seen.push(n),
    );
    expect(cursors).toEqual([null, '10:1', '20:2']);
    expect(seen).toEqual([1, 2, 3]);
    expect(await new Blob(parts).text()).toBe('part-first\npart-10:1\npart-20:2\n');
  });

  it('never loops forever', async () => {
    await expect(collectExportParts(async () => ({ blob: new Blob(['x']), next: '1:1' }))).rejects.toBeInstanceOf(
      ApiError,
    );
    let i = 0;
    await expect(
      collectExportParts(async () => ({ blob: new Blob(['x']), next: `${++i}:1` }), undefined, 5),
    ).rejects.toThrow(/too large/);
    expect(i).toBe(5);
  });
});

// ───────────────────────── Turnstile in the site CSP ─────────────────────────

describe('Turnstile CSP', () => {
  const base = { apiUrl: 'https://api.qrforge.example', shortUrl: 'https://q.qrforge.example' };
  const directive = (csp: string, name: string) => csp.split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

  it('allows challenges.cloudflare.com only when the site key is set', () => {
    const off = buildCsp(base);
    expect(off).not.toContain(TURNSTILE_ORIGIN);
    const on = buildCsp({ ...base, turnstile: true });
    expect(directive(on, 'script-src')).toContain(TURNSTILE_ORIGIN);
    expect(directive(on, 'frame-src')).toContain(TURNSTILE_ORIGIN);
  });
});

// ───────────────────────── admin ─────────────────────────

describe('admin', () => {
  it('Refresh asks the API to recompute the cached stats (?fresh=1)', async () => {
    const stats: AdminStats = {
      users: 1,
      orgs: 1,
      payingOrgs: { starter: 0, advanced: 0, professional: 0 },
      trialingOrgs: 1,
      mrrCents: 0,
      codes: { total: 0, dynamic: 0, static: 0 },
      scans30d: 0,
      openTickets: 0,
      generatedAt: NOW,
    };
    fetchMock.mockImplementation(async () => Response.json(stats));
    await expect(fetchFreshAdminStats()).resolves.toEqual(stats);
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe('/api/admin/stats');
    expect(url.searchParams.get('fresh')).toBe('1');
  });

  it('has a file takedown screen', () => {
    const html = render(<AdminPage />, {
      path: '/admin/*',
      entry: '/admin/files',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe()),
    });
    expect(html).toContain('Take down a file');
    expect(html).toContain('Take offline');
    expect(html).toContain('Put back online');
    expect(html).toContain('href="/admin/files"');
  });
});

// ───────────────────────── coupon preview ─────────────────────────

describe('coupon preview uses the live page rule', () => {
  const day = (offset: number) => localTodayKey(new Date(Date.now() + offset * DAY));
  const coupon = (expiresOn: string) =>
    renderToString(
      createElement(LandingMock, {
        type: 'coupon',
        content: {
          businessName: 'Cafe',
          headline: '10% off',
          code: 'SAVE10',
          expiresOn,
          buttonUrl: 'https://cafe.example',
        },
      }),
    ).replaceAll('<!-- -->', '');

  it('keeps the code on the last day and hides it afterwards', () => {
    expect(couponEnded(day(0), localTodayKey())).toBe(false);
    const today = coupon(day(0));
    expect(today).toContain('Valid until');
    expect(today).toContain('SAVE10');

    const past = coupon(day(-1));
    expect(past).toContain('This offer ended on');
    expect(past).not.toContain('SAVE10');
    expect(past).not.toContain('Use offer');
  });
});
