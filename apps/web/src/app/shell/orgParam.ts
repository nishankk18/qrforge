/**
 * Dashboard links that name a workspace: `APP_URL/app/billing?org=<orgId>`, `…/app/settings?tab=privacy&org=<orgId>`
 * (ORG_QUERY_PARAM, workspaceAppUrl). Emails about one workspace (plan ended, deletion warnings, trial reminder) carry
 * it, and so may any /app URL. Once the user is signed in (a sign-in in between keeps the query: RequireAuth's
 * `?redirect=` is the full path):
 *
 * - a member of that workspace switches to it, on the page the link names. The switch rides on a navigation, like
 *   useSwitchOrg: the parameter is replaced by `switchOrgState(orgId)` and applyOrgSwitchOnNavigation (navigation.ts)
 *   applies it once that navigation has really happened, so a navigation the unsaved-changes guard blocks never
 *   switches X-Org-Id or resets the cache;
 * - the parameter is then gone from the URL (history replace, not push). A workspace the user is not a member of (or
 *   the one already active) is ignored silently: the parameter is only dropped.
 */
import { ORG_QUERY_PARAM, type Me } from '@qrforge/shared/api';
import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router';
import { switchOrgState } from './useMe';

/** Whether the query string has `org` (even an empty one, which is dropped like any other). */
export function hasOrgParam(search: string): boolean {
  return new URLSearchParams(search).has(ORG_QUERY_PARAM);
}

/** The workspace id `?org=` names, or null. */
export function orgParamOf(search: string): string | null {
  return new URLSearchParams(search).get(ORG_QUERY_PARAM)?.trim() || null;
}

/** `search` without `org` (`''` when nothing else is left). */
export function searchWithoutOrgParam(search: string): string {
  const params = new URLSearchParams(search);
  params.delete(ORG_QUERY_PARAM);
  const rest = params.toString();
  return rest ? `?${rest}` : '';
}

export interface OrgParamNavigation {
  /** The same page without `?org`. */
  to: { pathname: string; search: string; hash: string };
  /** Always a replace; the state carries the workspace switch (or keeps the current state). */
  options: { replace: true; state: unknown };
  /** The workspace switched to; null when the parameter is only dropped. */
  switchTo: string | null;
}

/**
 * What to do with `?org=` in `location` (relative to the /app basename) for the signed-in user: null when there is
 * none; otherwise go to the same page without it (replace), carrying a switch to that workspace when the user is a
 * member of it and it isn't the active one already.
 */
export function orgParamNavigation(
  location: Pick<Location, 'pathname' | 'search' | 'hash' | 'state'>,
  me: Pick<Me, 'org' | 'orgs'>,
): OrgParamNavigation | null {
  if (!hasOrgParam(location.search)) return null;
  const orgId = orgParamOf(location.search);
  const switchTo = orgId && orgId !== me.org.id && me.orgs.some((o) => o.id === orgId) ? orgId : null;
  return {
    to: { pathname: location.pathname, search: searchWithoutOrgParam(location.search), hash: location.hash },
    options: { replace: true, state: switchTo ? switchOrgState(switchTo) : (location.state ?? null) },
    switchTo,
  };
}

/**
 * Applies `?org=` once the signed-in user's `me` is loaded (used by RequireAuth). Returns true while the parameter is
 * still in the URL, so the caller holds the page back: nothing of the previous workspace loads or flashes before the
 * switch (which resets every query, `me` included).
 */
export function useOrgParam(me: Pick<Me, 'org' | 'orgs'> | undefined): boolean {
  const location = useLocation();
  const navigate = useNavigate();
  // Each location is handled once (React may run effects twice in development).
  const handledKey = useRef<string | null>(null);
  useEffect(() => {
    if (!me || handledKey.current === location.key) return;
    const next = orgParamNavigation(location, me);
    if (!next) return;
    handledKey.current = location.key;
    void navigate(next.to, next.options);
  }, [me, location, navigate]);
  return !!me && hasOrgParam(location.search);
}
