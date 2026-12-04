/**
 * Review fixes of 2026-09-28 for the plan-ended experience (the base rules are in plan-ended.test.tsx):
 *
 * - LOCK-1  the lock screen doesn't claim every dynamic code shows the expired page (paused ones stay paused);
 * - LOCK-4  "Leave" only for members who belong to another workspace too; a user left without any workspace gets a
 *           clear screen (log out / contact support) instead of an error, and can still accept an invite;
 * - TRUTH-02 WiFi copy: scanning never goes through our servers, but the details are saved with the code;
 * - TRUTH-03 what "Download my data" really holds, by role;
 * - TRUTH-04 once the last day kept is over, no past date: "due for deletion";
 * - TRUTH-05 `?org=<id>` links switch to that workspace (members only) and leave the URL;
 * - TRUTH-06 the nav card's renew button only for owners and admins;
 * - TRUTH-07 plan-end and retention dates are UTC days, "Oct 3, 2027 (UTC)", from dataKeptUntil;
 * - TRUTH-08 no "ended on <date>" when that date is only an estimate;
 * - TRUTH-11 the account-deletion dialog on handed-over workspaces whose plan has ended.
 *
 * Server-rendered (no DOM library installed); router behaviour is driven through createMemoryRouter.
 */
import {
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  getEffectivePlan,
  startOfUtcDay,
  type PlanInfo,
} from '@qrforge/shared';
import type { AdminOrgDetail, DeletionPreview, Me, TeamResponse } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getActiveOrgId, queryKeys, setActiveOrgId } from '../src/app/api/client';
import { WifiForm } from '../src/app/components/content/forms/basic';
import AdminPage from '../src/app/pages/admin/AdminPage';
import { adminPlanEndedText, adminRetentionLine } from '../src/app/pages/admin/AdminOrgs';
import InvitePage from '../src/app/pages/auth/InvitePage';
import { PlanEndedCard } from '../src/app/pages/billing/BillingPage';
import { singleModeInfo } from '../src/app/pages/editor/wizard';
import SettingsPage, {
  DeletionSummary,
  RetentionCard,
  transferredDataText,
} from '../src/app/pages/settings/SettingsPage';
import TeamPage from '../src/app/pages/team/TeamPage';
import { planEndedBannerText } from '../src/app/shell/Banners';
import { RequireAuth, isNoWorkspaceError } from '../src/app/shell/guards';
import { applyOrgSwitchOnNavigation, stripBasename } from '../src/app/shell/navigation';
import { NO_WORKSPACE_SUPPORT_HREF, NO_WORKSPACE_TITLE } from '../src/app/shell/NoWorkspaceScreen';
import {
  hasOrgParam,
  orgParamNavigation,
  orgParamOf,
  searchWithoutOrgParam,
} from '../src/app/shell/orgParam';
import { PlanCard, planEndedCardText } from '../src/app/shell/PlanCard';
import {
  EXPORT_WORKSPACE_CONTENTS,
  PlanEndedScreen,
  canLeaveWorkspace,
  exportContentsText,
} from '../src/app/shell/PlanEndedScreen';
import { DATA_DUE_TEXT, formatPlanDate, planEndDates, retentionStatus } from '../src/app/shell/planLock';
import { fetchMe, pendingOrgSwitch } from '../src/app/shell/useMe';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const NOW = Date.now();
const DAY = 86_400_000;

/** Trial ended 10 days ago: exact end date, data kept until the end of KEPT_UNTIL (356 days left, today included). */
const ENDED = getEffectivePlan({ trialEndsAt: NOW - 10 * DAY }, [], NOW);
const ENDED_AT = NOW - 10 * DAY;
const KEPT_UNTIL = startOfUtcDay(ENDED_AT + DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY);

/** Ended 400 days ago: the last day kept is long over, but the (rate-limited) wipe hasn't run yet. */
const DUE = getEffectivePlan({ trialEndsAt: NOW - 400 * DAY }, [], NOW);
const DUE_KEPT_UNTIL = startOfUtcDay(NOW - 400 * DAY + DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY);

/** Only an estimate of the end (e.g. a subscription revoked mid-period, or backdated): no "ended on" date. */
const ESTIMATED = getEffectivePlan({ expiredAt: NOW - 20 * DAY, expiredAtExact: false }, [], NOW);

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

/** A member (not owner) of Acme, optionally also in another workspace. */
function member(role: 'admin' | 'editor' | 'viewer', alsoElsewhere: boolean, plan: PlanInfo = ENDED): Me {
  return makeMe(plan, {
    role,
    orgs: [
      { id: 'o1', name: 'Acme', role },
      ...(alsoElsewhere ? [{ id: 'o2', name: 'Home', role: 'owner' as const }] : []),
    ],
  });
}

