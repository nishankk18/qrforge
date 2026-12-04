/**
 * Card-style radio group built on native radio inputs (arrow-key navigation and form semantics for free).
 *
 *   <RadioCards label="Mode" value={mode} onChange={setMode} options={[
 *     { value: 'dynamic', label: 'Dynamic', description: 'Editable, trackable' },
 *     { value: 'static', label: 'Static', description: 'Works forever' },
 *   ]} />
 */
import { useId, type ReactNode } from 'react';
import { cn } from './cn';
import { Icon, type IconName } from './Icon';

export interface RadioCardOption<V extends string> {
  value: V;
  label: ReactNode;
  description?: ReactNode;
  icon?: IconName;
  /** Small badge on the right (e.g. "Pro"). */
  badge?: ReactNode;
  disabled?: boolean;
}

export interface RadioCardsProps<V extends string> {
  /** Group label (visible legend unless labelHidden). */
  label: ReactNode;
  labelHidden?: boolean;
  value: V | null;
  onChange: (value: V) => void;
  options: RadioCardOption<V>[];
  /** Grid columns at ≥ sm (default 2). */
  columns?: 1 | 2 | 3 | 4 | 5;
  name?: string;
  className?: string;
  /** Compact cards (icon + label only). */
  compact?: boolean;
}

const COLS = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
  5: 'sm:grid-cols-5',
} as const;

export function RadioCards<V extends string>({
  label,
  labelHidden,
  value,
  onChange,
  options,
  columns = 2,
  name,
  className,
  compact,
}: RadioCardsProps<V>) {
  const autoId = useId();
  const groupName = name ?? `rc${autoId.replace(/:/g, '')}`;
  return (
    <fieldset className={cn('m-0 min-w-0 border-0 p-0', className)}>
      <legend className={cn('mb-3 p-0 text-sm font-semibold text-ink', labelHidden && 'sr-only')}>
        {label}
      </legend>
      <div className={cn('grid grid-cols-1 gap-2.5', COLS[columns])}>
        {options.map((o) => {
          const checked = o.value === value;
          return (
            <label
              key={o.value}
              className={cn(
                'relative flex min-h-11 cursor-pointer gap-3 rounded-card border bg-surface text-left transition-colors',
                compact ? 'items-center px-3.5 py-2.5' : 'items-start p-4',
                checked
                  ? 'border-accent bg-accent-soft/60 ring-1 ring-accent'
                  : 'border-line-2 hover:border-ink/40',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
                o.disabled && 'cursor-not-allowed opacity-55',
              )}
            >
              <input
                type="radio"
                name={groupName}
                value={o.value}
                checked={checked}
                disabled={o.disabled}
                onChange={() => onChange(o.value)}
                className="sr-only"
              />
              {o.icon && (
                <span
                  className={cn(
                    'inline-flex shrink-0 items-center justify-center rounded-control',
                    compact ? 'h-8 w-8' : 'h-10 w-10',
                    checked ? 'bg-accent text-white' : 'bg-paper text-ink',
                  )}
                >
                  <Icon name={o.icon} size={compact ? 18 : 20} />
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-[15px] font-semibold leading-5 text-ink">{o.label}</span>
                {o.description && !compact && (
                  <span className="text-[13px] leading-snug text-muted">{o.description}</span>
                )}
              </span>
              {o.badge && <span className="shrink-0">{o.badge}</span>}
              {checked && !o.badge && <Icon name="check-circle" size={20} className="shrink-0 text-accent" />}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
