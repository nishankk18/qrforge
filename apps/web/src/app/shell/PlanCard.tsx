/**
 * Plan / trial card at the bottom of the dark nav (Dashboard mockup). Once the plan has ended it says until when the
 * data is kept (a UTC day) and offers "Choose a plan" to owners and admins; everyone else is asked to get an owner or
 * admin to renew and gets a plain "See billing" link (only owners and admins can choose a plan).
 */
import { TRIAL_DAYS, formatLimit, planName, trialDaysLeft } from '@qrforge/shared';
import { hasRole, type Me } from '@qrforge/shared/api';
import { Link } from 'react-router';
import { ProgressBar, cn } from '../ui';
import { keptUntilText, retentionStatus, type PlanEndFields } from './planLock';

/** The nav card's line about an ended plan's data (no past date once the last day kept is over). */
export function planEndedCardText(plan: PlanEndFields, now: number = Date.now()): string {
  const off = 'Dynamic codes show an “expired” page.';
  const status = retentionStatus(plan, now);
  if (status.kind === 'kept') return `${off} Your data is kept until ${keptUntilText(status.keptUntil)}.`;
  if (status.kind === 'due') return `${off} Your data is due for deletion and may be removed at any time.`;
  return 'Dynamic codes show an “expired” page until you renew.';
}

const amberButton =
  'flex h-10 items-center justify-center rounded-control bg-amber text-sm font-semibold text-ink no-underline transition-colors hover:bg-[#e3a633] hover:text-ink';
const darkButton =
  'flex h-10 items-center justify-center rounded-control border border-nav-track text-sm font-semibold text-white no-underline transition-colors hover:bg-nav-track hover:text-white';

function formatDate(ts: number | null): string {
  return ts
    ? new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    : '';
}

export function PlanCard({
  me,
  onNavigate,
  className,
  now = Date.now(),
}: {
  me: Me;
  onNavigate?: () => void;
  className?: string;
  now?: number;
}) {
  const { plan, usage } = me;
  const box = cn('flex flex-col gap-2.5 rounded-card bg-nav-active p-4 text-white', className);

  if (plan.source === 'trial') {
    const left = trialDaysLeft(plan);
    const elapsed = Math.min(1, Math.max(0, (TRIAL_DAYS - left) / TRIAL_DAYS));
    return (
      <div className={box}>
        <p className="text-sm font-semibold">{planName(plan.plan)} trial</p>
        <ProgressBar value={elapsed} label="Trial time used" tone="amber" trackClassName="bg-nav-track" />
        <p className="text-[13px] text-nav-text">
          {left} of {TRIAL_DAYS} days left
        </p>
        <Link to="/billing" onClick={onNavigate} className={amberButton}>
          Choose a plan
        </Link>
      </div>
    );
  }

  if (plan.plan === 'none') {
    const canRenew = hasRole(me.role, 'admin');
    return (
      <div className={box}>
        <p className="text-sm font-semibold">Plan ended</p>
        <p className="text-[13px] leading-snug text-nav-text">{planEndedCardText(plan, now)}</p>
        {canRenew ? (
          <Link to="/billing" onClick={onNavigate} className={amberButton}>
            Choose a plan
          </Link>
        ) : (
          <>
            <p className="text-[13px] font-semibold leading-snug">Ask a workspace owner or admin to renew.</p>
            <Link to="/billing" onClick={onNavigate} className={darkButton}>
              See billing
            </Link>
          </>
        )}
      </div>
    );
  }

  const sub = plan.subscription;
  const dynLimit = plan.limits.dynamicCodes;
  let status = '';
  if (plan.source === 'override') status = 'Complimentary plan';
  else if (sub?.status === 'past_due') status = 'Payment issue — update billing';
  else if (sub?.cancelAtPeriodEnd) status = `Ends ${formatDate(sub.currentPeriodEnd)}`;
  else if (sub?.currentPeriodEnd) status = `Renews ${formatDate(sub.currentPeriodEnd)}`;

  return (
    <div className={box}>
      <p className="text-sm font-semibold">{planName(plan.plan)} plan</p>
      {status && (
        <p className={cn('text-[13px]', sub?.status === 'past_due' ? 'text-amber' : 'text-nav-text')}>
          {status}
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between text-[13px] text-nav-text">
          <span>Dynamic codes</span>
          <span className="tabular">
            {usage.dynamicCodes} / {formatLimit(dynLimit)}
          </span>
        </div>
        {dynLimit !== null && dynLimit > 0 && (
          <ProgressBar
            value={usage.dynamicCodes / dynLimit}
            label="Dynamic codes used"
            tone={usage.dynamicCodes >= dynLimit ? 'danger' : 'amber'}
            trackClassName="bg-nav-track"
          />
        )}
      </div>
      <Link
        to="/billing"
        onClick={onNavigate}
        className={plan.plan === 'professional' ? darkButton : amberButton}
      >
        {plan.plan === 'professional' ? 'Manage billing' : 'Upgrade'}
      </Link>
    </div>
  );
}