function newClient(me?: Me): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  if (me) qc.setQueryData(queryKeys.me, me);
  return qc;
}

/**
 * Server-renders `ui`; React's text separators and entity escapes are undone for matching. `&amp;` is decoded last,
 * so text that shows a literal entity (`&amp;quot;`) is decoded once, to `&quot;`, not twice.
 */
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
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

/** Puts `me` into the state a failed fetch leaves behind: status 'error', old data (if any) still cached. */
async function failMe(qc: QueryClient, error: ApiError, previous?: Me) {
  if (previous) qc.setQueryData(queryKeys.me, previous);
  await qc
    .query({
      queryKey: queryKeys.me,
      queryFn: (): Promise<Me> => Promise.reject(error),
      retry: false,
      staleTime: 0,
    })
    .catch(() => undefined);
}

const noWorkspace = () => new ApiError(403, 'forbidden', 'You are not a member of any workspace.');

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

beforeEach(() => {
  vi.stubGlobal('sessionStorage', new MemoryStorage());
  vi.stubGlobal('localStorage', new MemoryStorage());
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => vi.unstubAllGlobals());

const lockScreen = (me: Me, now = NOW) => renderWith(<PlanEndedScreen me={me} now={now} />, newClient(me));

// ───────────────────────── LOCK-1 ─────────────────────────

describe('LOCK-1: paused codes keep their paused page', () => {
  it('the lock screen no longer says all N dynamic codes show the expired page', () => {
    const html = lockScreen(makeMe());
    expect(html).toContain(
      'Your dynamic codes show an “expired” page to people who scan them. Codes you paused stay paused.',
    );
    expect(html).not.toMatch(/All [\d,]+ dynamic codes/);
    // the counts elsewhere stay right (static codes, the billing facts)
    expect(html).toContain('Your 3 static codes keep working');
  });
});

// ───────────────────────── LOCK-4 ─────────────────────────

describe('LOCK-4: leaving never strands anyone', () => {
  it('offers Leave only to non-owners who belong to another workspace too', () => {
    expect(canLeaveWorkspace(member('editor', true))).toBe(true);
    expect(canLeaveWorkspace(member('viewer', true))).toBe(true);
    expect(canLeaveWorkspace(member('admin', true))).toBe(true);
    expect(canLeaveWorkspace(member('editor', false))).toBe(false);
    expect(canLeaveWorkspace(member('admin', false))).toBe(false);
    expect(
      canLeaveWorkspace(
        makeMe(ENDED, {
          orgs: [
            { id: 'o1', name: 'Acme', role: 'owner' },
            { id: 'o2', name: 'B', role: 'editor' },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('the lock screen shows "Leave this workspace" only then', () => {
    const only = lockScreen(member('editor', false));
    expect(only).not.toContain('Leave this workspace');
    expect(only).not.toContain('Your other workspaces have their own plans');
    expect(only).toContain('Ask a workspace owner or admin to renew.');
    const elsewhere = lockScreen(member('editor', true));
    expect(elsewhere).toContain('Leave this workspace');
    expect(elsewhere).toContain(
      'Your other workspaces have their own plans. Switch to one from the workspace menu.',
    );
  });

  const team = (selfRole: 'editor' | 'viewer'): TeamResponse => ({
    members: [
      { userId: 'u9', email: 'owner@example.com', name: 'Olga', role: 'owner', createdAt: NOW - 9 * DAY },
      { userId: 'u1', email: 'ann@example.com', name: 'Ann', role: selfRole, createdAt: NOW - 2 * DAY },
    ],
    invites: [],
    seats: { used: 2, limit: 5 },
  });
  const teamPage = (me: Me) => {
    const qc = newClient(me);
    qc.setQueryData(queryKeys.team, team(me.role as 'editor' | 'viewer'));
    return renderWith(<TeamPage />, qc, '/team', '/team');
  };

  it('the Team page applies the same rule and says why there is no Leave', () => {
    const only = teamPage(member('editor', false, activePlan()));
    expect(only).toContain('(you)');
    expect(only).not.toMatch(/>\s*Leave\s*</);
    expect(only).toContain("This is your only workspace, so you can't leave it.");
    expect(only).toContain('delete your account in');
    expect(only).toContain('href="/settings?tab=privacy"');

    const elsewhere = teamPage(member('viewer', true, activePlan()));
    expect(elsewhere).toMatch(/>\s*Leave\s*</);
    expect(elsewhere).not.toContain('This is your only workspace');
  });

  it('a /me 403 (no workspace left) is recognised, and only that', () => {
    expect(isNoWorkspaceError(noWorkspace())).toBe(true);
    expect(isNoWorkspaceError(new ApiError(401, 'unauthenticated', 'Please sign in.'))).toBe(false);
    expect(isNoWorkspaceError(new ApiError(500, 'internal', 'Oops'))).toBe(false);
    expect(isNoWorkspaceError(new Error('x'))).toBe(false);
  });

  it('fetchMe ends in that 403 when even the default workspace is gone', async () => {
    setActiveOrgId('o1'); // the workspace the user just left
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: 'forbidden', message: 'You are not a member of any workspace.' } }),
          {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const err = await fetchMe().catch((e: unknown) => e);
    expect(isNoWorkspaceError(err)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2); // with X-Org-Id, then without
    expect(getActiveOrgId()).toBeNull();
  });

  const guarded = (
    <RequireAuth>
      <p>Secret workspace content</p>
    </RequireAuth>
  );

  it('shows a clear screen with Log out and Contact support instead of an error', async () => {
    const qc = newClient();
    qc.setQueryDefaults(queryKeys.me, { retryOnMount: false });
    await failMe(qc, noWorkspace());
    const html = renderWith(guarded, qc, '/', '*');
    expect(html).toContain(`>${NO_WORKSPACE_TITLE}</h1>`);
    expect(NO_WORKSPACE_TITLE).toBe("You're not in any workspace");
    expect(html).toContain("Your account doesn't belong to any workspace anymore.");
    expect(html).toContain('To get back in, ask a workspace owner or admin to invite you again.');
    expect(html).toContain(
      'If you sign in again without an invite, we create a new, empty workspace for you.',
    );
    expect(html).toMatch(/>\s*Log out\s*</);
    expect(html).toContain(`href="${NO_WORKSPACE_SUPPORT_HREF}"`);
    expect(NO_WORKSPACE_SUPPORT_HREF).toBe('/help/contact?topic=account');
    expect(html).toContain('Contact support');
    expect(html).not.toContain('Could not load your account');
    expect(html).not.toContain('Secret workspace content');
  });

  it('also replaces a stale cached account (nothing of a workspace can load any more)', async () => {
    const qc = newClient();
    await failMe(qc, noWorkspace(), member('editor', false, activePlan()));
    const html = renderWith(guarded, qc, '/codes/c1', '*');
    expect(html).toContain(NO_WORKSPACE_TITLE);
    expect(html).toContain(
      'signed in as <strong class="break-all font-semibold text-ink">ann@example.com</strong>',
    );
    expect(html).not.toContain('Secret workspace content');
  });

  it('lets such a user accept an invite (the way back in)', async () => {
    const qc = newClient();
    qc.setQueryDefaults(queryKeys.me, { retryOnMount: false });
    await failMe(qc, noWorkspace());
    const html = renderWith(<InvitePage />, qc, '/invite?token=abcdefghijklmnop', '/invite');
    expect(html).toContain('Joining the workspace');
    expect(html).not.toContain(NO_WORKSPACE_TITLE);
  });
});

// ───────────────────────── TRUTH-02 ─────────────────────────

describe('TRUTH-02: WiFi details are saved with the code', () => {
  const SERVER_CLAIM = /never (touch|reach)(es)? our servers|never on our servers|stay inside the code/;

  it('the wizard says scanning never goes through our servers, and that the details are saved', () => {
    const body = singleModeInfo('wifi')?.body ?? '';
    expect(body).toContain('Scanning it never goes through our servers');
    expect(body).toContain('keeps working even if your plan ends');
    expect(body).toContain('saved with the code in your workspace, so you can download it again');
    expect(body).not.toMatch(SERVER_CLAIM);
  });

  it('the WiFi form says the same', () => {
    const html = renderToString(
      <WifiForm
        ctx={{
          type: 'wifi',
          mode: 'static',
          value: { ssid: 'Cafe', encryption: 'WPA', password: 'secret' },
          set: () => undefined,
          replace: () => undefined,
          errors: {},
        }}
      />,
    )
      .replaceAll('<!-- -->', '')
      .replaceAll('&#x27;', "'");
    expect(html).toContain('WiFi codes are always static: scanning one never goes through our servers');
    expect(html).toContain('The network name and password are saved with the code in your workspace');
    expect(html).not.toMatch(SERVER_CLAIM);
  });

  it('the lock screen says scanning static codes never reaches our servers', () => {
    const html = lockScreen(makeMe());
    expect(html).toContain('so scanning them never reaches our servers and nobody can switch them off.');
    expect(html).not.toContain('so they never reach our servers');
  });
});

// ───────────────────────── TRUTH-03 ─────────────────────────

describe('TRUTH-03: what "Download my data" holds', () => {
  it('Settings → Privacy & data describes the export exactly', () => {
    const html = renderWith(
      <SettingsPage />,
      newClient(makeMe(activePlan())),
      '/settings?tab=privacy',
      '/settings',
    );
    expect(html).toContain('Download your data');
    expect(html).toContain("A JSON file. What's in it depends on your role in each workspace:");
    expect(html).toContain(
      'Your own data:</strong> your profile, the workspaces you belong to with your role in each, and your support messages. Everyone gets this.',
    );
    expect(html).toContain(
      "Workspace data:</strong> for every workspace where you're an owner or admin, its codes, folders, templates, domains, feedback responses and daily scan totals, plus its members, invites and subscriptions. Editors and viewers don't get this part.",
    );
    expect(html).toContain("Uploaded files aren't included, but each code lists the files it uses.");
    expect(html).not.toContain('A JSON file with your profile, workspaces, codes, folders and templates.');
    expect(EXPORT_WORKSPACE_CONTENTS).toBe(
      'codes, folders, templates, domains, feedback responses and daily scan totals, plus its members, invites and subscriptions',
    );
  });

  it('the lock screen explains the download by role', () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(exportContentsText(role)).toBe(
        "Download my data gives you a JSON file with this workspace's codes, folders, templates, domains, feedback responses and daily scan totals, plus its members, invites and subscriptions. Uploaded files aren't included, but each code lists the files it uses.",
      );
    }
    expect(exportContentsText('editor')).toBe(
      "As an editor, your download only has your own profile, memberships and support messages. Owners and admins can download this workspace's codes and other data.",
    );
    expect(exportContentsText('viewer')).toMatch(/^As a viewer, your download only has your own profile/);

    const html = lockScreen(member('viewer', false));
    expect(html).toContain(exportContentsText('viewer'));
    // the button points at its explanation
    expect(html).toMatch(/<button[^>]*aria-describedby="plan-ended-export-note"[^>]*>/);
    expect(html).toContain('id="plan-ended-export-note"');
    expect(lockScreen(makeMe())).toContain(exportContentsText('owner'));
  });
});

// ───────────────────────── TRUTH-04 ─────────────────────────

describe('TRUTH-04: after the last day kept, no past date', () => {
  it('the status turns "due" exactly when the last day kept is over', () => {
    const lastDay = Date.UTC(2027, 9, 3);
    const plan = { plan: 'none' as const, dataKeptUntil: lastDay, dataDeletionAt: lastDay + 5 * 3600_000 };
    expect(retentionStatus(plan, lastDay + DAY - 1)).toEqual({
      kind: 'kept',
      keptUntil: lastDay,
      countdown: '1 day left',
    });
    expect(retentionStatus(plan, lastDay + DAY)).toEqual({ kind: 'due' });
    expect(retentionStatus(plan, lastDay + 30 * DAY)).toEqual({ kind: 'due' });
    expect(retentionStatus(DUE, NOW)).toEqual({ kind: 'due' });
    expect(DATA_DUE_TEXT).toBe(
      'Your data is due for deletion and may be removed at any time. Renew now to keep it.',
    );
  });

  const pastDate = formatPlanDate(DUE_KEPT_UNTIL);

  it('the lock screen says the data is due for deletion, without a date or countdown', () => {
    const html = lockScreen(makeMe(DUE));
    expect(html).toContain('>Your data is due for deletion</h2>');
    expect(html).toContain(
      "It may be removed at any time. Renew now to keep it. Once it is deleted, it can't be recovered.",
    );
    expect(html).toContain('Renew now and everything works again instantly, with the same short links.');
    expect(html).not.toContain(pastDate);
    expect(html).not.toMatch(/days? left/);
    expect(html).not.toContain('Renew before then');
  });

  it('so do the banner, the nav card, Billing, Settings and the admin pages', () => {
    expect(planEndedBannerText(DUE, true, NOW)).toBe(
      `Dynamic codes show an “expired” page and the dashboard is locked. ${DATA_DUE_TEXT}`,
    );
    expect(planEndedBannerText(DUE, false, NOW)).toBe(
      `Dynamic codes show an “expired” page and the dashboard is locked. ${DATA_DUE_TEXT} Ask a workspace owner or admin to renew.`,
    );
    expect(planEndedCardText(DUE, NOW)).toBe(
      'Dynamic codes show an “expired” page. Your data is due for deletion and may be removed at any time.',
    );

    const billing = renderWith(
      <PlanEndedCard plan={DUE} usage={makeMe().usage} canManage now={NOW} />,
      newClient(),
    );
    expect(billing).toContain(DATA_DUE_TEXT);
    expect(billing).toContain('Data deletion');
    expect(billing).toContain('Due now');
    expect(billing).not.toContain('Data kept until');
    expect(billing).not.toContain(pastDate);
    expect(billing).not.toMatch(/days? left/);

    const settings = renderWith(<RetentionCard me={{ plan: DUE, role: 'owner' }} now={NOW} />, newClient());
    expect(settings).toContain("This workspace's data is due for deletion");
    expect(settings).toContain('It may be removed at any time. Renew now to keep it.');
    expect(settings).not.toContain(pastDate);
    const viewer = renderWith(<RetentionCard me={{ plan: DUE, role: 'viewer' }} now={NOW} />, newClient());
    expect(viewer).toContain('It may be removed at any time. Ask a workspace owner or admin to renew now.');

    const org = {
      plan: 'none' as const,
      expiredAt: DUE.expiredAt,
      expiredAtExact: true,
      dataKeptUntil: DUE.dataKeptUntil,
    };
    expect(adminRetentionLine(org, NOW)).toBe('data due for deletion');
    expect(adminPlanEndedText(org, NOW)).toContain(
      'Its data is due for deletion and may be removed at any time.',
    );
    expect(adminPlanEndedText(org, NOW)).not.toContain(pastDate);
  });
});

// ───────────────────────── TRUTH-05 ─────────────────────────

describe('TRUTH-05: ?org=<id> links open that workspace', () => {
  const me = makeMe(activePlan(), {
    orgs: [
      { id: 'o1', name: 'Acme', role: 'owner' },
      { id: 'o2', name: 'Beta Cafe', role: 'editor' },
    ],
  });
  const at = (url: string, state: unknown = null) => {
    const u = new URL(url, 'https://app.example');
    return { pathname: u.pathname, search: u.search, hash: u.hash, state };
  };

  it('reads and drops the parameter, keeping everything else', () => {
    expect(hasOrgParam('?org=o2')).toBe(true);
    expect(hasOrgParam('?org=')).toBe(true);
    expect(hasOrgParam('?tab=privacy')).toBe(false);
    expect(orgParamOf('?tab=privacy&org=o2')).toBe('o2');
    expect(orgParamOf('?org=%20')).toBeNull();
    expect(searchWithoutOrgParam('?tab=privacy&org=o2')).toBe('?tab=privacy');
    expect(searchWithoutOrgParam('?org=o2')).toBe('');
    expect(searchWithoutOrgParam('?org=o2&org=o3&x=1')).toBe('?x=1');
  });

  it('switches members to that workspace on the same page, and ignores anything else silently', () => {
    expect(orgParamNavigation(at('/billing?org=o2'), me)).toEqual({
      to: { pathname: '/billing', search: '', hash: '' },
      options: { replace: true, state: { qfSwitchOrg: 'o2' } },
      switchTo: 'o2',
    });
    expect(orgParamNavigation(at('/settings?tab=privacy&org=o2#x'), me)).toMatchObject({
      to: { pathname: '/settings', search: '?tab=privacy', hash: '#x' },
      switchTo: 'o2',
    });
    // not a member, already active, or empty: only dropped (the current state is kept)
    for (const url of ['/billing?org=o9', '/billing?org=o1', '/billing?org=']) {
      expect(orgParamNavigation(at(url, { keep: 1 }), me), url).toEqual({
        to: { pathname: '/billing', search: '', hash: '' },
        options: { replace: true, state: { keep: 1 } },
        switchTo: null,
      });
    }
    expect(orgParamNavigation(at('/billing?tab=x'), me)).toBeNull();
  });

  /** What useOrgParam does, on a data router like the app's (basename /app, switches applied by navigation.ts). */
  async function followOrgParam(entries: string[]) {
    const router = createMemoryRouter([{ path: '*', element: null }], {
      initialEntries: entries,
      initialIndex: entries.length - 1,
      basename: '/app',
    });
    const qc = newClient(me);
    qc.setQueryData(queryKeys.billing, { cached: 'o1' });
    setActiveOrgId('o1');
    const off = applyOrgSwitchOnNavigation(router, qc, '/app');
    const location = router.state.location;
    const next = orgParamNavigation({ ...location, pathname: stripBasename(location.pathname, '/app') }, me);
    if (next) await router.navigate(next.to, next.options);
    return { router, qc, off };
  }

  it('end to end: switches, resets the old workspace, and leaves /app/billing without ?org (replace)', async () => {
    const { router, qc, off } = await followOrgParam(['/app/codes', '/app/billing?org=o2']);
    await vi.waitFor(() => expect(pendingOrgSwitch(router.state.location.state)).toBeNull());
    expect(getActiveOrgId()).toBe('o2');
    expect(router.state.location.pathname).toBe('/app/billing');
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(qc.getQueryData(queryKeys.me)).toBeUndefined(); // refetched for o2
    expect(qc.getQueryData(queryKeys.billing)).toBeUndefined();
    // Back goes to the page before the link, Forward to billing without ?org, and neither switches again
    setActiveOrgId('o3');
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe('/app/codes');
    await router.navigate(1);
    expect(router.state.location.pathname + router.state.location.search).toBe('/app/billing');
    expect(getActiveOrgId()).toBe('o3');
    off();
    router.dispose();
  });

  it('end to end: a workspace the user is not in only disappears from the URL', async () => {
    const { router, qc, off } = await followOrgParam(['/app/settings?tab=privacy&org=o9']);
    expect(router.state.location.pathname + router.state.location.search).toBe('/app/settings?tab=privacy');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(getActiveOrgId()).toBe('o1');
    expect(qc.getQueryData(queryKeys.me)).toBeDefined(); // nothing reset
    expect(qc.getQueryData(queryKeys.billing)).toEqual({ cached: 'o1' });
    off();
    router.dispose();
  });

  it('rides on the navigation: a blocked navigation never switches', async () => {
    const router = createMemoryRouter([{ path: '*', element: null }], {
      initialEntries: ['/app/billing?org=o2'],
      basename: '/app',
    });
    const qc = newClient(me);
    setActiveOrgId('o1');
    const off = applyOrgSwitchOnNavigation(router, qc, '/app');
    let block = true;
    router.getBlocker('guard', () => block);
    const location = router.state.location;
    const next = orgParamNavigation({ ...location, pathname: stripBasename(location.pathname, '/app') }, me)!;
    await router.navigate(next.to, next.options);
    expect(router.state.blockers.get('guard')?.state).toBe('blocked');
    expect(getActiveOrgId()).toBe('o1');
    expect(qc.getQueryData(queryKeys.me)).toBeDefined();
    block = false;
    router.state.blockers.get('guard')?.proceed?.();
    await vi.waitFor(() => expect(getActiveOrgId()).toBe('o2'));
    off();
    router.deleteBlocker('guard');
    router.dispose();
  });

  it('holds the page back while ?org is still in the URL (nothing of the old workspace loads)', () => {
    const guarded = (
      <RequireAuth>
        <p>Billing of the active workspace</p>
      </RequireAuth>
    );
    const pending = renderWith(guarded, newClient(me), '/billing?org=o2', '*');
    expect(pending).toContain('Loading your workspace');
    expect(pending).not.toContain('Billing of the active workspace');
    expect(renderWith(guarded, newClient(me), '/billing', '*')).toContain('Billing of the active workspace');
  });
});

// ───────────────────────── TRUTH-06 ─────────────────────────

describe('TRUTH-06: the nav card only offers renewing to people who can', () => {
  const card = (m: Me) => renderWith(<PlanCard me={m} now={NOW} />, newClient(m));

  it('owners and admins get "Choose a plan"', () => {
    for (const m of [makeMe(), member('admin', false)]) {
      const html = card(m);
      expect(html).toMatch(/<a[^>]*href="\/billing"[^>]*>Choose a plan<\/a>/);
      expect(html).not.toContain('Ask a workspace owner or admin to renew.');
      expect(html).not.toContain('See billing');
    }
  });

  it('editors and viewers are asked to find an owner or admin, with a plain link to Billing', () => {
    for (const role of ['editor', 'viewer'] as const) {
      const html = card(member(role, false));
      expect(html, role).not.toContain('Choose a plan');
      expect(html).toContain('Ask a workspace owner or admin to renew.');
      expect(html).toMatch(/<a[^>]*href="\/billing"[^>]*>See billing<\/a>/);
    }
  });
});

// ───────────────────────── TRUTH-07 ─────────────────────────

describe('TRUTH-07: plan dates are UTC days from dataKeptUntil', () => {
  /** Ended at 00:30 UTC on Oct 3, 2026: still Oct 2 in Los Angeles. Kept until the end of Oct 3, 2027 (UTC). */
  const endedAt = Date.UTC(2026, 9, 3, 0, 30);
  const plan: PlanInfo = getEffectivePlan(
    { expiredAt: endedAt, expiredAtExact: true },
    [],
    Date.UTC(2026, 9, 10),
  );
  const now = Date.UTC(2026, 9, 10, 12);

  it('the fixture is what the server sends', () => {
    expect(plan.dataKeptUntil).toBe(Date.UTC(2027, 9, 3));
    expect(plan.expiredAtExact).toBe(true);
  });

  it('every surface shows the UTC day with "(UTC)", whatever the viewer\'s time zone', () => {
    const originalZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      process.env.TZ = 'America/Los_Angeles';
      const lock = lockScreen(makeMe(plan), now);
      expect(lock).toContain('ended on <strong class="font-semibold text-ink">Oct 3, 2026 (UTC)</strong>.');
      expect(lock).toContain('Your data is kept until the end of Oct 3, 2027 (UTC)');
      expect(lock).toContain('Renew before the end of Oct 3, 2027 (UTC)');
      expect(lock).not.toMatch(/Oct 2, 202[67]/);

      expect(planEndedBannerText(plan, true, now)).toContain(
        'Your data is kept until the end of Oct 3, 2027 (UTC), so you have 359 days left to renew.',
      );
      expect(planEndedCardText(plan, now)).toBe(
        'Dynamic codes show an “expired” page. Your data is kept until the end of Oct 3, 2027 (UTC).',
      );

      const billing = renderWith(
        <PlanEndedCard plan={plan} usage={makeMe().usage} canManage now={now} />,
        newClient(),
      );
      expect(billing).toContain('Oct 3, 2026 (UTC)');
      expect(billing).toContain(
        'The end of Oct 3, 2027 (UTC)<span class="font-normal text-muted"> · 359 days left</span>',
      );

      const settings = renderWith(<RetentionCard me={{ plan, role: 'owner' }} now={now} />, newClient());
      expect(settings).toContain("This workspace's data is kept until the end of Oct 3, 2027 (UTC)");
      expect(settings).toContain('Its plan ended on Oct 3, 2026 (UTC).');

      const org = {
        plan: 'none' as const,
        expiredAt: endedAt,
        expiredAtExact: true,
        dataKeptUntil: plan.dataKeptUntil,
      };
      expect(adminRetentionLine(org, now)).toBe('data kept until Oct 3, 2027 (UTC)');
      expect(adminPlanEndedText(org, now)).toMatch(
        /^It ended on Oct 3, 2026 \(UTC\)\. .* Its data is kept until the end of Oct 3, 2027 \(UTC\), so it has 359 days left to renew\./,
      );
    } finally {
      process.env.TZ = originalZone;
    }
  });

  it('the deletion date is dataKeptUntil (a later day promised in an email wins over the computed one)', () => {
    const promised = { ...plan, dataKeptUntil: Date.UTC(2027, 9, 20) };
    expect(planEndedCardText(promised, now)).toContain('kept until the end of Oct 20, 2027 (UTC).');
    expect(planEndDates(promised).deletableFrom).toBe(Date.UTC(2027, 9, 21));
  });

  it('the admin detail page renders it', () => {
    const detail: AdminOrgDetail = {
      id: 'o9',
      name: 'Beta Cafe',
      ownerEmail: 'owner@beta.example',
      plan: 'none',
      planSource: 'none',
      planOverride: null,
      trialEndsAt: null,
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
    const qc = newClient(makeMe(activePlan(), { user: { ...makeMe().user, isAdmin: true } }));
    qc.setQueryData(queryKeys.admin('org', 'o9'), detail);
    const html = renderWith(<AdminPage />, qc, '/admin/orgs/o9', '/admin/*');
    expect(html).toContain(`It ended on ${formatPlanDate(ENDED_AT)}.`);
    expect(html).toContain(`Its data is kept until the end of ${formatPlanDate(KEPT_UNTIL)}`);
    expect(html).not.toContain('Its data is deleted on');
  });
});

// ───────────────────────── TRUTH-08 ─────────────────────────

describe('TRUTH-08: no "ended on" date when it is only an estimate', () => {
  it('the fixture is an estimate', () => {
    expect(ESTIMATED.plan).toBe('none');
    expect(ESTIMATED.expiredAtExact).toBe(false);
    expect(ESTIMATED.expiredAt).toBe(NOW - 20 * DAY);
    expect(planEndDates(ESTIMATED).endedAt).toBeNull();
    // the retention date is still known
    expect(planEndDates(ESTIMATED).keptUntil).toBe(
      startOfUtcDay(NOW - 20 * DAY + DATA_RETENTION_AFTER_EXPIRY_DAYS * DAY),
    );
    // older responses without the flag: not exact either
    expect(planEndDates({ ...ENDED, expiredAtExact: undefined }).endedAt).toBeNull();
  });

  it('the lock screen, Billing, Settings and admin say "has ended" without a date', () => {
    const endDate = formatPlanDate(NOW - 20 * DAY);
    const lock = lockScreen(makeMe(ESTIMATED));
    expect(lock).toContain('The plan for <strong class="font-semibold text-ink">Acme</strong> has ended.');
    expect(lock).not.toContain('ended on');
    expect(lock).toContain('Your data is kept until the end of');

    const billing = renderWith(
      <PlanEndedCard plan={ESTIMATED} usage={makeMe().usage} canManage now={NOW} />,
      newClient(),
    );
    expect(billing).not.toContain('Ended on');
    expect(billing).not.toContain(endDate);
    expect(billing).toContain('Data kept until');

    const settings = renderWith(
      <RetentionCard me={{ plan: ESTIMATED, role: 'owner' }} now={NOW} />,
      newClient(),
    );
    expect(settings).not.toContain('Its plan ended on');
    expect(settings).toContain('Renew before then to keep everything.');

    const org = {
      plan: 'none' as const,
      expiredAt: NOW - 20 * DAY,
      expiredAtExact: false,
      dataKeptUntil: ESTIMATED.dataKeptUntil,
    };
    expect(adminPlanEndedText(org, NOW)).not.toContain('It ended on');
    expect(adminPlanEndedText(org, NOW)).toMatch(/^Its dashboard is locked/);
  });
});

// ───────────────────────── TRUTH-11 ─────────────────────────

describe('TRUTH-11: handing over a workspace whose plan has ended', () => {
  const lastDay = Date.UTC(2027, 9, 3);
  const preview: DeletionPreview = {
    workspacesDeleted: [],
    workspacesTransferred: [
      {
        id: 'o2',
        name: 'Team',
        newOwnerEmail: 'bea@example.com',
        planEnded: false,
        dataKeptUntil: null,
        dataDeletionAt: null,
      },
      {
        id: 'o3',
        name: 'Old Shop',
        newOwnerEmail: 'cy@example.com',
        planEnded: true,
        dataKeptUntil: lastDay,
        dataDeletionAt: lastDay + 7 * 3600_000,
      },
    ],
    subscriptionsCancelled: 0,
  };
  const summary = (p: DeletionPreview, now: number) =>
    renderToString(<DeletionSummary preview={p} now={now} />)
      .replaceAll('<!-- -->', '')
      .replaceAll('&#x27;', "'");

  it('says the new owner gets a locked workspace, and until when its data is kept', () => {
    const html = summary(preview, Date.UTC(2026, 9, 10));
    expect(html).toContain('This workspace gets a new owner and keeps working:');
    expect(html).toContain('bea@example.com');
    expect(html).toContain(
      'This workspace gets a new owner, but its plan has ended, so it stays locked until someone renews:',
    );
    expect(html).toContain('cy@example.com');
    expect(html).toContain('Its data is kept until the end of Oct 3, 2027 (UTC).');
    // the ended one is not in the "keeps working" list
    const working = html.slice(html.indexOf('keeps working:'), html.indexOf('stays locked'));
    expect(working).not.toContain('Old Shop');
  });

  it('plural wording, the due state, and older previews without the dates', () => {
    const allEnded: DeletionPreview = {
      ...preview,
      workspacesTransferred: preview.workspacesTransferred.map((w) => ({
        ...w,
        planEnded: true,
        dataKeptUntil: lastDay,
      })),
    };
    const html = summary(allEnded, Date.UTC(2026, 9, 10));
    expect(html).toContain(
      'These workspaces get a new owner, but their plans have ended, so they stay locked until someone renews:',
    );
    expect(html).not.toContain('keeps working');
    expect(transferredDataText({ dataKeptUntil: lastDay }, lastDay + 2 * DAY)).toBe(
      'Its data is due for deletion and may be removed at any time.',
    );
    expect(transferredDataText({ dataKeptUntil: null, dataDeletionAt: null }, NOW)).toBe(
      'Its data is kept for 1 year after its plan ended, then deleted.',
    );
    expect(transferredDataText({ dataDeletionAt: lastDay + 3600_000 }, Date.UTC(2026, 9, 10))).toBe(
      'Its data is kept until the end of Oct 3, 2027 (UTC).',
    );
  });
});
