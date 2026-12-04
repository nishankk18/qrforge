/**
 * Small building blocks shared by the per-type content forms: a form context, path-bound text fields with
 * character counters, grouped sections, repeatable-row toolbars and the landing-page colour picker.
 */
import { COLORS, type QrMode, type QrTypeId } from '@qrforge/shared';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { ColorInput, Field, IconButton, Input, Textarea, cn } from '../../ui';
import { getIn, type ContentValue, type FieldErrors } from './model';

/**
 * What every type form receives. `set('links.0.url', v)` updates one field immutably.
 * Both `set` and `replace` apply to the LATEST value (not the render's copy), so async callbacks such as finished
 * uploads never overwrite what the user typed in the meantime.
 */
export interface FormCtx {
  type: QrTypeId;
  mode: QrMode;
  value: ContentValue;
  set: (path: string, value: unknown) => void;
  /** Multi-field update: a new value, or a function of the latest value. */
  replace: (next: ContentValue | ((current: ContentValue) => ContentValue)) => void;
  errors: FieldErrors;
  disabled?: boolean;
}

/** String at `path` ('' for missing/non-strings). */
export function str(value: unknown, path: string): string {
  const v = getIn(value, path);
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

export function arr<T = Record<string, unknown>>(value: unknown, path: string): T[] {
  const v = getIn(value, path);
  return Array.isArray(v) ? (v as T[]) : [];
}

/** "12 / 500" counter, amber when close to the limit. */
export function Counter({ length, max, id }: { length: number; max: number; id?: string }) {
  const near = length > max * 0.9;
  return (
    <span id={id} className={cn('tabular text-[13px]', length > max ? 'text-danger' : near ? 'text-warn-ink' : 'text-muted')}>
      {length} / {max}
    </span>
  );
}

type InputExtras = Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'type'>;

export interface TextFieldProps extends InputExtras {
  ctx: FormCtx;
  path: string;
  label: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  type?: 'text' | 'url' | 'email' | 'tel' | 'date' | 'datetime-local' | 'number' | 'search';
  /** Show a character counter (uses maxLength). */
  counter?: boolean;
  /** Transform the value on blur (e.g. add https://). */
  onBlurValue?: (value: string) => string;
  className?: string;
  labelAside?: ReactNode;
}

/** Text input bound to `ctx.value[path]`, showing `ctx.errors[path]`. */
export function TextField({
  ctx,
  path,
  label,
  hint,
  required,
  type = 'text',
  counter,
  onBlurValue,
  className,
  labelAside,
  maxLength,
  ...rest
}: TextFieldProps) {
  const value = str(ctx.value, path);
  return (
    <Field
      label={label}
      hint={hint}
      error={ctx.errors[path]}
      required={required}
      className={className}
      labelAside={labelAside ?? (counter && maxLength ? <Counter length={value.length} max={maxLength} /> : undefined)}
    >
      <Input
        type={type}
        value={value}
        maxLength={maxLength}
        disabled={ctx.disabled}
        data-path={path}
        onChange={(e) => ctx.set(path, e.target.value)}
        onBlur={
          onBlurValue
            ? (e) => {
                const next = onBlurValue(e.target.value);
                if (next !== e.target.value) ctx.set(path, next);
              }
            : undefined
        }
        {...rest}
      />
    </Field>
  );
}

export interface TextAreaFieldProps extends Omit<ComponentProps<'textarea'>, 'value' | 'onChange'> {
  ctx: FormCtx;
  path: string;
  label: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  counter?: boolean;
  className?: string;
}

export function TextAreaField({
  ctx,
  path,
  label,
  hint,
  required,
  counter,
  className,
  maxLength,
  rows = 3,
  ...rest
}: TextAreaFieldProps) {
  const value = str(ctx.value, path);
  return (
    <Field
      label={label}
      hint={hint}
      error={ctx.errors[path]}
      required={required}
      className={className}
      labelAside={counter && maxLength ? <Counter length={value.length} max={maxLength} /> : undefined}
    >
      <Textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        disabled={ctx.disabled}
        data-path={path}
        onChange={(e) => ctx.set(path, e.target.value)}
        {...rest}
      />
    </Field>
  );
}

/** Titled group of fields (fieldset + legend). */
export function FormSection({
  title,
  description,
  children,
  className,
  aside,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  aside?: ReactNode;
}) {
  // The legend must be the fieldset's first child to name the group for screen readers, so the aside (e.g.
  // "Up to 5") lives inside it.
  return (
    <fieldset className={cn('m-0 min-w-0 border-0 p-0', className)}>
      <legend className="mb-4 w-full p-0">
        <span className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-display text-[17px] font-bold text-ink">{title}</span>
          {aside}
        </span>
      </legend>
      {description && <p className="-mt-2 mb-4 text-sm text-muted">{description}</p>}
      <div className="flex flex-col gap-4">{children}</div>
    </fieldset>
  );
}

/** Two fields side by side from `sm` up. */
export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2', className)}>{children}</div>;
}

