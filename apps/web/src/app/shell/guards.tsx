/** Route guards, global API-error handling and error states. */
import type { Me } from '@qrforge/shared/api';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { errorMessage, isApiError, onApiError, queryKeys, type ApiError } from '../api/client';
import { Button, EmptyState, LinkButton, PageSpinner, useToast } from '../ui';
import { NoWorkspaceScreen } from './NoWorkspaceScreen';
import { useOrgParam } from './orgParam';
import { UpgradeDialog } from './UpgradeDialog';
import { closeUpgradeDialog, openUpgradeDialog } from './upgrade';
import { clearSignedOutData, onOrgAccessLost, resetWorkspaceQueries, useMe } from './useMe';

/**
 * Called when /me fell back from a workspace the user lost access to. When this tab was showing that workspace,
 * everything cached from it is reset and the user goes to the dashboard of the workspace they landed in. Returns
 * whether anything was reset (a fresh tab has nothing cached, so nothing happens there).
 */
export function handleOrgAccessLost(
  lostOrgId: string,
  qc: QueryClient,
  navigate: (to: string) => void | Promise<void>,
): boolean {
  const previous = qc.getQueryData<Me>(queryKeys.me);
  if (previous?.org.id !== lostOrgId) return false;
  void resetWorkspaceQueries(qc);
  void navigate('/');
  return true;
}

/**
 * What the app does with every ApiError the client broadcasts (wired up by GlobalHandlers):
 * - 402 `plan_expired`: the workspace's plan has ended and the worker locked the endpoint. `me` is refetched; once it
 *   says plan 'none' the shell swaps the page for the "Your plan has ended" screen. No upgrade dialog: the lock screen
 *   explains everything (an open dialog is closed).
 * - 402 `plan_limit`: opens the upgrade dialog and refreshes `me` (usage may have changed).
 * - 401: refreshes `me` so RequireAuth can send the user to the login page.
 */
export function handleApiErrorGlobally(err: ApiError, qc: QueryClient): void {
  if (err.code === 'plan_expired') {
    closeUpgradeDialog();
    // exact: only ['me'] itself; cancelRefetch false: a burst of 402s from one page shares one refetch
    void qc.invalidateQueries({ queryKey: queryKeys.me, exact: true }, { cancelRefetch: false });
  } else if (err.code === 'plan_limit') {
    openUpgradeDialog({ reason: err.code, limit: err.limit, message: err.message });
    // usage/plan may have changed
    void qc.invalidateQueries({ queryKey: queryKeys.me });
  } else if (err.status === 401) {
    void qc.invalidateQueries({ queryKey: queryKeys.me });
  }
}

/**
 * Mounted once inside the router:
 * - reacts to API errors (handleApiErrorGlobally: 402 plan_expired → lock screen, plan_limit → upgrade dialog,
 *   401 → login);
 * - clears a workspace's cached data when /me had to fall back because the user lost access to it.
 * Route-change reactions (closing the upgrade dialog, applying workspace switches) live in navigation.ts.
 */
export function GlobalHandlers() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();

  useEffect(() => onApiError((err) => handleApiErrorGlobally(err, qc)), [qc]);

  useEffect(
    () =>
      onOrgAccessLost((lostOrgId) => {
        if (handleOrgAccessLost(lostOrgId, qc, navigate)) {
          toast.warning(
            'You no longer have access to that workspace',
            'You were removed from it, or it was deleted. We opened another workspace of yours.',
          );
        }
      }),
    [qc, navigate, toast],
  );

  return <UpgradeDialog />;
}

