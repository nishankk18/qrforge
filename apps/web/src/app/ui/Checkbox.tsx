import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn';

export interface CheckboxProps extends Omit<ComponentProps<'input'>, 'type' | 'onChange' | 'checked'> {
  label: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Mixed state (e.g. "select all" with some rows selected). */
  indeterminate?: boolean;
  /** Hide the label visually (row selection checkboxes). */
  labelHidden?: boolean;
}

export function Checkbox({
  label,
  description,
  checked,
  onCheckedChange,
  indeterminate,
  labelHidden,
  className,
  disabled,
  id,
  ...rest
}: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  const autoId = useId();
  const inputId = id ?? `cb${autoId.replace(/:/g, '')}`;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!indeterminate;
  }, [indeterminate]);
  return (
    <label
      htmlFor={inputId}
      className={cn(
        'inline-flex min-h-11 cursor-pointer select-none items-start gap-3 py-2.5',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      <input
        ref={ref}
        id={inputId}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onCheckedChange(e.target.checked)}
        className="mt-0.5 h-5 w-5 shrink-0 cursor-[inherit] rounded accent-[var(--color-accent)]"
        {...rest}
      />
      <span className={cn('flex flex-col gap-0.5', labelHidden && 'sr-only')}>
        <span className="text-[15px] leading-5 text-ink">{label}</span>
        {description && <span className="text-[13px] leading-snug text-muted">{description}</span>}
      </span>
    </label>
  );
}

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  labelHidden?: boolean;
  className?: string;
  id?: string;
}

/** On/off toggle (role="switch"). */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
  labelHidden,
  className,
  id,
}: SwitchProps) {
  const autoId = useId();
  const base = id ?? `sw${autoId.replace(/:/g, '')}`;
  return (
    <div className={cn('flex min-h-11 items-center justify-between gap-4', className)}>
      <span className={cn('flex flex-col gap-0.5', labelHidden && 'sr-only')}>
        <span id={`${base}-label`} className="text-[15px] font-medium text-ink">
          {label}
        </span>
        {description && (
          <span id={`${base}-desc`} className="text-[13px] leading-snug text-muted">
            {description}
          </span>
        )}
      </span>
      <button
        id={base}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${base}-label`}
        aria-describedby={description ? `${base}-desc` : undefined}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50',
          checked ? 'bg-accent' : 'bg-line-2',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'inline-block h-5 w-5 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-6' : 'translate-x-1',
          )}
        />
      </button>
    </div>
  );
}
