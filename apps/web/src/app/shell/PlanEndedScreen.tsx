/**
 * "Your plan has ended" lock screen (product rules of 2026-09-27). The AppShell renders it in place of every locked
 * page while the workspace's plan has ended; the nav stays visible with the locked items greyed out, so Billing,
 * Settings, Support and (for staff) Admin stay one click away. See planLock.ts for what stays usable.
 *
 * It says what is switched off, what is kept and until when (the last UTC day the data is kept, or that it is due for
 * deletion), that static codes keep working, and offers the ways out: choose a plan (admins and owners), download the
 * data (what the file holds depends on the role), contact support, and leave the workspace (members who belong to
 * another workspace too: leaving the only one would leave them without any workspace).
 */
import { BRAND } from '@qrforge/shared';
import { hasRole, type Me, type Role } from '@qrforge/shared/api';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage, setActiveOrgId } from '../api/client';
import { staticTypesPhrase } from '../lib/codeModes';
import {
  AnchorButton,
  Button,
  Card,
  Icon,
  LinkButton,
  cn,
  useConfirm,
  usePageTitle,
  useToast,
  type IconName,
} from '../ui';
import {
  PLAN_ENDED_TITLE,
  dynamicCodesOffText,
  formatPlanDate,
  keptUntilText,
  planEndDates,
  retentionPeriod,
  retentionStatus,
  staticCodesKeepWorkingTitle,
} from './planLock';

/** Where "Contact support" goes: the help-center contact form with the Billing topic picked. */
export const CONTACT_SUPPORT_HREF = '/help/contact?topic=billing';

/** What GET /api/me/export holds for each workspace an owner or admin manages (uploaded files are not included). */
export const EXPORT_WORKSPACE_CONTENTS =
  'codes, folders, templates, domains, feedback responses and daily scan totals, plus its members, invites and subscriptions';

/**
 * What "Download my data" gives this person for the active workspace (GET /api/me/export): owners and admins get the
 * workspace's data; editors and viewers only their own profile, memberships and support messages.
 */
export function exportContentsText(role: Role): string {
  if (hasRole(role, 'admin')) {
    return `Download my data gives you a JSON file with this workspace's ${EXPORT_WORKSPACE_CONTENTS}. Uploaded files aren't included, but each code lists the files it uses.`;
  }
  return `As ${role === 'editor' ? 'an editor' : 'a viewer'}, your download only has your own profile, memberships and support messages. Owners and admins can download this workspace's codes and other data.`;
}

/**
 * Whether the member may leave the active workspace: never the owner, and only when they belong to another workspace
 * too (leaving the only one would leave them without any workspace, see NoWorkspaceScreen).
 */
export function canLeaveWorkspace(me: Pick<Me, 'role' | 'orgs'>): boolean {
  return me.role !== 'owner' && me.orgs.length > 1;
}

/** GET /api/me/export saved as a file (this endpoint keeps working after a plan ended). */
export function useDownloadMyData(): { download: () => Promise<void>; downloading: boolean } {
  const toast = useToast();
  const [downloading, setDownloading] = useState(false);
  const download = useCallback(async () => {
    setDownloading(true);
    try {
      await api.download('/me/export', undefined, 'qrforge-my-data.json');
    } catch (err) {
      toast.error('Could not download your data', errorMessage(err));
    } finally {
      setDownloading(false);
    }
  }, [toast]);
  return { download, downloading };
}

