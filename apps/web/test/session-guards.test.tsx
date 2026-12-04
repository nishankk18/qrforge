/**
 * Session and workspace handling in the shell: the 401 redirect loop, failed background refreshes of /me,
 * workspace switches vs. the unsaved-changes guard, losing access to a workspace, and the upgrade dialog on
 * route changes. No DOM library is installed, so pages are server-rendered and router/query behaviour is driven
 * directly through createMemoryRouter and QueryClient/QueryObserver.
 */
import { getEffectivePlan } from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, getActiveOrgId, queryKeys, setActiveOrgId } from '../src/app/api/client';
import { shouldBlockLeave } from '../src/app/components/codes/useUnsavedChangesGuard';
import LoginPage from '../src/app/pages/auth/LoginPage';
import { RequireAuth, handleOrgAccessLost, isSignedOutError } from '../src/app/shell/guards';
import {
  applyOrgSwitchOnNavigation,
  closeUpgradeDialogOnPageChange,
  stripBasename,
} from '../src/app/shell/navigation';
import { closeUpgradeDialog, getUpgradeRequest, openUpgradeDialog } from '../src/app/shell/upgrade';
import {
  clearSignedOutData,
  fetchMe,
  onOrgAccessLost,
  pendingOrgSwitch,
  resetWorkspaceQueries,
  switchOrgState,
} from '../src/app/shell/useMe';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const NOW = Date.now();
const DAY = 86_400_000;

function makeMe(orgId = 'o1'): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: false,
      marketingOptIn: false,
      createdAt: NOW - 10 * DAY,
    },
    org: { id: orgId, name: `Org ${orgId}`, brandDesign: null, onboarding: {}, createdAt: NOW - 2 * DAY },
    role: 'owner',
    orgs: [
      { id: 'o1', name: 'Org o1', role: 'owner' },
      { id: 'o2', name: 'Org o2', role: 'editor' },
    ],
    plan: getEffectivePlan({ trialEndsAt: NOW + 5 * DAY }, [], NOW),
    usage: { dynamicCodes: 2, staticCodes: 1, scansThisMonth: 12, seats: 1, domains: 0, storageBytes: 0 },
  };
}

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

const unauthenticated = () => new ApiError(401, 'unauthenticated', 'Please sign in.');
const serverError = () => new ApiError(500, 'internal', 'Something went wrong on our side.');

/** Puts `me` into the state a failed refetch leaves behind: status 'error', old data (if any) still cached. */
async function failMe(qc: QueryClient, error: ApiError, previous?: Me) {
  if (previous) qc.setQueryData(queryKeys.me, previous);
  const queryFn = (): Promise<Me> => Promise.reject(error);
  await qc.query({ queryKey: queryKeys.me, queryFn, retry: false, staleTime: 0 }).catch(() => undefined);
}

function render(ui: ReactNode, entry: string, path: string, qc: QueryClient): string {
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

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
}

const guarded = (
  <RequireAuth>
    <p>Secret workspace content</p>
  </RequireAuth>
);

beforeEach(() => {
  vi.stubGlobal('sessionStorage', new MemoryStorage());
  vi.stubGlobal('localStorage', new MemoryStorage());
  // nothing may hit the network unless a test says so
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  closeUpgradeDialog();
});

// ───────────────────────── WEBAPP-401-LOOP ─────────────────────────

