import type { ComponentProps, ReactNode } from 'react';
import { cn } from './cn';
import { useFieldControl } from './Field';
import { Icon, type IconName } from './Icon';

/** Shared look of text-like controls. */
export const controlClasses = cn(
  'w-full min-w-0 rounded-control border border-line-2 bg-surface text-[15px] text-ink placeholder:text-muted/70',
  'transition-colors hover:border-ink/40 focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent',
  'disabled:cursor-not-allowed disabled:bg-paper-2 disabled:text-muted',
  'aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:outline-danger',
);

export interface InputProps extends ComponentProps<'input'> {
  invalid?: boolean;
  /** Icon inside the left edge. */
  leftIcon?: IconName;
  /** Element inside the right edge (e.g. a unit or clear button). */
  rightSlot?: ReactNode;
  /** Classes for the outer wrapper (when icons/slots are used). */
  wrapperClassName?: string;
}

export function Input({
  className,
  leftIcon,
  rightSlot,
  wrapperClassName,
  type = 'text',
  ...props
}: InputProps) {
  const a11y = useFieldControl(props);
  const input = (
    <input
      type={type}
      {...a11y}
      className={cn(controlClasses, 'h-11 px-3.5', leftIcon && 'pl-10', rightSlot && 'pr-11', className)}
    />
  );
  if (!leftIcon && !rightSlot) return input;
  return (
    <div className={cn('relative flex items-center', wrapperClassName)}>
      {leftIcon && (
        <Icon name={leftIcon} size={18} className="pointer-events-none absolute left-3.5 text-muted" />
      )}
      {input}
      {rightSlot && <div className="absolute right-1 flex items-center">{rightSlot}</div>}
    </div>
  );
}

export interface TextareaProps extends ComponentProps<'textarea'> {
  invalid?: boolean;
}

export function Textarea({ className, rows = 4, ...props }: TextareaProps) {
  const a11y = useFieldControl(props);
  return (
    <textarea
      rows={rows}
      {...a11y}
      className={cn(controlClasses, 'resize-y px-3.5 py-2.5 leading-relaxed', className)}
    />
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends ComponentProps<'select'> {
  invalid?: boolean;
  /** Alternative to <option> children. */
  options?: SelectOption[];
  /** Adds an empty first option. */
  placeholder?: string;
}

export function Select({ className, options, placeholder, children, ...props }: SelectProps) {
  const a11y = useFieldControl(props);
  return (
    <div className="relative flex items-center">
      <select {...a11y} className={cn(controlClasses, 'h-11 appearance-none pl-3.5 pr-10', className)}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options?.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
        {children}
      </select>
      <Icon name="chevron-down" size={18} className="pointer-events-none absolute right-3 text-muted" />
    </div>
  );
}

export interface SearchInputProps extends Omit<
  InputProps,
  'type' | 'leftIcon' | 'rightSlot' | 'onChange' | 'value'
> {
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible label when not wrapped in a Field. */
  label?: string;
}

/** Search box with icon and clear button (pair with useDebouncedValue). */
export function SearchInput({
  value,
  onValueChange,
  label = 'Search',
  placeholder = 'Search',
  ...props
}: SearchInputProps) {
  return (
    <Input
      type="search"
      aria-label={props.id ? undefined : label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && value) {
          e.preventDefault();
          onValueChange('');
        }
      }}
      leftIcon="search"
      rightSlot={
        value ? (
          <button
            type="button"
            onClick={() => onValueChange('')}
            className="inline-flex h-9 w-9 items-center justify-center rounded-control text-muted hover:bg-sand hover:text-ink"
            aria-label="Clear search"
          >
            <Icon name="x" size={16} />
          </button>
        ) : undefined
      }
      className="[&::-webkit-search-cancel-button]:hidden"
      {...props}
    />
  );
}
