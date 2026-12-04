/**
 * Plan ended (product rules of 2026-09-27): when the workspace's effective plan is 'none' everything stops and the
 * dashboard is locked except Billing, Settings (Profile + Privacy & data), Support, Invite and — for staff — Admin.
 *
 * Covers the pure rules (routes, nav, settings tabs, dates, countdown, copy), the lock screen, the shell routing with
 * the real route tree, the global 402 plan_expired handling (refetch /me → lock screen, never the upgrade dialog),
 * the banner, the billing page's expired card and the settings page. Server-rendered (no DOM library installed).
 */
import {
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  PLANS,
  getEffectivePlan,
  startOfUtcDay,
  type PlanInfo,
} from '@qrforge/shared';
import {
  PLAN_EXPIRED_MESSAGE,
  type AdminOrgDetail,
  type AdminStats,
  type BillingResponse,
  type Me,
} from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, onApiError, queryKeys } from '../src/app/api/client';
import AdminPage from '../src/app/pages/admin/AdminPage';
import BillingPage, { PlanEndedCard } from '../src/app/pages/billing/BillingPage';
import SettingsPage, { RetentionCard } from '../src/app/pages/settings/SettingsPage';
import { AppRoutes } from '../src/app/router';
import { AppShell, RequireActivePlan, isNavItemLocked, NAV_ITEMS } from '../src/app/shell/AppShell';
import { planEndedBannerText } from '../src/app/shell/Banners';
import { RequireAdmin, handleApiErrorGlobally } from '../src/app/shell/guards';
import { PlanCard } from '../src/app/shell/PlanCard';
import { CONTACT_SUPPORT_HREF, PlanEndedScreen } from '../src/app/shell/PlanEndedScreen';
import {
  PLAN_ENDED_TITLE,
  codeCount,
  daysUntil,
  deletionCountdown,
  dynamicCodesOffText,
  formatPlanDate,
  isBillingPath,
  isPathOpenWhenPlanEnded,
  isPlanEnded,
  isRouteLocked,
  isSettingsTabOpen,
  keptUntilText,
  planEndDates,
  retentionPeriod,
  staticCodesKeepWorkingTitle,
} from '../src/app/shell/planLock';
import { closeUpgradeDialog, getUpgradeRequest, openUpgradeDialog } from '../src/app/shell/upgrade';
import { fetchMe } from '../src/app/shell/useMe';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const NOW = Date.now();
const DAY = 86_400_000;

/**
 * Ended 10 days ago (trial over, so the end date is exact). The data is kept until the end of the UTC day on which
 * the 365 days run out (KEPT_UNTIL), 355 days from now; counting today, that is 356 days left.
 */
const ENDED = getEffectivePlan({ trialEndsAt: NOW - 10 * DAY }, [], NOW);
const ENDED_AT = NOW - 10 * DAY;
const KEPT_UNTIL = startOfUtcDay(ENDED_AT + DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY);
const DAYS_LEFT = '356 days left';

function activePlan(): PlanInfo {
  return getEffectivePlan(
    {},
    [
      {
        plan: 'advanced',
        interval: 'year',
        status: 'active',
        currentPeriodEnd: NOW + 30 * DAY,
        cancelAtPeriodEnd: false,
      },
    ],
    NOW,
  );
}

function makeMe(plan: PlanInfo = ENDED, patch: Partial<Me> = {}): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: false,
      marketingOptIn: false,
      createdAt: NOW - 400 * DAY,
    },
    org: { id: 'o1', name: 'Acme', brandDesign: null, onboarding: {}, createdAt: NOW - 20 * DAY },
    role: 'owner',
    orgs: [{ id: 'o1', name: 'Acme', role: 'owner' }],
    plan,
    usage: { dynamicCodes: 12, staticCodes: 3, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 },
    ...patch,
  };
}

const staff = (me: Me): Me => ({ ...me, user: { ...me.user, isAdmin: true } });

function newClient(me?: Me): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (me) qc.setQueryData(queryKeys.me, me);
  return qc;
}