describe('signed out after a successful /me (no redirect loop)', () => {
  it('a failed refetch keeps the old user in `data` but is never a success', async () => {
    const qc = new QueryClient();
    let signedIn = true;
    const observer = new QueryObserver<Me, ApiError>(qc, {
      queryKey: queryKeys.me,
      queryFn: async () => {
        if (!signedIn) throw unauthenticated();
        return makeMe();
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));

    signedIn = false; // logged out in another tab / session expired
    await qc.invalidateQueries({ queryKey: queryKeys.me });
    const result = observer.getCurrentResult();
    expect(result.isError).toBe(true);
    expect(isSignedOutError(result.error)).toBe(true);
    expect(result.data?.user.email).toBe('ann@example.com'); // the stale user the old check trusted
    expect(result.isSuccess).toBe(false); // what LoginPage now checks
    unsubscribe();
  });

  it('the login page shows the sign-in form instead of sending the stale user back', async () => {
    const qc = newClient();
    await failMe(qc, unauthenticated(), makeMe());
    const html = render(<LoginPage />, '/login?redirect=%2Fapp%2Fcodes%2Fc1', '/login', qc);
    expect(html).toContain('Email me a sign-in link');
  });

  it('the login page still sends a really signed-in user on', () => {
    const qc = newClient();
    qc.setQueryData(queryKeys.me, makeMe());
    const html = render(<LoginPage />, '/login?redirect=%2Fapp%2Fcodes%2Fc1', '/login', qc);
    expect(html).not.toContain('Email me a sign-in link');
  });

  it('RequireAuth redirects on 401 even while the old user is still cached', async () => {
    const qc = newClient();
    await failMe(qc, unauthenticated(), makeMe());
    const html = render(guarded, '/codes/c1', '*', qc);
    expect(html).not.toContain('Secret workspace content');
    expect(html).not.toContain('Could not load your account');
    expect(html).not.toContain('Loading your workspace');
  });

  it('forgets the old session: every cached query except auth lookups, and the active workspace', () => {
    const qc = newClient();
    qc.setQueryData(queryKeys.me, makeMe('o2'));
    qc.setQueryData(queryKeys.codes({ page: 1 }), { items: [], total: 0 });
    qc.setQueryData(queryKeys.folders, { items: [], total: 0 });
    qc.setQueryData(queryKeys.team, { members: [] });
    qc.setQueryData(queryKeys.providers, { google: true });
    setActiveOrgId('o2');

    clearSignedOutData(qc);

    expect(qc.getQueryData(queryKeys.me)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.codes({ page: 1 }))).toBeUndefined();
    expect(qc.getQueryData(queryKeys.folders)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.team)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.providers)).toEqual({ google: true });
    expect(getActiveOrgId()).toBeNull();
  });
});

// ───────────────────────── WEBAPP-ME-BG-ERROR ─────────────────────────

describe('a failed background refresh of /me', () => {
  it('keeps the page (and its unsaved drafts) when the account is still cached', async () => {
    const qc = newClient();
    await failMe(qc, serverError(), makeMe());
    const html = render(guarded, '/codes/c1', '*', qc);
    expect(html).toContain('Secret workspace content');
    expect(html).not.toContain('Could not load your account');
  });

  it('also keeps the page after a network failure', async () => {
    const qc = newClient();
    await failMe(qc, new ApiError(0, 'network', 'Could not reach the server.'), makeMe());
    expect(render(guarded, '/codes/c1', '*', qc)).toContain('Secret workspace content');
  });

  it('shows the full-screen error only when the first load failed', async () => {
    const qc = newClient();
    // no refetch on mount, so the server render sees the error state itself
    qc.setQueryDefaults(queryKeys.me, { retryOnMount: false });
    await failMe(qc, serverError());
    const html = render(guarded, '/codes/c1', '*', qc);
    expect(html).toContain('Could not load your account');
    expect(html).not.toContain('Secret workspace content');
  });

  it('shows the spinner while the first load is running', () => {
    const html = render(guarded, '/codes/c1', '*', newClient());
    expect(html).toContain('Loading your workspace');
  });
});

// ───────────────────────── WEBAPP-ORGSWITCH-BLOCKED ─────────────────────────

