/**
 * Wizard step 1: pick one of the 20 QR types (grouped by category) and — where both exist — static or dynamic.
 * The type grid is one native radio group, so arrow keys move through it and Enter continues (the step is a form).
 */
import {
  QR_TYPES,
  QR_TYPE_CATEGORIES,
  QR_TYPE_IDS,
  type QrMode,
  type QrTypeCategory,
  type QrTypeId,
} from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';
import { useId } from 'react';
import { openUpgradeDialog } from '../../shell';
import { Badge, Banner, Button, Icon, RadioCards, cn, type IconName } from '../../ui';
import { MODE_COPY, quotaText, remainingCodes, singleModeInfo } from './wizard';

const CATEGORY_ORDER: QrTypeCategory[] = ['web', 'business', 'media', 'contact'];

export function TypeGrid({
  value,
  onChange,
  onPick,
}: {
  value: QrTypeId | null;
  onChange: (type: QrTypeId) => void;
  /** Double-click on a card = choose and continue. */
  onPick?: (type: QrTypeId) => void;
}) {
  const autoId = useId();
  const name = `qrtype${autoId.replace(/:/g, '')}`;
  return (
    <div className="flex flex-col gap-7">
      {CATEGORY_ORDER.map((cat) => {
        const types = QR_TYPE_IDS.filter((t) => QR_TYPES[t].category === cat);
        return (
          <fieldset key={cat} className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-3 p-0 font-mono text-[12px] font-medium uppercase tracking-[0.08em] text-muted">
              {QR_TYPE_CATEGORIES[cat]}
            </legend>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {types.map((t) => {
                const meta = QR_TYPES[t];
                const checked = value === t;
                return (
                  <label
                    key={t}
                    onDoubleClick={() => onPick?.(t)}
                    className={cn(
                      'relative flex min-h-[72px] cursor-pointer items-start gap-3 rounded-card border bg-surface p-3.5 transition-colors',
                      checked ? 'border-accent bg-accent-soft/60 ring-1 ring-accent' : 'border-line hover:border-ink/40',
                      'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
                    )}
                  >
                    <input
                      type="radio"
                      name={name}
                      value={t}
                      checked={checked}
                      onChange={() => onChange(t)}
                      onKeyDown={(e) => {
                        // Enter on a type = choose it and continue (browsers differ on implicit submit for radios).
                        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && onPick) {
                          e.preventDefault();
                          onPick(t);
                        }
                      }}
                      className="sr-only"
                    />
                    <span
                      className={cn(
                        'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-control',
                        checked ? 'bg-accent text-white' : 'bg-paper text-ink',
                      )}
                    >
                      <Icon name={meta.icon as IconName} size={20} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-2 text-[15px] font-semibold leading-5 text-ink">
                        {meta.label}
                        {meta.popular && (
                          <span className="rounded-full bg-sand px-2 py-0.5 text-[11px] font-medium text-body">Popular</span>
                        )}
                      </span>
                      <span className="text-[13px] leading-snug text-muted">{meta.description}</span>
                    </span>
                    {checked && <Icon name="check-circle" size={20} className="shrink-0 text-accent" />}
                  </label>
                );
              })}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

/**
 * Static or dynamic. Only vCard, event and text codes offer the choice; every other type has one mode, so the choice
 * is hidden and the panel explains it (link types are dynamic-only, WiFi is static-only).
 */
export function ModePanel({
  type,
  mode,
  onModeChange,
  me,
}: {
  type: QrTypeId;
  mode: QrMode;
  onModeChange: (mode: QrMode) => void;
  me: Me;
}) {
  const single = singleModeInfo(type);
  const both = single === null;
  const left = remainingCodes(me, mode);

  return (
    <div className="flex flex-col gap-4">
      {both ? (
        <RadioCards<QrMode>
          label="Static or dynamic?"
          value={mode}
          onChange={onModeChange}
          columns={1}
          options={(['dynamic', 'static'] as const).map((m) => ({
            value: m,
            label: MODE_COPY[m].title,
            description: (
              <>
                {MODE_COPY[m].body}
                <span className="mt-1 block font-medium text-body">{quotaText(me, m)}</span>
              </>
            ),
            badge:
              m === 'dynamic' ? (
                <Badge tone="success" icon="star">
                  Recommended
                </Badge>
              ) : undefined,
          }))}
        />
      ) : (
        <div className="flex flex-col gap-2 rounded-card border border-line bg-paper-2 p-4">
          <p className="m-0 flex items-center gap-2 text-[15px] font-semibold text-ink">
            <Icon name={single.mode === 'dynamic' ? 'refresh' : 'lock'} size={18} />
            {single.title}
          </p>
          <p className="m-0 text-sm text-body">{single.body}</p>
          {single.note && (
            <p className="m-0 flex items-start gap-1.5 text-[13px] text-muted">
              <Icon name="info" size={15} className="mt-px shrink-0" />
              {single.note}
            </p>
          )}
          <p className="m-0 text-[13px] font-medium text-body">{quotaText(me, single.mode)}</p>
        </div>
      )}

      {left === 0 && (
        <Banner
          tone="warning"
          title={`You have used all your ${mode} codes`}
          action={
            <Button
              variant="amber"
              size="sm"
              onClick={() =>
                openUpgradeDialog({
                  reason: 'plan_limit',
                  limit: mode === 'dynamic' ? 'dynamicCodes' : 'staticCodes',
                })
              }
            >
              Upgrade
            </Button>
          }
        >
          {both ? `Upgrade your plan, or choose ${mode === 'dynamic' ? 'static' : 'dynamic'} instead.` : 'Upgrade your plan to create more.'}
        </Banner>
      )}
    </div>
  );
}
