/**
 * Current user / workspace hooks. `useMe()` is the single source of truth for user, active org, role, plan & usage
 * (TanStack Query key ['me']). Invalidate `queryKeys.me` after anything that changes plan, usage or org settings.
 */
import { canUse, trialDaysLeft, type FeatureKey, type PlanInfo } from '@qrforge/shared';
import { hasRole, type Me, type OnboardingFlags, type Role } from '@qrforge/shared/api';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, api, getActiveOrgId, isApiError, queryKeys, setActiveOrgId } from '../api/client';

// ───────────────────────── lost workspace access ─────────────────────────

type OrgAccessLostListener = (lostOrgId: string) => void;
const orgAccessLostListeners = new Set<OrgAccessLostListener>();

/**
 * Called when /me had to fall back from the stored workspace (403: the user was removed from it) to their default
 * one. Fires before the new `me` is cached, so listeners can still read the previous one. GlobalHandlers uses it to
 * drop the lost workspace's cached data. Returns an unsubscribe function.
 */
export function onOrgAccessLost(listener: OrgAccessLostListener): () => void {
  orgAccessLostListeners.add(listener);
  return () => orgAccessLostListeners.delete(listener);
}

/** GET /me. A stale X-Org-Id (removed from that workspace) falls back to the default membership. */
export async function fetchMe(): Promise<Me> {
  try {
    return await api.get<Me>('/me', undefined, { silent: true });
  } catch (err) {
    const lostOrgId = getActiveOrgId();
    if (isApiError(err) && err.status === 403 && lostOrgId) {
      setActiveOrgId(null);
      const me = await api.get<Me>('/me', undefined, { silent: true });
      for (const listener of orgAccessLostListeners) {
        try {
          listener(lostOrgId);
        } catch (listenerError) {
          console.error(listenerError);
        }
      }
      return me;
    }
    throw err;
  }
}

/** Queries holding data of the active workspace: everything except the user itself and auth lookups. */
function isWorkspaceQuery(key: readonly unknown[]): boolean {
  return key[0] !== 'me' && key[0] !== 'auth';
}

/**
 * The stored workspace is gone: resets every workspace query (codes, folders, team, domains, templates, billing…)
 * so nothing of the old workspace stays on screen. Active queries refetch for the new workspace; `me` is left to
 * the fetch that is already running.
 */
export function resetWorkspaceQueries(qc: QueryClient): Promise<void> {
  return qc.resetQueries({ predicate: (q) => isWorkspaceQuery(q.queryKey) });
}

/**
 * Signed out behind our back (session expired, logged out or account deleted in another tab): forgets the active
 * workspace and every cached query of the old session, so the login page never takes the previous user for signed
 * in and none of their data survives. Only auth lookups (`['auth', …]`, e.g. the sign-in providers) are kept.
 */
export function clearSignedOutData(qc: QueryClient): void {
  setActiveOrgId(null);
  qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
}

/** GET /api/me (cached 30 s). `error.status === 401` means signed out. */
export function useMe(): UseQueryResult<Me, ApiError> {
  return useQuery<Me, ApiError>({
    queryKey: queryKeys.me,
    queryFn: fetchMe,
    staleTime: 30_000,
    retry: (count, err) => (!isApiError(err) || err.status >= 500 || err.status === 0) && count < 2,
  });
}

/** The loaded Me (only inside <RequireAuth>, where it is guaranteed). */
export function useMeData(): Me {
  const { data } = useMe();
  if (!data) throw new Error('useMeData() used outside <RequireAuth>');
  return data;
}

export function usePlan(): PlanInfo | undefined {
  return useMe().data?.plan;
}

export function useRole(): Role | undefined {
  return useMe().data?.role;
}

/** Role check for the active workspace (viewer < editor < admin < owner). */
export function useHasRole(min: Role): boolean {
  return hasRole(useRole(), min);
}

/** Whether the active plan includes a feature. */
export function useCan(feature: FeatureKey): boolean {
  const plan = usePlan();
  return !!plan && canUse(plan, feature);
}

export function useIsAdmin(): boolean {
  return !!useMe().data?.user.isAdmin;
}

/** Whole days left in the trial (0 when not trialing). */
export function useTrialDaysLeft(): number {
  const plan = usePlan();
  return plan ? trialDaysLeft(plan) : 0;
}

// ───────────────────────── switching workspace ─────────────────────────

const SWITCH_ORG_STATE_KEY = 'qfSwitchOrg';

/** Router location state asking GlobalHandlers to switch to `orgId` once the navigation has happened. */
export function switchOrgState(orgId: string): Record<string, string> {
  return { [SWITCH_ORG_STATE_KEY]: orgId };
}

/** The workspace a location's state asks to switch to (see switchOrgState), or null. */
export function pendingOrgSwitch(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const orgId = (state as Record<string, unknown>)[SWITCH_ORG_STATE_KEY];
  return typeof orgId === 'string' && orgId ? orgId : null;
}

/** Stores X-Org-Id and resets all cached data (active queries refetch for the new workspace). */
export function applyOrgSwitch(qc: QueryClient, orgId: string): void {
  setActiveOrgId(orgId);
  void qc.resetQueries();
}

/**
 * Switches the active workspace and goes to the dashboard. The switch rides on the navigation
 * (`state: switchOrgState(id)`) and GlobalHandlers applies it once the dashboard is really shown. So when the
 * unsaved-changes guard blocks the navigation and the user keeps editing, the workspace (X-Org-Id) and the cache
 * stay as they are; when they confirm leaving, the navigation completes and the switch happens then.
 */
export function useSwitchOrg(): (orgId: string) => void {
  const navigate = useNavigate();
  return useCallback(
    (orgId: string) => {
      void navigate('/', { state: switchOrgState(orgId) });
    },
    [navigate],
  );
}

/** POST /auth/logout, clears caches and goes to the login page. */
export function useLogout() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => api.post('/auth/logout', undefined, { silent: true }),
    onSettled: () => {
      setActiveOrgId(null);
      qc.clear();
      navigate('/login', { replace: true });
    },
  });
}

/**
 * Marks onboarding checklist flags (optimistic; PATCH /org { onboarding }). No-op when already set.
 *   const mark = useMarkOnboarding(); mark({ downloaded: true });
 */
export function useMarkOnboarding(): (flags: OnboardingFlags) => void {
  const qc = useQueryClient();
  return useCallback(
    (flags: OnboardingFlags) => {
      const me = qc.getQueryData<Me>(queryKeys.me);
      const current = me?.org.onboarding ?? {};
      const changed = (Object.keys(flags) as (keyof OnboardingFlags)[]).some((k) => current[k] !== flags[k]);
      if (!changed) return;
      qc.setQueryData<Me>(queryKeys.me, (old) =>
        old ? { ...old, org: { ...old.org, onboarding: { ...old.org.onboarding, ...flags } } } : old,
      );
      api.patch('/org', { onboarding: flags }, { silent: true }).catch(() => {
        void qc.invalidateQueries({ queryKey: queryKeys.me });
      });
    },
    [qc],
  );
}
