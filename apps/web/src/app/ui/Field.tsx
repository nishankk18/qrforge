/**
 * Field = label + control + hint + error, wired for accessibility:
 *
 *   <Field label="Name" hint="Shown in your dashboard" error={errors.name} required>
 *     <Input value={name} onChange={(e) => setName(e.target.value)} />
 *   </Field>
 *
 * Controls (Input, Textarea, Select, ColorInput) pick up id / aria-describedby / aria-invalid / required
 * from the nearest Field automatically.
 */
import { createContext, useContext, useId, type ReactNode } from 'react';
import { cn } from './cn';
import { Icon } from './Icon';

interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
  required?: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldProps {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  /** Error message; marks the control invalid. */
  error?: string | null;
  required?: boolean;
  /** Visually hide the label (still read by screen readers). */
  labelHidden?: boolean;
  /** Extra element aligned right of the label (e.g. a "Generate" link). */
  labelAside?: ReactNode;
  id?: string;
  className?: string;
}

export function Field({
  label,
  children,
  hint,
  error,
  required,
  labelHidden,
  labelAside,
  id,
  className,
}: FieldProps) {
  const autoId = useId();
  const controlId = id ?? `f${autoId.replace(/:/g, '')}`;
  const hintId = hint ? `${controlId}-hint` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className={cn('flex items-baseline justify-between gap-3', labelHidden && 'sr-only')}>
        <label htmlFor={controlId} className="text-sm font-semibold text-ink">
          {label}
          {required && (
            <span className="text-danger" aria-hidden="true">
              {' '}
              *
            </span>
          )}
        </label>
        {labelAside}
      </div>
      <FieldContext.Provider value={{ id: controlId, describedBy, invalid: !!error, required }}>
        {children}
      </FieldContext.Provider>
      {hint && (
        <p id={hintId} className="text-[13px] leading-snug text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="flex items-start gap-1.5 text-[13px] leading-snug text-danger">
          <Icon name="alert" size={16} className="mt-px" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

export function useFieldContext(): FieldContextValue | null {
  return useContext(FieldContext);
}

type ControlA11yProps = {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
  required?: boolean;
};

/** Merges Field context into a control's props (explicit props win). */
export function useFieldControl<P extends ControlA11yProps>(props: P & { invalid?: boolean }): P {
  const ctx = useFieldContext();
  const { invalid, ...rest } = props;
  const isInvalid = invalid ?? ctx?.invalid ?? false;
  return {
    ...(rest as unknown as P),
    id: props.id ?? ctx?.id,
    'aria-describedby': [ctx?.describedBy, props['aria-describedby']].filter(Boolean).join(' ') || undefined,
    'aria-invalid': props['aria-invalid'] ?? (isInvalid || undefined),
    required: props.required ?? ctx?.required,
  };
}