/** Server-renders `ui` with providers; React's text separators and entity escapes are undone for matching. */
function renderWith(ui: ReactNode, qc: QueryClient, entry = '/', path?: string): string {
  return renderToString(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[entry]}>
            {path ? (
              <Routes>
                <Route path={path} element={ui} />
              </Routes>
            ) : (
              ui
            )}
          </MemoryRouter>
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

/** The app's shell routes with stand-in pages (so every page can be told apart). */
function shellTree() {
  const page = (id: string) => <p data-page={id}>PAGE:{id}</p>;
  return (
    <Routes>
      <Route
        path="codes/new"
        element={
          <RequireActivePlan>
            <p>PAGE:wizard</p>
          </RequireActivePlan>
        }
      />
      <Route path="invite" element={page('invite')} />
      <Route element={<AppShell />}>
        <Route index element={page('codes')} />
        <Route path="codes/:id" element={page('code')} />
        <Route path="analytics" element={page('analytics')} />
        <Route path="bulk" element={page('bulk')} />
        <Route path="team" element={page('team')} />
        <Route path="domains" element={page('domains')} />
        <Route path="billing" element={page('billing')} />
        <Route path="settings" element={page('settings')} />
        <Route path="support" element={page('support')} />
        <Route path="support/:id" element={page('ticket')} />
        <Route
          path="admin/*"
          element={
            <RequireAdmin>
              <p>PAGE:admin</p>
            </RequireAdmin>
          }
        />
        <Route path="*" element={page('not-found')} />
      </Route>
    </Routes>
  );
}

const renderShell = (me: Me, entry: string) => renderWith(shellTree(), newClient(me), entry);
const LOCK_HEADING = 'id="plan-ended-title"';

/** The nav list item with this label (the nav's <li>s have no attributes). */
function navItem(html: string, label: string): string {
  return (html.match(/<li>.*?<\/li>/gs) ?? []).find((li) => li.includes(`>${label}<`)) ?? '';
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  closeUpgradeDialog();
});

// ───────────────────────── rules ─────────────────────────

describe('what stays usable when the plan has ended', () => {
  it('only an effective plan of "none" counts as ended', () => {
    expect(isPlanEnded(ENDED)).toBe(true);
    expect(isPlanEnded(activePlan())).toBe(false);
    expect(isPlanEnded(getEffectivePlan({ trialEndsAt: NOW + DAY }, [], NOW))).toBe(false);
    // an admin override or a cancelled subscription inside its paid period is not ended
    expect(isPlanEnded(getEffectivePlan({ planOverride: 'starter', trialEndsAt: NOW - DAY }, [], NOW))).toBe(
      false,
    );
    const canceled = getEffectivePlan(
      {},
      [
        {
          plan: 'starter',
          interval: 'month',
          status: 'canceled',
          currentPeriodEnd: NOW + DAY,
          cancelAtPeriodEnd: true,
        },
      ],
      NOW,
    );
    expect(isPlanEnded(canceled)).toBe(false);
    expect(isPlanEnded(undefined)).toBe(false);
  });

  it('keeps Billing, Settings, Support, invites and (for staff) Admin open; everything else is locked', () => {
    const open = [
      '/billing',
      '/settings',
      '/support',
      '/support/t1',
      '/invite',
      '/login',
      '/Billing/',
      '/settings?tab=privacy',
    ];
    for (const p of open) expect(isPathOpenWhenPlanEnded(p, false), p).toBe(true);
    const locked = [
      '/',
      '',
      '/codes/new',
      '/codes/abc',
      '/analytics',
      '/bulk',
      '/team',
      '/domains',
      '/admin',
      '/admin/orgs/o1',
      '/billing/extra',
      '/billingx',
      '/settingsx',
      '/unknown-page',
    ];
    for (const p of locked) expect(isPathOpenWhenPlanEnded(p, false), p).toBe(false);
    expect(isPathOpenWhenPlanEnded('/admin', true)).toBe(true);
    expect(isPathOpenWhenPlanEnded('/admin/tickets/t1', true)).toBe(true);
    expect(isPathOpenWhenPlanEnded('/team', true)).toBe(false);
  });

  it('never locks anything while the plan is active', () => {
    for (const p of ['/', '/codes/new', '/analytics', '/team', '/admin']) {
      expect(isRouteLocked(p, makeMe(activePlan())), p).toBe(false);
      expect(isRouteLocked(p, makeMe(ENDED)), p).toBe(true);
    }
    expect(isRouteLocked('/billing', makeMe(ENDED))).toBe(false);
    expect(isBillingPath('/billing/')).toBe(true);
    expect(isBillingPath('/settings')).toBe(false);
  });

  it('keeps only the Profile and Privacy & data settings tabs', () => {
    expect(
      ['profile', 'workspace', 'brand', 'templates', 'privacy'].filter((t) => isSettingsTabOpen(t, ENDED)),
    ).toEqual(['profile', 'privacy']);
    expect(isSettingsTabOpen('templates', activePlan())).toBe(true);
  });

  it('locks the nav items of locked pages', () => {
    const me = makeMe();
    expect(NAV_ITEMS.filter((i) => isNavItemLocked(i, me)).map((i) => i.label)).toEqual([
      'QR codes',
      'Analytics',
      'Bulk create',
      'Team',
      'Domains',
      'Admin',
    ]);
    expect(NAV_ITEMS.filter((i) => isNavItemLocked(i, staff(me))).map((i) => i.label)).not.toContain('Admin');
    expect(NAV_ITEMS.some((i) => isNavItemLocked(i, makeMe(activePlan())))).toBe(false);
  });
});

