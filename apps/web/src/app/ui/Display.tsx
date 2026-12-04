/**
 * Presentational building blocks: Badge, StatusBadge, Card, CardHeader, StatTile, EmptyState, PageHeader,
 * Banner, ProgressBar, Chip, VisuallyHidden, Kbd.
 */
import type { CodeStatus } from '@qrforge/shared/api';
import type { ElementType, HTMLAttributes, ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from './cn';
import { usePageTitle } from './hooks';
import { Icon, type IconName } from './Icon';
import { Skeleton } from './Spinner';

// ───────────────────────── Badge ─────────────────────────

export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent' | 'ink' | 'info';

const BADGE_TONES: Record<BadgeTone, string> = {
  neutral: 'bg-sand text-body',
  success: 'bg-accent-soft text-accent-ink',
  warning: 'bg-warn-soft text-warn-ink',
  danger: 'bg-danger-soft text-danger',
  accent: 'bg-accent text-white',
  ink: 'bg-ink text-white',
  info: 'bg-paper-2 text-ink border border-line',
};

export interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  icon?: IconName;
  /** Uppercase mono label style (e.g. DYNAMIC). */
  mono?: boolean;
  className?: string;
}

export function Badge({ tone = 'neutral', children, icon, mono, className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold leading-none',
        mono && 'font-mono uppercase tracking-wide',
        BADGE_TONES[tone],
        className,
      )}
    >
      {icon && <Icon name={icon} size={13} strokeWidth={2.4} />}
      {children}
    </span>
  );
}

/** Code status pill as in the dashboard mockup (Active / Paused / Blocked / Static). */
export function StatusBadge({ status, mode }: { status: CodeStatus; mode?: 'static' | 'dynamic' }) {
  if (mode === 'static') return <Badge tone="neutral">Static</Badge>;
  if (status === 'active') return <Badge tone="success">Active</Badge>;
  if (status === 'paused') return <Badge tone="warning">Paused</Badge>;
  return (
    <Badge tone="danger" icon="lock">
      Blocked
    </Badge>
  );
}

// ───────────────────────── Card ─────────────────────────

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

export function Card({ as: Tag = 'div', padding = 'md', className, ...rest }: CardProps) {
  const pad = { none: '', sm: 'p-4', md: 'p-5 sm:p-6', lg: 'p-6 sm:p-8' }[padding];
  return <Tag className={cn('rounded-panel border border-line bg-surface', pad, className)} {...rest} />;
}

