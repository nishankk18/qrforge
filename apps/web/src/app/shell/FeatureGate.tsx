/**
 * Plan gating for UI sections.
 *
 *   <FeatureGate feature="smartRedirects"><SmartRulesForm/></FeatureGate>
 *   <FeatureGate feature="csvExport" fallback={null}><ExportButton/></FeatureGate>
 */
import { FEATURE_LABELS, PLANS, canUse, minimumPlanFor, type FeatureKey } from '@qrforge/shared';
import type { ReactNode } from 'react';
import { Button, Card, Icon, cn } from '../ui';
import { openUpgradeDialog } from './upgrade';
import { usePlan } from './useMe';

export function FeatureGate({
  feature,
  children,
  fallback,
  title,
  description,
}: {
  feature: FeatureKey;
  children: ReactNode;
  /** What to show when locked (default: <UpgradeCard/>). Pass null to render nothing. */
  fallback?: ReactNode;
  title?: string;
  description?: ReactNode;
}) {
  const plan = usePlan();
  if (!plan) return null;
  const allowed = feature === 'analytics' ? plan.features.analytics === 'full' : canUse(plan, feature);
  if (allowed) return <>{children}</>;
  if (fallback !== undefined) return <>{fallback}</>;
  return <UpgradeCard feature={feature} title={title} description={description} />;
}

/** Locked-feature card with an upgrade button. */
export function UpgradeCard({
  feature,
  title,
  description,
  compact,
  className,
}: {
  feature: FeatureKey;
  title?: string;
  description?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const min = minimumPlanFor(feature);
  const planLabel = min ? PLANS[min].name : 'a higher plan';
  return (
    <Card
      padding={compact ? 'sm' : 'md'}
      className={cn('flex flex-col items-start gap-3 bg-paper-2 sm:flex-row sm:items-center', className)}
    >
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-control bg-warn-soft text-warn-ink">
        <Icon name="lock" size={20} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink">
          {title ?? `${FEATURE_LABELS[feature]} is available on ${planLabel}`}
        </p>
        {description && <p className="mt-0.5 text-sm text-body">{description}</p>}
      </div>
      <Button
        variant="amber"
        size="sm"
        onClick={() => openUpgradeDialog({ reason: 'feature', limit: feature })}
      >
        Upgrade
      </Button>
    </Card>
  );
}