describe('dates and countdown', () => {
  it('reads the end date and the last day the data is kept from the plan (null for active plans)', () => {
    expect(ENDED.expiredAt).toBe(ENDED_AT);
    expect(ENDED.expiredAtExact).toBe(true);
    expect(ENDED.dataKeptUntil).toBe(KEPT_UNTIL);
    expect(planEndDates(ENDED)).toEqual({
      endedAt: ENDED_AT,
      keptUntil: KEPT_UNTIL,
      deletableFrom: KEPT_UNTIL + DAY,
    });
    expect(planEndDates(activePlan())).toEqual({ endedAt: null, keptUntil: null, deletableFrom: null });
    // derived like the server when an older response has no dataKeptUntil; nothing known → null
    const expiredAt = Date.UTC(2026, 8, 27, 15);
    expect(planEndDates({ plan: 'none', expiredAt, expiredAtExact: true, dataDeletionAt: null })).toEqual({
      endedAt: expiredAt,
      keptUntil: Date.UTC(2027, 8, 27),
      deletableFrom: Date.UTC(2027, 8, 28),
    });
    expect(planEndDates({ plan: 'none', expiredAt, dataDeletionAt: expiredAt + 365 * DAY }).keptUntil).toBe(
      Date.UTC(2027, 8, 27),
    );
    expect(planEndDates({ plan: 'none', expiredAt: null, dataDeletionAt: null })).toEqual({
      endedAt: null,
      keptUntil: null,
      deletableFrom: null,
    });
    // a later last day already promised in an email (dataKeptUntil) wins
    expect(planEndDates({ ...ENDED, dataKeptUntil: KEPT_UNTIL + 3 * DAY }).keptUntil).toBe(
      KEPT_UNTIL + 3 * DAY,
    );
  });

  it('shows plan dates as the UTC calendar day, with "(UTC)"', () => {
    expect(formatPlanDate(Date.UTC(2026, 8, 27, 12))).toBe('Sep 27, 2026 (UTC)');
    // both ends of the UTC day are that day, whatever the machine's time zone
    expect(formatPlanDate(Date.UTC(2027, 9, 3, 0, 0))).toBe('Oct 3, 2027 (UTC)');
    expect(formatPlanDate(Date.UTC(2027, 9, 3, 23, 59, 59))).toBe('Oct 3, 2027 (UTC)');
    expect(keptUntilText(Date.UTC(2027, 9, 3))).toBe('the end of Oct 3, 2027 (UTC)');
  });

  it('counts whole days left, rounding up and never below zero', () => {
    expect(daysUntil(NOW + 365 * DAY, NOW)).toBe(365);
    expect(daysUntil(NOW + 364.2 * DAY, NOW)).toBe(365);
    expect(daysUntil(NOW + 1, NOW)).toBe(1);
    expect(daysUntil(NOW, NOW)).toBe(0);
    expect(daysUntil(NOW - 5 * DAY, NOW)).toBe(0);
  });

  it('says how long is left before the data may be deleted (the end of the last day kept)', () => {
    expect(deletionCountdown(NOW + 365 * DAY, NOW)).toBe('365 days left');
    expect(deletionCountdown(NOW + 1_000 * DAY, NOW)).toBe('1,000 days left');
    expect(deletionCountdown(NOW + 2 * DAY, NOW)).toBe('2 days left');
    expect(deletionCountdown(NOW + 3 * 3600_000, NOW)).toBe('1 day left');
    expect(deletionCountdown(NOW - 3600_000, NOW)).toBe('less than a day left');
    expect(deletionCountdown(KEPT_UNTIL + DAY, NOW)).toBe(DAYS_LEFT);
    // on the last day kept (any time of that UTC day) there is 1 day left
    const lastDay = Date.UTC(2027, 9, 3);
    expect(deletionCountdown(lastDay + DAY, lastDay)).toBe('1 day left');
    expect(deletionCountdown(lastDay + DAY, lastDay + DAY - 1)).toBe('1 day left');
    expect(deletionCountdown(lastDay + DAY, lastDay - 1)).toBe('2 days left');
  });

  it('names the retention period in words', () => {
    expect(DATA_RETENTION_AFTER_EXPIRY_DAYS).toBe(365);
    expect(retentionPeriod()).toBe('1 year');
    expect(retentionPeriod(730)).toBe('2 years');
    expect(retentionPeriod(90)).toBe('90 days');
    expect(retentionPeriod(1)).toBe('1 day');
  });

  it('puts the counts into the copy (paused codes keep their paused page, so no "all N")', () => {
    expect(dynamicCodesOffText(12)).toBe(
      'Your dynamic codes show an “expired” page to people who scan them. Codes you paused stay paused.',
    );
    expect(dynamicCodesOffText(1)).toBe(
      'Your dynamic code shows an “expired” page to people who scan it. If you paused it, it stays paused.',
    );
    expect(dynamicCodesOffText(0)).toBe('Dynamic codes show an “expired” page to people who scan them.');
    for (const n of [1, 2, 12, 1_200]) expect(dynamicCodesOffText(n)).not.toMatch(/\bAll\b|\d/);
    expect(staticCodesKeepWorkingTitle(3)).toBe('Your 3 static codes keep working');
    expect(staticCodesKeepWorkingTitle(1)).toBe('Your static code keeps working');
    expect(staticCodesKeepWorkingTitle(0)).toBe('Static codes keep working');
    expect(codeCount(1, 'static')).toBe('1 static code');
    expect(codeCount(1200, 'dynamic')).toBe('1,200 dynamic codes');
  });
});