export function CardHeader({
  title,
  description,
  actions,
  className,
  as: Heading = 'h2',
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  as?: 'h2' | 'h3';
}) {
  return (
    <div className={cn('mb-4 flex flex-wrap items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <Heading className="font-display text-lg font-bold leading-tight text-ink">{title}</Heading>
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Dashboard stat tile ("Dynamic codes 5 / 50"). */
export function StatTile({
  label,
  value,
  hint,
  loading,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  loading?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn('flex flex-col gap-1.5 rounded-card border border-line bg-surface px-5 py-4', className)}
    >
      <span className="text-[13px] text-muted">{label}</span>
      {loading ? (
        <Skeleton height={34} width="60%" />
      ) : (
        <span className="tabular font-display text-[28px] font-bold leading-tight text-ink sm:text-[30px]">
          {value}
        </span>
      )}
      {hint && <span className="text-[13px] text-muted">{hint}</span>}
    </div>
  );
}

// ───────────────────────── EmptyState ─────────────────────────

export function EmptyState({
  icon = 'qr',
  title,
  description,
  action,
  compact,
  className,
}: {
  icon?: IconName;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center text-center',
        compact ? 'gap-2 px-4 py-8' : 'gap-3 px-6 py-14',
        className,
      )}
    >
      <span className="inline-flex h-12 w-12 items-center justify-center rounded-card bg-sand text-ink">
        <Icon name={icon} size={24} />
      </span>
      <h2 className="font-display text-lg font-bold text-ink">{title}</h2>
      {description && <p className="max-w-md text-[15px] text-body">{description}</p>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

// ───────────────────────── PageHeader ─────────────────────────

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** Right-aligned actions (buttons, search). */
  actions?: ReactNode;
  /** Back link above the title. */
  back?: { to: string; label: string };
  /** Also sets document.title (default true). */
  setDocumentTitle?: boolean;
  className?: string;
}

/** Page title row used by every app page (h1 + actions), mirrors the dashboard mockup. */
export function PageHeader({
  title,
  description,
  actions,
  back,
  setDocumentTitle = true,
  className,
}: PageHeaderProps) {
  usePageTitle(setDocumentTitle ? title : null);
  return (
    <header className={cn('flex flex-col gap-3', className)}>
      {back && (
        <Link
          to={back.to}
          className="inline-flex w-fit items-center gap-1.5 text-sm font-medium text-body no-underline hover:text-ink"
        >
          <Icon name="arrow-left" size={16} />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-center gap-3 sm:gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[28px] font-bold leading-tight text-ink sm:text-[34px]">
            {title}
          </h1>
          {description && <p className="mt-1 text-[15px] text-body">{description}</p>}
        </div>
        {actions && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:gap-3">{actions}</div>
        )}
      </div>
    </header>
  );
}

// ───────────────────────── Banner ─────────────────────────

export type BannerTone = 'info' | 'success' | 'warning' | 'danger';

const BANNER_TONES: Record<BannerTone, { box: string; icon: IconName }> = {
  info: { box: 'bg-paper-2 border-line text-ink', icon: 'info' },
  success: { box: 'bg-accent-soft border-accent/30 text-accent-ink', icon: 'check-circle' },
  warning: { box: 'bg-warn-soft border-amber/60 text-warn-ink', icon: 'clock' },
  danger: { box: 'bg-danger-soft border-danger/30 text-danger', icon: 'alert' },
};

export function Banner({
  tone = 'info',
  title,
  children,
  action,
  onDismiss,
  icon,
  className,
}: {
  tone?: BannerTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  icon?: IconName;
  className?: string;
}) {
  const t = BANNER_TONES[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-card border px-4 py-3',
        t.box,
        className,
      )}
    >
      {/* basis 16rem: in a narrow column the actions wrap below the text instead of squeezing it */}
      <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
        <Icon name={icon ?? t.icon} size={20} className="mt-px" />
        <div className="min-w-0 text-[15px] leading-snug">
          {title && <p className="font-semibold">{title}</p>}
          {children && <div className={cn(title && 'mt-0.5', 'opacity-90')}>{children}</div>}
        </div>
      </div>
      {(action || onDismiss) && (
        <div className="flex items-center gap-2">
          {action}
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss"
              className="inline-flex h-9 w-9 items-center justify-center rounded-control hover:bg-black/5"
            >
              <Icon name="x" size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── ProgressBar ─────────────────────────

export function ProgressBar({
  value,
  label,
  tone = 'accent',
  className,
  trackClassName,
}: {
  /** 0..1 */
  value: number;
  /** Accessible label. */
  label: string;
  tone?: 'accent' | 'amber' | 'danger';
  className?: string;
  trackClassName?: string;
}) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  const bar = { accent: 'bg-accent', amber: 'bg-amber', danger: 'bg-danger' }[tone];
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      className={cn('flex h-1.5 w-full overflow-hidden rounded-full bg-line', trackClassName, className)}
    >
      <div className={cn('h-full rounded-full transition-[width]', bar)} style={{ width: `${pct}%` }} />
    </div>
  );
}

// ───────────────────────── Chip ─────────────────────────

/** Toggleable filter pill (folder filters in the dashboard mockup). */
export function Chip({
  selected,
  onClick,
  children,
  icon,
  count,
  className,
}: {
  selected?: boolean;
  onClick?: () => void;
  children: ReactNode;
  icon?: IconName;
  count?: number;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-sm transition-colors',
        selected
          ? 'border-ink bg-ink font-semibold text-white'
          : 'border-line bg-surface text-ink hover:border-ink/40',
        className,
      )}
    >
      {icon && <Icon name={icon} size={16} />}
      {children}
      {count !== undefined && (
        <span className={cn('tabular text-xs', selected ? 'text-white/70' : 'text-muted')}>{count}</span>
      )}
    </button>
  );
}

export function VisuallyHidden({ children }: { children: ReactNode }) {
  return <span className="sr-only">{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line-2 bg-paper-2 px-1.5 py-0.5 font-mono text-xs text-body">
      {children}
    </kbd>
  );
}