export function PlanEndedScreen({ me, now = Date.now() }: { me: Me; now?: number }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { download, downloading } = useDownloadMyData();
  const { endedAt } = planEndDates(me.plan);
  const retention = retentionStatus(me.plan, now);
  const canRenew = hasRole(me.role, 'admin');
  const canLeave = canLeaveWorkspace(me);
  const period = retentionPeriod();

  usePageTitle(PLAN_ENDED_TITLE);
  // Screen readers start at the explanation, not at wherever focus was before the page was swapped out.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const orgName = <strong className="font-semibold text-ink">{me.org.name}</strong>;

  return (
    <section
      aria-labelledby="plan-ended-title"
      className="mx-auto flex w-full max-w-[880px] flex-col gap-6 pb-4 sm:pt-4"
    >
      <div className="flex flex-col gap-4">
        <span className="inline-flex h-12 w-12 items-center justify-center rounded-card bg-danger-soft text-danger">
          <Icon name="lock" size={24} />
        </span>
        <div className="flex flex-col gap-2">
          <h1
            ref={headingRef}
            id="plan-ended-title"
            tabIndex={-1}
            className="font-display text-[28px] font-bold leading-tight text-ink outline-none sm:text-[34px]"
          >
            {PLAN_ENDED_TITLE}
          </h1>
          <p className="max-w-[64ch] text-[17px] leading-relaxed text-body">
            {endedAt ? (
              <>
                The plan for {orgName} ended on{' '}
                <strong className="font-semibold text-ink">{formatPlanDate(endedAt)}</strong>.
              </>
            ) : (
              <>The plan for {orgName} has ended.</>
            )}{' '}
            Renew to switch everything back on. Your codes keep the same short links, so nothing needs
            reprinting.
          </p>
        </div>
      </div>

      <section
        aria-labelledby="plan-ended-deletion-title"
        className={cn(
          'flex items-start gap-3 rounded-card border px-4 py-4 sm:px-5',
          retention.kind === 'due'
            ? 'border-danger/50 bg-danger-soft text-danger'
            : 'border-amber/60 bg-warn-soft text-warn-ink',
        )}
      >
        <Icon name={retention.kind === 'due' ? 'alert' : 'clock'} size={20} className="mt-0.5 shrink-0" />
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h2 id="plan-ended-deletion-title" className="font-sans text-base font-semibold">
              {retention.kind === 'kept'
                ? `Your data is kept until ${keptUntilText(retention.keptUntil)}`
                : retention.kind === 'due'
                  ? 'Your data is due for deletion'
                  : `Your data is kept for ${period}`}
            </h2>
            {retention.kind === 'kept' && (
              <span className="whitespace-nowrap rounded-full bg-surface/80 px-2.5 py-1 text-xs font-semibold">
                {retention.countdown}
              </span>
            )}
          </div>
          <p className="text-[15px] leading-snug">
            {retention.kind === 'due' ? (
              <>
                It may be removed at any time. Renew now to keep it. Once it is deleted, it can&apos;t be
                recovered.
              </>
            ) : (
              <>
                We keep everything in this workspace for {period} after its plan ends. Renew before then and
                it all comes back instantly. After that, it is deleted for good and can&apos;t be recovered.
              </>
            )}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card as="section" aria-labelledby="plan-ended-off-title" className="flex flex-col gap-3">
          <h2 id="plan-ended-off-title" className="font-display text-lg font-bold leading-tight text-ink">
            What&apos;s switched off
          </h2>
          <FactList
            icon="x-circle"
            iconClassName="text-danger"
            items={[
              dynamicCodesOffText(me.usage.dynamicCodes),
              `Uploaded files, like PDFs, images, audio and video, are no longer served through ${BRAND.name} links. Copies people already downloaded may remain.`,
              'The dashboard is locked. Billing, settings and support still work.',
            ]}
          />
        </Card>
        <Card as="section" aria-labelledby="plan-ended-kept-title" className="flex flex-col gap-3">
          <h2 id="plan-ended-kept-title" className="font-display text-lg font-bold leading-tight text-ink">
            What&apos;s kept
          </h2>
          <FactList
            icon="check-circle"
            iconClassName="text-accent"
            items={[
              'All your codes, designs, analytics, files and team members.',
              retention.kind === 'kept'
                ? `Renew before ${keptUntilText(retention.keptUntil)} and everything works again instantly, with the same short links.`
                : retention.kind === 'due'
                  ? 'Renew now and everything works again instantly, with the same short links.'
                  : `Renew within ${period} and everything works again instantly, with the same short links.`,
            ]}
          />
        </Card>
      </div>

      <section
        aria-labelledby="plan-ended-static-title"
        className="flex items-start gap-3 rounded-card border border-line bg-paper-2 px-4 py-4 sm:px-5"
      >
        <Icon name="qr" size={20} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0">
          <h2 id="plan-ended-static-title" className="font-sans text-[15px] font-semibold text-ink">
            {staticCodesKeepWorkingTitle(me.usage.staticCodes)}
          </h2>
          <p className="mt-0.5 text-[15px] leading-snug text-body">
            Static {staticTypesPhrase()} codes hold their data inside the pattern itself, so scanning them
            never reaches our servers and nobody can switch them off.
          </p>
        </div>
      </section>

      <div className="flex flex-col gap-4 border-t border-line pt-6">
        {!canRenew && (
          <p className="flex items-center gap-2 font-semibold text-ink">
            <Icon name="info" size={18} className="shrink-0" />
            Ask a workspace owner or admin to renew.
          </p>
        )}
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
          {canRenew && (
            <LinkButton to="/billing" size="lg" rightIcon="arrow-right" className="w-full sm:w-auto">
              Choose a plan
            </LinkButton>
          )}
          <Button
            variant="secondary"
            size={canRenew ? 'lg' : 'md'}
            leftIcon="download"
            loading={downloading}
            onClick={() => void download()}
            aria-describedby="plan-ended-export-note"
            className="w-full sm:w-auto"
          >
            Download my data
          </Button>
          <AnchorButton
            href={CONTACT_SUPPORT_HREF}
            variant="ghost"
            size={canRenew ? 'lg' : 'md'}
            leftIcon="mail"
            className="w-full sm:w-auto"
          >
            Contact support
          </AnchorButton>
        </div>
        <p id="plan-ended-export-note" className="max-w-[72ch] text-sm leading-snug text-body">
          {exportContentsText(me.role)}
        </p>
        {(me.orgs.length > 1 || canLeave) && (
          <div className="flex flex-col gap-2 text-sm text-body sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
            {me.orgs.length > 1 && (
              <p>Your other workspaces have their own plans. Switch to one from the workspace menu.</p>
            )}
            {canLeave && <LeaveWorkspaceButton me={me} />}
          </div>
        )}
      </div>
    </section>
  );
}

function FactList({
  items,
  icon,
  iconClassName,
}: {
  items: string[];
  icon: IconName;
  iconClassName?: string;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {items.map((text) => (
        <li key={text} className="flex items-start gap-2.5 text-[15px] leading-snug text-body">
          <Icon name={icon} size={18} className={cn('mt-0.5 shrink-0', iconClassName)} />
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

/** Members can leave (DELETE /team/members/<own id> keeps working after the plan ended); owners can't. */
function LeaveWorkspaceButton({ me }: { me: Me }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const leave = async () => {
    const ok = await confirm({
      title: `Leave ${me.org.name}?`,
      message: 'You lose access to its codes and analytics. An admin can invite you again later.',
      confirmLabel: 'Leave workspace',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.del(`/team/members/${encodeURIComponent(me.user.id)}`);
      toast.success(`You left ${me.org.name}`);
      setActiveOrgId(null);
      navigate('/', { replace: true });
      void qc.resetQueries();
    } catch (err) {
      toast.error('Could not leave the workspace', errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      leftIcon="logout"
      loading={busy}
      onClick={() => void leave()}
      className="self-start sm:self-auto"
    >
      Leave this workspace
    </Button>
  );
}