// ───────────────────────── lock screen ─────────────────────────

describe('PlanEndedScreen', () => {
  const screen = (me: Me) => renderWith(<PlanEndedScreen me={me} now={NOW} />, newClient(me));

  it('explains what ended, what is off, what is kept and until when', () => {
    const html = screen(makeMe());
    expect(html).toContain(`>${PLAN_ENDED_TITLE}</h1>`);
    expect(html).toMatch(/<h1[^>]*tabindex="-1"/); // focused on mount
    expect(html).toContain('aria-labelledby="plan-ended-title"');
    expect(html).toContain(
      `The plan for <strong class="font-semibold text-ink">Acme</strong> ended on <strong class="font-semibold text-ink">${formatPlanDate(ENDED_AT)}</strong>.`,
    );
    expect(formatPlanDate(ENDED_AT)).toMatch(/ \(UTC\)$/);
    expect(html).toContain(
      'Renew to switch everything back on. Your codes keep the same short links, so nothing needs reprinting.',
    );
    expect(html).toContain(`Your data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}`);
    expect(html).toContain(DAYS_LEFT);
    expect(html).toContain(
      "We keep everything in this workspace for 1 year after its plan ends. Renew before then and it all comes back instantly. After that, it is deleted for good and can't be recovered.",
    );
    expect(html).toContain("What's switched off");
    expect(html).toContain(
      'Your dynamic codes show an “expired” page to people who scan them. Codes you paused stay paused.',
    );
    expect(html).toContain(
      'Uploaded files, like PDFs, images, audio and video, are no longer served through QRForge links. Copies people already downloaded may remain.',
    );
    expect(html).not.toContain('offline');
    expect(html).toContain('The dashboard is locked. Billing, settings and support still work.');
    expect(html).toContain("What's kept");
    expect(html).toContain('All your codes, designs, analytics, files and team members.');
    expect(html).toContain(
      `Renew before the end of ${formatPlanDate(KEPT_UNTIL)} and everything works again instantly, with the same short links.`,
    );
    expect(html).toContain('Your 3 static codes keep working');
    expect(html).toContain(
      'Static WiFi, vCard, event and text codes hold their data inside the pattern itself, so scanning them never reaches our servers and nobody can switch them off.',
    );
    expect(html).not.toContain('they never reach our servers');
  });

  it('gives owners and admins the way to renew, plus the data export and support', () => {
    const html = screen(makeMe());
    expect(html).toContain('href="/billing"');
    expect(html).toContain('>Choose a plan');
    expect(html).toContain('Download my data');
    expect(html).toContain(`href="${CONTACT_SUPPORT_HREF}"`);
    expect(CONTACT_SUPPORT_HREF).toBe('/help/contact?topic=billing');
    expect(html).toContain('Contact support');
    expect(html).not.toContain('Ask a workspace owner or admin to renew.');
    // owners can't leave their own workspace
    expect(html).not.toContain('Leave this workspace');
    expect(screen(makeMe(ENDED, { role: 'admin' }))).toContain('>Choose a plan');
  });

  it('asks members without billing rights to find an owner or admin, and lets them leave', () => {
    for (const role of ['editor', 'viewer'] as const) {
      const html = screen(
        makeMe(ENDED, {
          role,
          orgs: [
            { id: 'o1', name: 'Acme', role },
            { id: 'o2', name: 'Home', role: 'owner' },
          ],
        }),
      );
      expect(html, role).toContain('Ask a workspace owner or admin to renew.');
      expect(html).not.toContain('>Choose a plan');
      expect(html).toContain('Download my data');
      expect(html).toContain('Contact support');
      expect(html).toContain('Leave this workspace');
      expect(html).toContain(
        'Your other workspaces have their own plans. Switch to one from the workspace menu.',
      );
    }
  });

  it('copes with singular counts and missing dates', () => {
    const html = screen(
      makeMe(
        { ...ENDED, expiredAt: null, dataKeptUntil: null, dataDeletionAt: null },
        {
          usage: {
            dynamicCodes: 1,
            staticCodes: 1,
            scansThisMonth: 0,
            seats: 1,
            domains: 0,
            storageBytes: 0,
          },
        },
      ),
    );
    expect(html).toContain('The plan for <strong class="font-semibold text-ink">Acme</strong> has ended.');
    expect(html).toContain('Your data is kept for 1 year');
    expect(html).not.toContain('days left');
    expect(html).toContain(
      'Renew within 1 year and everything works again instantly, with the same short links.',
    );
    expect(html).toContain(
      'Your dynamic code shows an “expired” page to people who scan it. If you paused it, it stays paused.',
    );
    expect(html).toContain('Your static code keeps working');
  });
});

