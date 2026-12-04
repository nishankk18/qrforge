/**
 * Filter row above the analytics charts: code picker + date range (presets first, custom range behind a toggle).
 * Everything below the row re-renders against the same slice.
 */
import { dayKey } from '@qrforge/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { openUpgradeDialog } from '../../shell';
import { Button, Field, Icon, Input, Select, cn } from '../../ui';
import {
  RANGE_PRESETS,
  addDays,
  presetAllowed,
  validateCustomRange,
  type DayRange,
  type RangePreset,
} from './range';

export interface CodeOption {
  id: string;
  name: string;
}

export interface AnalyticsFiltersProps {
  codeId: string;
  codes: readonly CodeOption[];
  codesLoading?: boolean;
  onCodeChange: (codeId: string) => void;
  preset: RangePreset;
  range: DayRange;
  onRangeChange: (preset: RangePreset, range?: DayRange) => void;
  /** Plan analytics window (basic = 30). */
  maxDays: number;
}

export function AnalyticsFilters({
  codeId,
  codes,
  codesLoading,
  onCodeChange,
  preset,
  range,
  onRangeChange,
  maxDays,
}: AnalyticsFiltersProps) {
  const [customOpen, setCustomOpen] = useState(preset === 'custom');
  useEffect(() => {
    if (preset === 'custom') setCustomOpen(true);
  }, [preset]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="QR code" className="w-full sm:w-72">
          <Select value={codeId} onChange={(e) => onCodeChange(e.target.value)} disabled={codesLoading}>
            <option value="">All codes</option>
            {codes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>

        <div
          role="group"
          aria-label="Date range"
          className="flex max-w-full flex-wrap gap-1 rounded-control bg-sand p-1"
        >
          {RANGE_PRESETS.map((p) => {
            const allowed = presetAllowed(p.id, maxDays);
            const selected = preset === p.id && !customOpen;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  if (!allowed) {
                    openUpgradeDialog({ reason: 'feature', limit: 'analytics' });
                    return;
                  }
                  setCustomOpen(false);
                  onRangeChange(p.id);
                }}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-3.5 text-sm transition-colors sm:min-h-9',
                  selected ? 'bg-surface font-semibold text-ink shadow-card' : 'text-body hover:text-ink',
                )}
              >
                {!allowed && <Icon name="lock" size={14} title="Available on Advanced" />}
                {p.label}
              </button>
            );
          })}
          <button
            type="button"
            aria-expanded={customOpen}
            onClick={() => setCustomOpen((v) => !v)}
            className={cn(
              'inline-flex min-h-11 items-center gap-1.5 rounded-[8px] px-3.5 text-sm transition-colors sm:min-h-9',
              customOpen ? 'bg-surface font-semibold text-ink shadow-card' : 'text-body hover:text-ink',
            )}
          >
            <Icon name="calendar" size={16} />
            Custom
          </button>
        </div>
      </div>

      {customOpen && (
        <CustomRangeForm
          initial={range}
          maxDays={maxDays}
          onApply={(r) => onRangeChange('custom', r)}
          onCancel={() => {
            setCustomOpen(false);
            if (preset === 'custom') onRangeChange('30d');
          }}
        />
      )}
    </div>
  );
}

function CustomRangeForm({
  initial,
  maxDays,
  onApply,
  onCancel,
}: {
  initial: DayRange;
  maxDays: number;
  onApply: (range: DayRange) => void;
  onCancel: () => void;
}) {
  const today = dayKey();
  const earliest = addDays(today, -(maxDays - 1));
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = validateCustomRange(from, to, maxDays, today);
    setError(err);
    if (!err) onApply({ from, to });
  };

  return (
    <form
      onSubmit={submit}
      className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-surface p-4"
      aria-label="Custom date range"
    >
      <Field label="From" className="w-full sm:w-44">
        <Input
          type="date"
          value={from}
          min={earliest}
          max={today}
          onChange={(e) => setFrom(e.target.value)}
        />
      </Field>
      <Field label="To" className="w-full sm:w-44">
        <Input type="date" value={to} min={earliest} max={today} onChange={(e) => setTo(e.target.value)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit">Apply</Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="w-full text-[13px] text-muted">
        Dates are in UTC.{' '}
        {maxDays <= 31
          ? `Your plan shows the last ${maxDays} days.`
          : `You can look back up to ${maxDays} days.`}
      </p>
      {error && (
        <p role="alert" className="flex w-full items-center gap-1.5 text-[13px] text-danger">
          <Icon name="alert" size={16} />
          {error}
        </p>
      )}
    </form>
  );
}
