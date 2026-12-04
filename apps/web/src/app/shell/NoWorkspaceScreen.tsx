/**
 * Shown instead of the app when the signed-in user belongs to no workspace at all: GET /api/me answers 403 ("You are
 * not a member of any workspace"), e.g. after they were removed from their last workspace, it was deleted, or they
 * left it from a "You were added to …" notice. The app offers "Leave" on the lock screen and the Team page only to
 * people who belong to another workspace too, so this is the exception, not a dead end: it explains what happened
 * and offers Log out and Contact support (the public help-center form, which works without a workspace).
 *
 * Signing in again creates a new, empty workspace for them (the worker's sign-in does that for users without any
 * membership), which the copy says instead of letting it happen silently.
 */
import { BRAND } from '@qrforge/shared';
import { useEffect, useRef } from 'react';
import { AnchorButton, BrandMark, Button, Icon, usePageTitle } from '../ui';
import { useLogout } from './useMe';

export const NO_WORKSPACE_TITLE = "You're not in any workspace";

/** The help-center contact form with the "Account & team" topic picked. */
export const NO_WORKSPACE_SUPPORT_HREF = '/help/contact?topic=account';

export function NoWorkspaceScreen({ email }: { email?: string | null }) {
  const logout = useLogout();
  const headingRef = useRef<HTMLHeadingElement>(null);
  usePageTitle(NO_WORKSPACE_TITLE);
  // Screen readers start at the explanation.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <main
      id="main"
      className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-paper px-4 py-10 sm:px-6"
    >
      <p className="flex items-center gap-2.5 text-ink">
        <BrandMark size={24} />
        <span className="font-display text-xl font-bold">{BRAND.name}</span>
      </p>
      <section
        aria-labelledby="no-workspace-title"
        className="flex w-full max-w-[560px] flex-col gap-5 rounded-panel border border-line bg-surface p-6 sm:p-8"
      >
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-card bg-sand text-ink">
          <Icon name="users" size={24} />
        </span>
        <div className="flex flex-col gap-3">
          <h1
            ref={headingRef}
            id="no-workspace-title"
            tabIndex={-1}
            className="font-display text-[26px] font-bold leading-tight text-ink outline-none sm:text-[30px]"
          >
            {NO_WORKSPACE_TITLE}
          </h1>
          <p className="text-base leading-relaxed text-body">
            {email ? (
              <>
                You&apos;re signed in as <strong className="break-all font-semibold text-ink">{email}</strong>
                , but this account doesn&apos;t belong to any workspace anymore.
              </>
            ) : (
              <>Your account doesn&apos;t belong to any workspace anymore.</>
            )}{' '}
            You may have left your last workspace or been removed from it, or it may have been deleted.
          </p>
          <p className="text-base leading-relaxed text-body">
            To get back in, ask a workspace owner or admin to invite you again. If you sign in again without
            an invite, we create a new, empty workspace for you.
          </p>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          <Button
            leftIcon="logout"
            loading={logout.isPending}
            onClick={() => logout.mutate()}
            className="w-full sm:w-auto"
          >
            Log out
          </Button>
          <AnchorButton
            href={NO_WORKSPACE_SUPPORT_HREF}
            variant="secondary"
            leftIcon="mail"
            className="w-full sm:w-auto"
          >
            Contact support
          </AnchorButton>
        </div>
      </section>
    </main>
  );
}