// ───────────────────────── shell routing ─────────────────────────

describe('shell routing when the plan has ended', () => {
  it('shows the lock screen on every locked route, inside the shell', () => {
    for (const entry of ['/', '/codes/abc', '/analytics', '/bulk', '/team', '/domains', '/nope', '/admin']) {
      const html = renderShell(makeMe(), entry);
      expect(html, entry).toContain(LOCK_HEADING);
      expect(html).not.toContain('PAGE:');
      expect(html).toContain('aria-label="App"'); // the nav is still there
      expect(html).toContain('id="main"');
    }
  });

  it('shows the lock screen instead of the full-screen wizard', () => {
    const html = renderShell(makeMe(), '/codes/new');
    expect(html).toContain(LOCK_HEADING);
    expect(html).not.toContain('PAGE:wizard');
    expect(html).toContain('aria-label="App"');
  });

  it('keeps Billing, Settings, Support, tickets, invites and (for staff) Admin working', () => {
    const cases: [string, string, Me][] = [
      ['/billing', 'PAGE:billing', makeMe()],
      ['/settings', 'PAGE:settings', makeMe()],
      ['/support', 'PAGE:support', makeMe()],
      ['/support/t1', 'PAGE:ticket', makeMe()],
      ['/invite', 'PAGE:invite', makeMe()],
      ['/admin', 'PAGE:admin', staff(makeMe())],
      ['/admin/orgs/o9', 'PAGE:admin', staff(makeMe())],
    ];
    for (const [entry, page, me] of cases) {
      const html = renderShell(me, entry);
      expect(html, entry).toContain(page);
      expect(html).not.toContain(LOCK_HEADING);
    }
  });

  it('changes nothing while the plan is active', () => {
    for (const [entry, page] of [
      ['/', 'PAGE:codes'],
      ['/codes/new', 'PAGE:wizard'],
      ['/analytics', 'PAGE:analytics'],
      ['/team', 'PAGE:team'],
    ]) {
      const html = renderShell(makeMe(activePlan()), entry);
      expect(html, entry).toContain(page);
      expect(html).not.toContain(LOCK_HEADING);
      expect(html).not.toContain('aria-disabled="true"');
    }
  });

  it('greys out the locked nav items with a lock and keeps the open ones as links', () => {
    const html = renderShell(makeMe(), '/billing');
    for (const label of ['QR codes', 'Analytics', 'Bulk create', 'Team', 'Domains']) {
      const li = navItem(html, label);
      expect(li, label).toContain('aria-disabled="true"');
      expect(li).toContain('(locked until the plan is renewed)');
      expect(li).not.toContain('href=');
    }
    for (const [label, href] of [
      ['Billing', '/billing'],
      ['Settings', '/settings'],
      ['Help & support', '/support'],
    ]) {
      const li = navItem(html, label);
      expect(li, label).toContain(`href="${href}"`);
      expect(li).not.toContain('aria-disabled');
    }
    expect(navItem(html, 'Admin')).toBe(''); // not staff
    expect(navItem(renderShell(staff(makeMe()), '/billing'), 'Admin')).toContain('href="/admin"');
  });

  it('shows the plan-ended banner (with the deletion date) only on the pages that stay open, not on billing', () => {
    const bannerLine = 'Dynamic codes show an “expired” page and the dashboard is locked.';
    expect(renderShell(makeMe(), '/settings')).toContain(bannerLine);
    expect(renderShell(makeMe(), '/support')).toContain(
      `Your data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}`,
    );
    expect(renderShell(makeMe(), '/billing')).not.toContain(bannerLine);
    expect(renderShell(makeMe(), '/')).not.toContain(bannerLine); // the lock screen says it
  });

  it('shows the lock screen through the real route tree too (wizard included)', () => {
    for (const entry of ['/', '/codes/new', '/analytics']) {
      const html = renderWith(<AppRoutes />, newClient(makeMe()), entry);
      expect(html, entry).toContain(LOCK_HEADING);
    }
    // open pages load normally (lazy page → spinner in a server render), without the lock screen
    const billing = renderWith(<AppRoutes />, newClient(makeMe()), '/billing');
    expect(billing).not.toContain(LOCK_HEADING);
    expect(billing).toContain('aria-label="App"');
  });
});

