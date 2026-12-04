import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { Link, type LinkProps } from 'react-router';
import { cn } from './cn';
import { Icon, type IconName } from './Icon';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'amber' | 'outline';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-white hover:bg-accent-ink hover:text-white',
  secondary: 'bg-surface text-ink border border-line-2 hover:border-ink/50 hover:bg-paper-2 hover:text-ink',
  ghost: 'bg-transparent text-ink hover:bg-sand hover:text-ink',
  danger: 'bg-danger text-white hover:bg-[#8f1c13] hover:text-white',
  amber: 'bg-amber text-ink hover:bg-[#e3a633] hover:text-ink',
  outline: 'bg-transparent text-ink border-[1.5px] border-ink hover:bg-ink hover:text-white',
};

// Mobile gets 44px touch targets; `sm` shrinks to 36px from the `sm` breakpoint up.
const SIZES: Record<ButtonSize, string> = {
  sm: 'h-11 sm:h-9 px-3 text-sm gap-1.5 rounded-control',
  md: 'h-11 px-4 text-[15px] gap-2 rounded-control',
  lg: 'h-[50px] px-6 text-base gap-2 rounded-[12px]',
};

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

/** Class string for anything that should look like a button (links, labels). */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  fullWidth,
  className,
}: ButtonStyleOptions = {}) {
  return cn(
    'inline-flex select-none items-center justify-center whitespace-nowrap font-semibold no-underline transition-colors',
    'disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
    VARIANTS[variant],
    SIZES[size],
    fullWidth && 'w-full',
    className,
  );
}

function renderIcon(icon: IconName | ReactNode | undefined, size: ButtonSize) {
  if (!icon) return null;
  return typeof icon === 'string' ? <Icon name={icon as IconName} size={size === 'lg' ? 20 : 18} /> : icon;
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, ButtonStyleOptions {
  /** Shows a spinner, disables the button and sets aria-busy. */
  loading?: boolean;
  leftIcon?: IconName | ReactNode;
  rightIcon?: IconName | ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant,
  size = 'md',
  fullWidth,
  loading,
  leftIcon,
  rightIcon,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses({ variant, size, fullWidth, className })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Spinner size={size === 'lg' ? 20 : 16} label={null} /> : renderIcon(leftIcon, size)}
      {children}
      {!loading && renderIcon(rightIcon, size)}
    </button>
  );
}

export interface LinkButtonProps extends Omit<LinkProps, 'className'>, ButtonStyleOptions {
  leftIcon?: IconName | ReactNode;
  rightIcon?: IconName | ReactNode;
}

/** react-router <Link> styled as a button (in-app navigation). */
export function LinkButton({
  variant,
  size = 'md',
  fullWidth,
  className,
  leftIcon,
  rightIcon,
  children,
  ...rest
}: LinkButtonProps) {
  return (
    <Link className={buttonClasses({ variant, size, fullWidth, className })} {...rest}>
      {renderIcon(leftIcon, size)}
      {children}
      {renderIcon(rightIcon, size)}
    </Link>
  );
}

export interface AnchorButtonProps extends AnchorHTMLAttributes<HTMLAnchorElement>, ButtonStyleOptions {
  leftIcon?: IconName | ReactNode;
  rightIcon?: IconName | ReactNode;
}

/** Plain <a> styled as a button (external links, downloads, marketing pages). */
export function AnchorButton({
  variant,
  size = 'md',
  fullWidth,
  className,
  leftIcon,
  rightIcon,
  children,
  ...rest
}: AnchorButtonProps) {
  return (
    <a className={buttonClasses({ variant, size, fullWidth, className })} {...rest}>
      {renderIcon(leftIcon, size)}
      {children}
      {renderIcon(rightIcon, size)}
    </a>
  );
}

export type IconButtonVariant = 'ghost' | 'secondary' | 'primary' | 'danger' | 'dark';

const ICON_VARIANTS: Record<IconButtonVariant, string> = {
  ghost: 'text-body hover:bg-sand hover:text-ink',
  secondary: 'border border-line-2 bg-surface text-ink hover:border-ink/50',
  primary: 'bg-accent text-white hover:bg-accent-ink',
  danger: 'text-danger hover:bg-danger-soft',
  dark: 'text-nav-text hover:bg-nav-active hover:text-white',
};

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Required accessible name (also used as the tooltip). */
  label: string;
  icon: IconName;
  variant?: IconButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({
  label,
  icon,
  variant = 'ghost',
  size = 'md',
  loading,
  className,
  disabled,
  type = 'button',
  title,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title ?? label}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-control transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'h-11 w-11 sm:h-9 sm:w-9' : 'h-11 w-11',
        ICON_VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner size={16} label={null} /> : <Icon name={icon} size={size === 'sm' ? 18 : 20} />}
    </button>
  );
}