/**
 * Move up / move down / remove buttons for a repeatable row. After a move, focus follows the moved row so keyboard
 * users keep their place (rows are keyed by index).
 */
export function RowToolbar({
  group,
  index,
  count,
  itemLabel,
  onMove,
  onRemove,
  minRows = 0,
  disabled,
  className,
}: {
  /** Unique name of the list (used to find the moved row's buttons). */
  group: string;
  index: number;
  count: number;
  /** e.g. "link 2" — used in button labels. */
  itemLabel: string;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  minRows?: number;
  disabled?: boolean;
  className?: string;
}) {
  const move = (to: number, action: 'up' | 'down') => {
    onMove(index, to);
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLButtonElement>(
        `[data-row-toolbar="${CSS.escape(`${group}-${to}`)}"] [data-action="${action}"]`,
      );
      const fallback = document.querySelector<HTMLButtonElement>(
        `[data-row-toolbar="${CSS.escape(`${group}-${to}`)}"] [data-action="${action === 'up' ? 'down' : 'up'}"]`,
      );
      (target && !target.disabled ? target : fallback)?.focus();
    });
  };
  return (
    <div className={cn('flex shrink-0 items-center gap-0.5', className)} data-row-toolbar={`${group}-${index}`}>
      <IconButton
        label={`Move ${itemLabel} up`}
        icon="chevron-up"
        size="sm"
        data-action="up"
        disabled={disabled || index === 0}
        onClick={() => move(index - 1, 'up')}
      />
      <IconButton
        label={`Move ${itemLabel} down`}
        icon="chevron-down"
        size="sm"
        data-action="down"
        disabled={disabled || index >= count - 1}
        onClick={() => move(index + 1, 'down')}
      />
      <IconButton
        label={`Remove ${itemLabel}`}
        icon="trash"
        size="sm"
        variant="danger"
        disabled={disabled || count <= minRows}
        onClick={() => onRemove(index)}
      />
    </div>
  );
}

/** Theme colour presets for hosted landing pages. */
export const THEME_PRESETS: { hex: string; label: string }[] = [
  { hex: COLORS.accent.toUpperCase(), label: 'Forest' },
  { hex: '#17171B', label: 'Ink' },
  { hex: '#2B4C9B', label: 'Navy' },
  { hex: '#8A3B12', label: 'Rust' },
  { hex: '#6B2F7A', label: 'Plum' },
  { hex: '#B42318', label: 'Red' },
  { hex: '#3D4A3F', label: 'Olive' },
];

/** "Page colour" picker (content.theme) for hosted types. */
export function ThemeColorField({ ctx }: { ctx: FormCtx }) {
  const current = (str(ctx.value, 'theme') || COLORS.accent).toUpperCase();
  const autoId = useId();
  const groupId = `theme${autoId.replace(/:/g, '')}`;
  return (
    <div className="flex flex-col gap-2">
      <span id={groupId} className="text-sm font-semibold text-ink">
        Page colour
      </span>
      <div className="flex flex-wrap items-center gap-2.5" role="group" aria-labelledby={groupId}>
        {THEME_PRESETS.map((p) => {
          const selected = current === p.hex;
          return (
            <button
              key={p.hex}
              type="button"
              aria-label={p.label}
              aria-pressed={selected}
              disabled={ctx.disabled}
              onClick={() => ctx.set('theme', p.hex)}
              className={cn(
                'h-11 w-11 rounded-[12px] border-[3px] shadow-[0_0_0_1px_var(--color-line-2)] transition-colors',
                selected ? 'border-amber' : 'border-surface',
              )}
              style={{ background: p.hex }}
            />
          );
        })}
        <Field label="Custom page colour" labelHidden error={ctx.errors.theme}>
          <ColorInput
            value={current}
            onChange={(hex) => ctx.set('theme', hex)}
            swatchLabel="Pick a custom page colour"
            disabled={ctx.disabled}
          />
        </Field>
      </div>
      <p className="text-[13px] text-muted">Used for the header and buttons on the page people see after scanning.</p>
    </div>
  );
}