describe('plan card and banner copy', () => {
  it('tells the nav card until when the data is kept', () => {
    const html = renderWith(<PlanCard me={makeMe()} now={NOW} />, newClient(makeMe()));
    expect(html).toContain('Plan ended');
    expect(html).toContain(
      `Dynamic codes show an “expired” page. Your data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}.`,
    );
    expect(html).toContain('Choose a plan');
    expect(html).not.toMatch(/Trial ended|paused/);
  });

  it('writes the banner for people with and without billing rights', () => {
    const date = formatPlanDate(KEPT_UNTIL);
    expect(planEndedBannerText(ENDED, true, NOW)).toBe(
      `Dynamic codes show an “expired” page and the dashboard is locked. Your data is kept until the end of ${date}, so you have ${DAYS_LEFT} to renew.`,
    );
    expect(planEndedBannerText(ENDED, false, NOW)).toBe(
      `Dynamic codes show an “expired” page and the dashboard is locked. Your data is kept until the end of ${date}, so you have ${DAYS_LEFT} to renew. Ask a workspace owner or admin to renew.`,
    );
    expect(planEndedBannerText({ plan: 'none', expiredAt: null, dataDeletionAt: null }, true, NOW)).toBe(
      'Dynamic codes show an “expired” page and the dashboard is locked. Your data is kept for 1 year after the plan ends, then deleted.',
    );
  });
});

// ───────────────────────── 402 plan_expired ─────────────────────────

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('402 plan_expired from any request', () => {
  const expiredError = () => new ApiError(402, 'plan_expired', PLAN_EXPIRED_MESSAGE);

  it('refetches /me instead of opening the upgrade dialog (and closes one that is open)', () => {
    const qc = newClient(makeMe(activePlan()));
    openUpgradeDialog({ reason: 'plan_limit', limit: 'dynamicCodes' });
    handleApiErrorGlobally(expiredError(), qc);
    expect(getUpgradeRequest()).toBeNull();
    expect(qc.getQueryState(queryKeys.me)?.isInvalidated).toBe(true);
  });

  it('still opens the upgrade dialog for plan limits, and refreshes /me on 401', () => {
    const qc = newClient(makeMe(activePlan()));
    handleApiErrorGlobally(new ApiError(402, 'plan_limit', 'Limit reached', { limit: 'dynamicCodes' }), qc);
    expect(getUpgradeRequest()).toMatchObject({ reason: 'plan_limit', limit: 'dynamicCodes' });
    closeUpgradeDialog();

    const qc2 = newClient(makeMe(activePlan()));
    handleApiErrorGlobally(new ApiError(401, 'unauthenticated', 'Please sign in.'), qc2);
    expect(qc2.getQueryState(queryKeys.me)?.isInvalidated).toBe(true);
    expect(getUpgradeRequest()).toBeNull();
  });

  it('end to end: a locked endpoint answers 402, /me comes back with plan none and the page locks', async () => {
    let ended = false;
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/api/me') return jsonResponse(makeMe(ended ? ENDED : activePlan()));
      // the worker locks the endpoint: the plan ended in the meantime
      ended = true;
      return jsonResponse({ error: { code: 'plan_expired', message: PLAN_EXPIRED_MESSAGE } }, 402);
    });
    vi.stubGlobal('fetch', fetchMock);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new QueryObserver<Me>(qc, {
      queryKey: queryKeys.me,
      queryFn: fetchMe,
      staleTime: 30_000,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.plan.plan).toBe('advanced'));
    const off = onApiError((err) => handleApiErrorGlobally(err, qc));

    await expect(api.get('/codes')).rejects.toMatchObject({ status: 402, code: 'plan_expired' });
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.plan.plan).toBe('none'));

    const me = observer.getCurrentResult().data!;
    expect(getUpgradeRequest()).toBeNull();
    expect(isRouteLocked('/', me)).toBe(true);
    expect(renderShell(me, '/')).toContain(LOCK_HEADING);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/api/me'))).toHaveLength(2);

    off();
    unsubscribe();
  });

  it('several 402s at once share one /me refetch', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(makeMe(ENDED)));
    vi.stubGlobal('fetch', fetchMock);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(queryKeys.me, makeMe(activePlan()));
    const observer = new QueryObserver<Me>(qc, {
      queryKey: queryKeys.me,
      queryFn: fetchMe,
      staleTime: 30_000,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    for (let i = 0; i < 4; i++) handleApiErrorGlobally(expiredError(), qc);
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.plan.plan).toBe('none'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});

