/**
 * Shell banners: workspaces joined automatically at sign-in (Me.joinedNotices), trial ending (≤ 3 days), plan ended
 * (with the data deletion date), payment past due, monthly scan limit reached.
 */
import { ROLE_LABELS, TRIAL_WARNING_DAYS, formatNumber, trialDaysLeft } from '@qrforge/shared';
import type { JoinedNotice, Me } from '@qrforge/shared/api';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage, getActiveOrgId, queryKeys, setActiveOrgId } from '../api/client';
import { Banner, Button, LinkButton, useConfirm, useToast } from '../ui';
import {
  DATA_DUE_TEXT,
  PLAN_ENDED_TITLE,
  keptUntilText,
  retentionPeriod,
  retentionStatus,
  type PlanEndFields,
} from './planLock';

/**
 * Body of the "Your plan has ended" banner (shown on the pages that stay open: settings, support, admin): until when
 * the data is kept (the last UTC day), or that it is due for deletion once that day is over.
 */
export function planEndedBannerText(
  plan: PlanEndFields,
  canManageBilling: boolean,
  now: number = Date.now(),
): string {
  const off = 'Dynamic codes show an “expired” page and the dashboard is locked.';
  const status = retentionStatus(plan, now);
  const data =
    status.kind === 'kept'
      ? `Your data is kept until ${keptUntilText(status.keptUntil)}, so you have ${status.countdown} to renew.`
      : status.kind === 'due'
        ? DATA_DUE_TEXT
        : `Your data is kept for ${retentionPeriod()} after the plan ends, then deleted.`;
  return `${off} ${data}${canManageBilling ? '' : ' Ask a workspace owner or admin to renew.'}`;
}

/** The line under a joined-workspace notice: who invited the user and with which role. */
export function joinedNoticeText(n: JoinedNotice): string {
  const who = n.invitedByEmail ? `${n.invitedByEmail} invited you` : 'You were invited';
  return `${who} as ${ROLE_LABELS[n.role] ?? n.role}, so we added you when you signed in. Switch workspaces from the menu. If you don't know this workspace, leave it.`;
}

/**
 * "You were added to <workspace>" for each workspace joined automatically at sign-in (a pending invite for the
 * user's email). OK acknowledges it (POST /me/join-notices/dismiss); Leave removes the user from that workspace
 * (DELETE /team/members/<own id> with that workspace's X-Org-Id), then acknowledges it by going away.
 */
export function JoinedNotices({ me }: { me: Me }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const notices = me.joinedNotices ?? [];

  const dropNotice = (orgId: string) =>
    qc.setQueryData<Me>(queryKeys.me, (old) =>
      old ? { ...old, joinedNotices: (old.joinedNotices ?? []).filter((n) => n.orgId !== orgId) } : old,
    );

  const dismiss = useMutation({
    mutationFn: (orgId: string) => api.post('/me/join-notices/dismiss', { orgId }, { silent: true }),
    onMutate: dropNotice,
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.me }),
  });

  const leave = useMutation({
    mutationFn: (n: JoinedNotice) =>
      api.del(`/team/members/${encodeURIComponent(me.user.id)}`, undefined, {
        headers: { 'X-Org-Id': n.orgId },
      }),
    onSuccess: (_r, n) => {
      toast.success(`You left ${n.orgName}`);
      dropNotice(n.orgId);
      if (getActiveOrgId() === n.orgId) {
        setActiveOrgId(null);
        navigate('/', { replace: true });
        void qc.resetQueries();
      } else {
        void qc.invalidateQueries({ queryKey: queryKeys.me });
      }
    },
    onError: (err, n) => toast.error(`Could not leave ${n.orgName}`, errorMessage(err)),
  });

  if (notices.length === 0) return null;
  return (
    <>
      {notices.map((n) => (
        <Banner
          key={n.orgId}
          tone="info"
          icon="users"
          title={`You were added to ${n.orgName}`}
          action={
            <>
              <Button
                size="sm"
                variant="secondary"
                loading={leave.isPending && leave.variables?.orgId === n.orgId}
                onClick={async () => {
                  const ok = await confirm({
                    title: `Leave ${n.orgName}?`,
                    message:
                      'You lose access to its codes and analytics. An admin can invite you again later.',
                    confirmLabel: 'Leave workspace',
                    tone: 'danger',
                  });
                  if (ok) leave.mutate(n);
                }}
              >
                Leave
              </Button>
              <Button size="sm" variant="primary" onClick={() => dismiss.mutate(n.orgId)}>
                OK
              </Button>
            </>
          }
        >
          {joinedNoticeText(n)}
        </Banner>
      ))}
    </>
  );
}

function useSessionDismiss(key: string): [boolean, () => void] {
  const storageKey = `qf.dismiss.${key}`;
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem(storageKey) === '1';
    } catch {
      return false;
    }
  });
  return [
    dismissed,
    () => {
      setDismissed(true);
      try {
        sessionStorage.setItem(storageKey, '1');
      } catch {
        /* ignore */
      }
    },
  ];
}

export function ShellBanners({ me, hidePlanEnded = false }: { me: Me; hidePlanEnded?: boolean }) {
  const { plan, usage } = me;
  const [trialDismissed, dismissTrial] = useSessionDismiss(`trial-${me.org.id}`);
  const [scanDismissed, dismissScan] = useSessionDismiss(`scans-${me.org.id}`);
  const canManageBilling = me.role === 'owner' || me.role === 'admin';
  const cta = (label: string) =>
    canManageBilling ? (
      <LinkButton to="/billing" size="sm" variant="primary">
        {label}
      </LinkButton>
    ) : undefined;

  const banners = [];

  if (me.joinedNotices && me.joinedNotices.length > 0) {
    banners.push(<JoinedNotices key="joined" me={me} />);
  }

  if (plan.plan === 'none') {
    // The lock screen and the billing page say all of this themselves.
    if (!hidePlanEnded) {
      banners.push(
        <Banner key="expired" tone="danger" title={PLAN_ENDED_TITLE} action={cta('Choose a plan')}>
          {planEndedBannerText(plan, canManageBilling)}
        </Banner>,
      );
    }
  } else if (plan.source === 'trial' && !trialDismissed) {
    const left = trialDaysLeft(plan);
    if (left <= TRIAL_WARNING_DAYS) {
      banners.push(
        <Banner
          key="trial"
          tone="warning"
          title={left <= 1 ? 'Your trial ends today' : `Your trial ends in ${left} days`}
          action={cta('Choose a plan')}
          onDismiss={dismissTrial}
        >
          Pick a plan to keep your dynamic codes working after the trial.
        </Banner>,
      );
    }
  }

  if (plan.subscription?.status === 'past_due') {
    banners.push(
      <Banner
        key="past-due"
        tone="warning"
        title="We couldn't process your last payment"
        action={cta('Update billing')}
      >
        Update your payment method to keep your plan active.
      </Banner>,
    );
  }

  const scanLimit = plan.limits.scansPerMonth;
  if (
    plan.plan !== 'none' &&
    scanLimit !== null &&
    scanLimit > 0 &&
    usage.scansThisMonth >= scanLimit &&
    !scanDismissed
  ) {
    banners.push(
      <Banner
        key="scans"
        tone="info"
        title={`You've passed ${formatNumber(scanLimit)} scans this month`}
        action={cta('Upgrade')}
        onDismiss={dismissScan}
      >
        Your codes keep working, but scan details aren't recorded until next month. Upgrade for unlimited
        scans.
      </Banner>,
    );
  }

  if (banners.length === 0) return null;
  return <div className="flex flex-col gap-3">{banners}</div>;
}