/** Full-page error with retry. */
export function ErrorState({
  error,
  onRetry,
  title = 'Something went wrong',
  fullScreen,
}: {
  error: unknown;
  onRetry?: () => void;
  title?: string;
  fullScreen?: boolean;
}) {
  return (
    <div className={fullScreen ? 'flex min-h-dvh items-center justify-center p-6' : ''}>
      <EmptyState
        icon="alert"
        title={title}
        description={errorMessage(error)}
        action={
          onRetry ? (
            <Button variant="secondary" leftIcon="refresh" onClick={onRetry}>
              Try again
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}

/** Path of the current SPA location including the /app basename (for ?redirect=). */
export function useAppPath(): string {
  const location = useLocation();
  return `/app${location.pathname === '/' ? '' : location.pathname}${location.search}`;
}

/** The /me error that means "not signed in" (session expired, logged out, account deleted). */
export function isSignedOutError(error: unknown): boolean {
  return isApiError(error) && error.status === 401;
}

/**
 * The /me error that means "signed in, but not a member of any workspace": GET /me only answers 403 when the user has
 * no membership left (fetchMe already fell back from a workspace the user merely lost to their default one).
 */
export function isNoWorkspaceError(error: unknown): boolean {
  return isApiError(error) && error.status === 403;
}

/** Last failed background refresh we told the user about (one toast per failure, not per guard mount). */
let notifiedRefreshErrorAt = 0;

/**
 * Renders children only for signed-in users; otherwise redirects to /app/login?redirect=<current path>.
 *
 * - 401 → the previous session's cached data is dropped (clearSignedOutData), then the login page. The login page
 *   only treats a *successful* /me as signed in, so the two never bounce between each other.
 * - 403 → signed in but no longer a member of any workspace: NoWorkspaceScreen (log out / contact support), even
 *   over a stale cached account, since nothing of a workspace can load any more. `allowNoWorkspace` renders the
 *   children instead (the invite page: accepting an invite is how such a user gets back in; `me` may be missing).
 * - `?org=<id>` (links to one workspace, e.g. from emails) switches to that workspace first when the user is a member
 *   of it, then leaves the URL (orgParam.ts); the page waits for that.
 * - A failed background refresh while we still have the account keeps the page (and any unsaved edits) and shows a
 *   toast; the full-screen error is only for a first load that failed.
 */
export function RequireAuth({
  children,
  allowNoWorkspace = false,
}: {
  children: ReactNode;
  allowNoWorkspace?: boolean;
}) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const redirect = useAppPath();
  const signedOut = me.isError && isSignedOutError(me.error);
  const noWorkspace = me.isError && isNoWorkspaceError(me.error);
  const orgParamPending = useOrgParam(me.data);

  useEffect(() => {
    if (signedOut) clearSignedOutData(qc);
  }, [signedOut, qc]);

  const refreshFailedAt =
    me.isError && !signedOut && !noWorkspace && me.data !== undefined ? me.errorUpdatedAt : 0;
  useEffect(() => {
    if (!refreshFailedAt || refreshFailedAt === notifiedRefreshErrorAt) return;
    notifiedRefreshErrorAt = refreshFailedAt;
    toast.warning(
      "Couldn't refresh your account",
      'Some details may be out of date. Your work on this page is safe.',
    );
  }, [refreshFailedAt, toast]);

  if (signedOut) return <Navigate to={`/login?redirect=${encodeURIComponent(redirect)}`} replace />;
  if (noWorkspace) {
    return allowNoWorkspace ? <>{children}</> : <NoWorkspaceScreen email={me.data?.user.email} />;
  }
  if (orgParamPending) return <PageSpinner fullScreen label="Loading your workspace" />;
  if (me.data !== undefined) return <>{children}</>;
  if (me.isError) {
    return (
      <ErrorState
        fullScreen
        error={me.error}
        onRetry={() => void me.refetch()}
        title="Could not load your account"
      />
    );
  }
  return <PageSpinner fullScreen label="Loading your workspace" />;
}

/** Staff-only area (users.is_admin or ADMIN_EMAILS). */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const me = useMe();
  if (!me.data?.user.isAdmin) {
    return (
      <EmptyState
        icon="shield"
        title="Staff only"
        description="You don't have access to the admin area."
        action={<LinkButton to="/">Back to QR codes</LinkButton>}
      />
    );
  }
  return <>{children}</>;
}

/** 404 inside the app. */
export function NotFoundPage() {
  return (
    <EmptyState
      icon="search"
      title="Page not found"
      description="The page you're looking for doesn't exist or has moved."
      action={<LinkButton to="/">Back to QR codes</LinkButton>}
    />
  );
}