// ───────────────────────── admin ─────────────────────────

describe('admin: workspaces whose plan has ended', () => {
  it('counts them on the overview', () => {
    const stats: AdminStats = {
      users: 3,
      orgs: 5,
      payingOrgs: { starter: 1, advanced: 0, professional: 0 },
      trialingOrgs: 1,
      mrrCents: 999,
      codes: { total: 9, dynamic: 6, static: 3 },
      scans30d: 40,
      openTickets: 0,
      expiredOrgs: 4,
      deletionsDue30d: 1,
    };
    const qc = newClient(staff(makeMe(activePlan())));
    qc.setQueryData(queryKeys.admin('stats'), stats);
    const html = renderWith(<AdminPage />, qc, '/admin', '/admin/*');
    expect(html).toContain('Workspaces with an ended plan');
    expect(html).toContain('Data deletions due in 30 days');
    expect(html).toContain('Data is deleted 1 year after a plan ends, unless it is renewed');
  });

  it('shows when a workspace ended and when its data is deleted', () => {
    const detail: AdminOrgDetail = {
      id: 'o9',
      name: 'Beta Cafe',
      ownerEmail: 'owner@beta.example',
      plan: 'none',
      planSource: 'none',
      planOverride: null,
      trialEndsAt: ENDED_AT,
      members: 1,
      codes: 4,
      createdAt: NOW - 30 * DAY,
      expiredAt: ENDED_AT,
      expiredAtExact: true,
      dataKeptUntil: KEPT_UNTIL,
      dataDeletionAt: ENDED.dataDeletionAt,
      usage: { dynamicCodes: 3, staticCodes: 1, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 },
      subscription: null,
      polarCustomerId: null,
      memberList: [],
      recentCodes: [],
    };
    const qc = newClient(staff(makeMe(activePlan())));
    qc.setQueryData(queryKeys.admin('org', 'o9'), detail);
    const html = renderWith(<AdminPage />, qc, '/admin/orgs/o9', '/admin/*');
    expect(html).toContain("This workspace's plan has ended");
    expect(html).toContain(`It ended on ${formatPlanDate(ENDED_AT)}.`);
    expect(html).toContain(
      `Its data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}, so it has ${DAYS_LEFT} to renew.`,
    );
    expect(html).toContain('(paused codes keep their paused page)');
    expect(html).toContain('A plan override or a longer trial switches everything back on.');
  });
});

// ───────────────────────── billing & settings ─────────────────────────

function billing(plan: PlanInfo): BillingResponse {
  return {
    plan,
    prices: {
      starter: PLANS.starter.prices,
      advanced: PLANS.advanced.prices,
      professional: PLANS.professional.prices,
    },
    portalAvailable: false,
    checkoutAvailable: true,
  };
}