describe('switching workspace with unsaved changes', () => {
  it('encodes the switch in the navigation state', () => {
    expect(pendingOrgSwitch(switchOrgState('o2'))).toBe('o2');
    expect(pendingOrgSwitch(null)).toBeNull();
    expect(pendingOrgSwitch({ other: 1 })).toBeNull();
    expect(pendingOrgSwitch({ qfSwitchOrg: '' })).toBeNull();
    expect(pendingOrgSwitch('o2')).toBeNull();
  });

  it('makes router paths relative to the basename before navigating again', () => {
    expect(stripBasename('/app', '/app')).toBe('/');
    expect(stripBasename('/app/', '/app')).toBe('/');
    expect(stripBasename('/app/codes/abc', '/app')).toBe('/codes/abc');
    expect(stripBasename('/application', '/app')).toBe('/application');
    expect(stripBasename('/codes/abc', '/')).toBe('/codes/abc');
  });

  it('changes nothing while the guard blocks, and switches once the user confirms leaving', async () => {
    // same shape as the app: data router with the /app basename
    const router = createMemoryRouter([{ path: '*', element: null }], {
      initialEntries: ['/app/codes/abc'],
      basename: '/app',
    });
    const qc = newClient();
    qc.setQueryData(queryKeys.me, makeMe('o1'));
    qc.setQueryData(queryKeys.code('abc'), { id: 'abc' });
    setActiveOrgId('o1');
    const off = applyOrgSwitchOnNavigation(router, qc, '/app');

    // the code detail page's unsaved-changes guard (same rule useUnsavedChangesGuard registers)
    let dirty = true;
    router.getBlocker('guard', ({ currentLocation, nextLocation }) =>
      shouldBlockLeave({
        dirty,
        now: Date.now(),
        bypassUntil: 0,
        currentPathname: currentLocation.pathname,
        nextPathname: nextLocation.pathname,
      }),
    );

    // useSwitchOrg → navigate('/', { state }) → blocked
    await router.navigate('/', { state: switchOrgState('o2') });
    expect(router.state.location.pathname).toBe('/app/codes/abc');
    expect(router.state.blockers.get('guard')?.state).toBe('blocked');
    expect(getActiveOrgId()).toBe('o1');
    expect(qc.getQueryData(queryKeys.me)).toBeDefined();
    expect(qc.getQueryData(queryKeys.code('abc'))).toBeDefined();

    // "Keep editing"
    router.state.blockers.get('guard')?.reset?.();
    expect(router.state.location.pathname).toBe('/app/codes/abc');
    expect(getActiveOrgId()).toBe('o1');
    expect(qc.getQueryData(queryKeys.code('abc'))).toBeDefined();

    // pick the workspace again, then "Leave page"
    await router.navigate('/', { state: switchOrgState('o2') });
    expect(router.state.blockers.get('guard')?.state).toBe('blocked');
    dirty = false;
    router.state.blockers.get('guard')?.proceed?.();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(getActiveOrgId()).toBe('o2');
    expect(qc.getQueryData(queryKeys.me)).toBeUndefined(); // reset → refetched for o2
    expect(qc.getQueryData(queryKeys.code('abc'))).toBeUndefined();
    // the request is dropped from the history entry, which stays on the dashboard…
    await vi.waitFor(() => expect(pendingOrgSwitch(router.state.location.state)).toBeNull());
    expect(router.state.location.pathname).toBe('/app');

    // …so Back/Forward never switch again
    setActiveOrgId('o3');
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe('/app/codes/abc');
    await router.navigate(1);
    expect(router.state.location.pathname).toBe('/app');
    expect(getActiveOrgId()).toBe('o3');

    off();
    router.deleteBlocker('guard');
    router.dispose();
  });

  it('switches right away when nothing blocks the navigation', async () => {
    const router = createMemoryRouter([{ path: '*', element: null }], { initialEntries: ['/team'] });
    const qc = newClient();
    qc.setQueryData(queryKeys.me, makeMe('o1'));
    setActiveOrgId('o1');
    const off = applyOrgSwitchOnNavigation(router, qc);
    await router.navigate('/', { state: switchOrgState('o2') });
    expect(router.state.location.pathname).toBe('/');
    expect(getActiveOrgId()).toBe('o2');
    expect(qc.getQueryData(queryKeys.me)).toBeUndefined();
    off();
    router.dispose();
  });
});

