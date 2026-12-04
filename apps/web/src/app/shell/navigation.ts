/**
 * App-wide reactions to route changes, wired to the data router in main.tsx (`watchAppNavigation(router, qc)`).
 * They subscribe to the router itself rather than to React effects, so they also see navigations started outside
 * React's click handlers (the unsaved-changes guard navigates by itself after its confirm dialog).
 *
 * - Leaving a page closes the global upgrade dialog. Its "See plan" link can be intercepted by the guard, which then
 *   navigates without running the link's own onClick.
 * - A workspace switch (useSwitchOrg) rides on the navigation to the dashboard and is applied only once that
 *   navigation has happened. A navigation the guard blocks never switches X-Org-Id or resets the cache.
 */
import { trimTrailingSlashes } from '@qrforge/shared';
import type { QueryClient } from '@tanstack/react-query';
import type { Location, To } from 'react-router';
import { closeUpgradeDialog } from './upgrade';
import { applyOrgSwitch, pendingOrgSwitch } from './useMe';

/** The part of a react-router data router these helpers use (createBrowserRouter / createMemoryRouter). */
export interface NavigationSource {
  readonly state: { readonly location: Location };
  subscribe(fn: (state: { readonly location: Location }) => void): () => void;
  navigate(to: To, opts?: { replace?: boolean; state?: unknown }): Promise<void>;
}

/** Closes the upgrade dialog whenever the pathname changes (`?tab=` or other query changes keep it). */
export function closeUpgradeDialogOnPageChange(router: NavigationSource): () => void {
  let pathname = router.state.location.pathname;
  return router.subscribe((state) => {
    if (state.location.pathname === pathname) return;
    pathname = state.location.pathname;
    closeUpgradeDialog();
  });
}

/**
 * `router.state.location` holds the full path (`/app/codes/x`) while `router.navigate()` adds the basename itself,
 * so paths read from the state are made relative to the basename before navigating to them again.
 */
export function stripBasename(pathname: string, basename: string): string {
  const base = trimTrailingSlashes(basename);
  if (!base) return pathname || '/';
  if (pathname === base) return '/';
  return pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname;
}

/**
 * Applies workspace switches requested through the location state (see useSwitchOrg) once the navigation has
 * completed, then replaces the history entry without the request so Back/Forward never switch again.
 */
export function applyOrgSwitchOnNavigation(
  router: NavigationSource,
  qc: QueryClient,
  basename = '/',
): () => void {
  let handledKey: string | null = null;
  return router.subscribe(({ location }) => {
    if (location.key === handledKey) return;
    const orgId = pendingOrgSwitch(location.state);
    if (!orgId) return;
    handledKey = location.key;
    applyOrgSwitch(qc, orgId);
    void router.navigate(
      { pathname: stripBasename(location.pathname, basename), search: location.search, hash: location.hash },
      { replace: true, state: null },
    );
  });
}

/** Everything above, for the app's router (basename /app). Returns an unsubscribe function. */
export function watchAppNavigation(router: NavigationSource, qc: QueryClient, basename = '/app'): () => void {
  const offDialog = closeUpgradeDialogOnPageChange(router);
  const offSwitch = applyOrgSwitchOnNavigation(router, qc, basename);
  return () => {
    offDialog();
    offSwitch();
  };
}