describe('billing page when the plan has ended', () => {
  const renderBilling = (me: Me) => {
    const qc = newClient(me);
    qc.setQueryData(queryKeys.billing, billing(me.plan));
    return renderWith(<BillingPage />, qc, '/billing', '/billing');
  };

  it('shows the expired card with both dates and the plan cards to renew', () => {
    const html = renderBilling(makeMe());
    expect(html).toContain(`>${PLAN_ENDED_TITLE}</h2>`);
    expect(html).toContain('>Expired<');
    expect(html).toContain(
      'Renew to switch everything back on right away: your dynamic codes work again with the same short links, your uploaded files are served again and the dashboard unlocks. Nothing needs reprinting.',
    );
    expect(html).toContain('Ended on');
    expect(html).toContain(formatPlanDate(ENDED_AT));
    expect(html).toContain('Data kept until');
    expect(html).toContain(
      `The end of ${formatPlanDate(KEPT_UNTIL)}<span class="font-normal text-muted"> · ${DAYS_LEFT}</span>`,
    );
    expect(html).not.toContain('Data deleted on');
    expect(html).toContain('In this workspace');
    expect(html).toContain('12 dynamic codes · 3 static codes');
    expect(html).toContain('Choose a plan to renew');
    for (const name of ['Starter', 'Advanced', 'Professional']) expect(html).toContain(`Choose ${name}`);
    expect(html).not.toContain('Ask a workspace owner or admin to renew.');
    expect(html).not.toMatch(/No active plan|paused page/);
  });

  it('asks members without billing rights to find an owner or admin', () => {
    const html = renderBilling(makeMe(ENDED, { role: 'editor' }));
    expect(html).toContain('Ask a workspace owner or admin to renew.');
    expect(html).toContain('Only workspace owners and admins can change the plan.');
  });

  it('keeps the normal current-plan card for active plans', () => {
    const html = renderBilling(makeMe(activePlan()));
    expect(html).not.toContain('Data kept until');
    expect(html).toContain('>Plans</h2>');
  });

  it('the card copes with a missing end date', () => {
    const html = renderWith(
      <PlanEndedCard
        plan={{ ...ENDED, expiredAt: null, dataKeptUntil: null, dataDeletionAt: null }}
        usage={makeMe().usage}
        canManage
      />,
      newClient(),
    );
    expect(html).not.toContain('Ended on');
    expect(html).toContain('1 year after the plan ended');
  });
});

describe('settings page when the plan has ended', () => {
  const renderSettings = (me: Me, entry: string) =>
    renderWith(<SettingsPage />, newClient(me), entry, '/settings');
  const tabButton = (html: string, tab: string) =>
    html.match(new RegExp(`<button[^>]*id="settings-tabs-tab-${tab}"[^>]*>`))?.[0] ?? '';

  it('keeps Profile and Privacy & data, and locks the workspace tabs', () => {
    const html = renderSettings(makeMe(), '/settings');
    expect(html).toContain('Your profile');
    for (const tab of ['workspace', 'brand', 'templates'])
      expect(tabButton(html, tab), tab).toContain('disabled=""');
    for (const tab of ['profile', 'privacy']) expect(tabButton(html, tab), tab).not.toContain('disabled=""');
    expect(html).toContain('Workspace, Brand kit and Templates are locked until the plan is renewed.');
    expect(html.match(/\(locked until the plan is renewed\)/g)).toHaveLength(3);
  });

  it('falls back to Profile when a locked tab is asked for', () => {
    const html = renderSettings(makeMe(), '/settings?tab=templates');
    expect(html).toContain('Your profile');
    expect(html).not.toContain('No templates yet');
  });

  it('explains the retention and the deletion date on Privacy & data', () => {
    const html = renderSettings(makeMe(), '/settings?tab=privacy');
    expect(html).toContain('Download my data');
    expect(html).toContain('How long we keep your data');
    expect(html).toContain(
      "When a workspace's plan ends, its dynamic codes show an “expired” page and its dashboard is locked, but its data is kept for 1 year. Renew within that time and everything comes back, with the same short links. After that, the workspace's codes, files and analytics are deleted for good.",
    );
    expect(html).toContain(`This workspace's data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}`);
    expect(html).toContain(
      `Its plan ended on ${formatPlanDate(ENDED_AT)}. Renew before then to keep everything.`,
    );
  });

  it('shows the retention note without a deletion date while the plan is active, and every tab', () => {
    const html = renderSettings(makeMe(activePlan()), '/settings?tab=privacy');
    expect(html).toContain('How long we keep your data');
    expect(html).not.toContain('is kept until the end of');
    expect(html).not.toContain('locked until the plan is renewed');
    const member = renderWith(<RetentionCard me={{ plan: ENDED, role: 'viewer' }} />, newClient());
    expect(member).toContain('Ask a workspace owner or admin to renew.');
    expect(member).not.toContain('Choose a plan');
  });
});