// ───────────────────────── WEBAPP-ORG-FALLBACK-CACHE ─────────────────────────

describe('losing access to the active workspace', () => {
  it('falls back to the default workspace and reports which one was lost', async () => {
    setActiveOrgId('o2');
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const orgHeader = new Headers(init?.headers).get('X-Org-Id');
      if (orgHeader === 'o2') {
        return new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No access' } }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(makeMe('o1')), { headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const lost: string[] = [];
    const off = onOrgAccessLost((id) => lost.push(id));

    const me = await fetchMe();
    off();

    expect(me.org.id).toBe('o1');
    expect(lost).toEqual(['o2']);
    expect(getActiveOrgId()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('resets everything cached from the lost workspace and goes to the dashboard', () => {
    const qc = newClient();
    qc.setQueryData(queryKeys.me, makeMe('o2'));
    qc.setQueryData(queryKeys.folders, { items: [{ id: 'f-b' }], total: 1 });
    qc.setQueryData(queryKeys.codes({ page: 1 }), { items: [{ id: 'c-b' }], total: 1 });
    qc.setQueryData(queryKeys.team, { members: [] });
    qc.setQueryData(queryKeys.domains, { items: [] });
    qc.setQueryData(queryKeys.providers, { google: true });
    const navigate = vi.fn();

    expect(handleOrgAccessLost('o2', qc, navigate)).toBe(true);

    expect(qc.getQueryData(queryKeys.folders)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.codes({ page: 1 }))).toBeUndefined();
    expect(qc.getQueryData(queryKeys.team)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.domains)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.me)).toBeDefined(); // replaced by the running /me fetch
    expect(qc.getQueryData(queryKeys.providers)).toEqual({ google: true });
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('does nothing in a tab that was not showing that workspace (fresh tab, nothing cached)', async () => {
    const qc = newClient();
    qc.setQueryData(queryKeys.folders, { items: [], total: 0 });
    const navigate = vi.fn();
    expect(handleOrgAccessLost('o2', qc, navigate)).toBe(false);
    qc.setQueryData(queryKeys.me, makeMe('o1'));
    expect(handleOrgAccessLost('o2', qc, navigate)).toBe(false);
    expect(qc.getQueryData(queryKeys.folders)).toBeDefined();
    expect(navigate).not.toHaveBeenCalled();
    await resetWorkspaceQueries(qc);
    expect(qc.getQueryData(queryKeys.folders)).toBeUndefined();
    expect(qc.getQueryData(queryKeys.me)).toBeDefined();
  });
});

// ───────────────────────── WEBAPP-UPGRADE-DIALOG-STUCK ─────────────────────────

describe('upgrade dialog and route changes', () => {
  it('closes when the page changes, including navigations the unsaved-changes guard makes itself', async () => {
    const router = createMemoryRouter([{ path: '*', element: null }], { initialEntries: ['/codes/new'] });
    const off = closeUpgradeDialogOnPageChange(router);
    openUpgradeDialog({ reason: 'plan_limit', limit: 'dynamicCodes' });

    // same page, other query → stays open
    await router.navigate('/codes/new?type=url');
    expect(getUpgradeRequest()).not.toBeNull();

    // the guard intercepted "See Advanced plan": blocked while the confirm is open…
    let dirty = true;
    router.getBlocker('guard', ({ currentLocation, nextLocation }) =>
      shouldBlockLeave({
        dirty,
        now: Date.now(),
        bypassUntil: 0,
        currentPathname: currentLocation.pathname,
        nextPathname: nextLocation.pathname,
      }),
    );
    await router.navigate('/billing');
    expect(getUpgradeRequest()).not.toBeNull();
    // …then "Leave" navigates without the link's own onClick
    dirty = false;
    router.state.blockers.get('guard')?.proceed?.();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/billing'));
    expect(getUpgradeRequest()).toBeNull();

    off();
    router.deleteBlocker('guard');
    router.dispose();
  });
});
