import { cn } from './cn';

export interface SpinnerProps {
  /** px (default 20) */
  size?: number;
  /** Screen-reader label; pass null when a parent already announces the busy state. */
  label?: string | null;
  className?: string;
}

export function Spinner({ size = 20, label = 'Loading', className }: SpinnerProps) {
  return (
    <span role={label ? 'status' : undefined} className={cn('inline-flex items-center', className)}>
      <span
        aria-hidden="true"
        className="inline-block animate-spin rounded-full border-2 border-current border-t-transparent opacity-80"
        style={{ width: size, height: size }}
      />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

/** Centered spinner filling its container (route/page loading). */
export function PageSpinner({ label = 'Loading', fullScreen }: { label?: string; fullScreen?: boolean }) {
  return (
    <div
      className={cn(
        'flex w-full items-center justify-center text-muted',
        fullScreen ? 'min-h-dvh' : 'min-h-[40vh]',
      )}
    >
      <Spinner size={28} label={label} />
    </div>
  );
}

export interface SkeletonProps {
  className?: string;
  width?: number | string;
  height?: number | string;
  rounded?: 'sm' | 'md' | 'lg' | 'full';
}

/** Placeholder block while content loads (decorative; wrap regions in aria-busy). */
export function Skeleton({ className, width, height = 16, rounded = 'md' }: SkeletonProps) {
  const r = { sm: 'rounded', md: 'rounded-control', lg: 'rounded-card', full: 'rounded-full' }[rounded];
  return (
    <span
      aria-hidden="true"
      className={cn('block animate-pulse bg-sand', r, className)}
      style={{ width, height }}
    />
  );
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} height={12} width={i === lines - 1 ? '60%' : '100%'} />
      ))}
    </span>
  );
}
