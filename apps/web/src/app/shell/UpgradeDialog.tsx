import {
  FEATURE_LABELS,
  LIMIT_LABELS,
  PLANS,
  PLAN_IDS,
  PLAN_RANK,
  formatLimitValue,
  formatPrice,
  minimumPlanFor,
  planName,
  type FeatureKey,
  type LimitKey,
  type PlanId,
} from '@qrforge/shared';
import { Button, Dialog, Icon, LinkButton } from '../ui';
import { PLAN_ENDED_TITLE } from './planLock';
import { closeUpgradeDialog, useUpgradeRequest } from './upgrade';
import { usePlan } from './useMe';

function isFeatureKey(key: string): key is FeatureKey {
  return key in FEATURE_LABELS;
}

/** Smallest plan above `current` that unlocks the feature / raises the limit. */
function suggestPlan(limit: LimitKey | FeatureKey | undefined, currentRank: number): PlanId {
  if (limit && isFeatureKey(limit)) {
    const p = minimumPlanFor(limit);
    if (p && PLAN_RANK[p] > currentRank) return p;
  } else if (limit) {
    for (const id of PLAN_IDS) {
      if (PLAN_RANK[id] <= currentRank) continue;
      const cur = currentRank > 0 ? PLANS[PLAN_IDS[currentRank - 1]].limits[limit] : 0;
      const next = PLANS[id].limits[limit];
      if (next === null || (cur !== null && next > cur)) return id;
    }
  }
  return PLAN_IDS.find((id) => PLAN_RANK[id] > currentRank) ?? 'professional';
}

/** Global upgrade prompt (mounted once by GlobalHandlers). */
export function UpgradeDialog() {
  const request = useUpgradeRequest();
  const plan = usePlan();
  if (!request) return null;

  const currentRank = plan ? PLAN_RANK[plan.plan] : 0;
  const suggested = suggestPlan(request.limit, currentRank);
  const def = PLANS[suggested];
  const expired = request.reason === 'plan_expired' || plan?.plan === 'none';

  let headline: string;
  if (expired) headline = PLAN_ENDED_TITLE;
  else if (request.limit && isFeatureKey(request.limit))
    headline = `${FEATURE_LABELS[request.limit]} is a ${def.name} feature`;
  else if (request.limit) headline = `You've reached your ${LIMIT_LABELS[request.limit]} limit`;
  else headline = 'Upgrade to keep going';

  // An ended plan gets our own wording (a server message would talk about the one blocked action).
  let body = expired ? undefined : request.message;
  if (!body) {
    if (expired)
      body =
        'Choose a plan to switch your codes and dashboard back on. Your dynamic codes show an “expired” page until then.';
    else if (request.limit && !isFeatureKey(request.limit) && plan) {
      const what = plan.source === 'trial' ? 'trial' : `${planName(plan.plan)} plan`;
      body = `Your ${what} includes ${formatLimitValue(request.limit, plan.limits[request.limit])} of ${LIMIT_LABELS[request.limit]}.`;
    } else body = `Upgrade to ${def.name} to unlock this.`;
  }

  return (
    <Dialog
      open
      onClose={closeUpgradeDialog}
      title={headline}
      description={body}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={closeUpgradeDialog}>
            Not now
          </Button>
          <LinkButton to="/billing" onClick={closeUpgradeDialog} rightIcon="arrow-right">
            {expired ? 'Choose a plan' : `See ${def.name} plan`}
          </LinkButton>
        </>
      }
    >
      <div className="rounded-card border border-line bg-paper-2 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-display text-lg font-bold text-ink">{def.name}</p>
          <p className="text-sm text-body">
            <span className="font-semibold text-ink">{formatPrice(def.prices.yearMonthly)}</span>/mo billed
            yearly · {formatPrice(def.prices.month)} monthly
          </p>
        </div>
        <ul className="mt-3 flex flex-col gap-1.5">
          {def.highlights.slice(0, 5).map((h) => (
            <li key={h} className="flex items-start gap-2 text-[15px] text-body">
              <Icon name="check" size={18} className="mt-0.5 text-accent" />
              {h}
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
