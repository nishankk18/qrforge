/**
 * Ranked list with a share bar per row (Countries, Devices, … panels in docs/design/Analytics.dc.html).
 * Every value is printed as text, so the list is fully readable without the bars (which are decorative).
 * Rows beyond `limit` are folded into one "Other" row — a long tail never gets its own colour or row.
 */
import { formatNumber } from '@qrforge/shared';
import type { ReactNode } from 'react';
import { cn } from '../../ui';
import { CHART_COLORS } from './colors';
import { sharePercents } from './scale';

export interface HBarItem {
  key: string;
  label: ReactNode;
  count: number;
}

export interface HBarListProps {
  items: readonly HBarItem[];
  /** Rows shown before folding the rest into "Other" (default 6). */
  limit?: number;
  /** Denominator for shares (default: sum of all items). */
  total?: number;
  /** Accessible name of the list, e.g. "Scans by country". */
  label: string;
  emptyText?: ReactNode;
  otherLabel?: string;
  className?: string;
}

/** Top `limit` items plus an "Other" bucket with the remainder (pure; exported for tests and tables). */
export function foldItems(items: readonly HBarItem[], limit: number, otherLabel = 'Other'): HBarItem[] {
  const sorted = [...items].filter((i) => i.count > 0).sort((a, b) => b.count - a.count);
  if (sorted.length <= limit) return sorted;
  const head = sorted.slice(0, Math.max(1, limit - 1));
  const rest = sorted.slice(head.length).reduce((sum, i) => sum + i.count, 0);
  return [...head, { key: '__other', label: otherLabel, count: rest }];
}

export function HBarList({
  items,
  limit = 6,
  total,
  label,
  emptyText = 'No scans yet.',
  otherLabel = 'Other',
  className,
}: HBarListProps) {
  const rows = foldItems(items, limit, otherLabel);
  if (rows.length === 0) {
    return <p className={cn('py-4 text-sm text-muted', className)}>{emptyText}</p>;
  }
  const denominator = total ?? rows.reduce((s, r) => s + r.count, 0);
  const shares = sharePercents(
    rows.map((r) => r.count),
    denominator,
  );
  return (
    <ol aria-label={label} className={cn('m-0 flex list-none flex-col gap-3 p-0', className)}>
      {rows.map((row, i) => (
        <li key={row.key} className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-ink">{row.label}</span>
            <span className="shrink-0 tabular text-body">
              <span className="font-semibold text-ink">{shares[i]}%</span>
              <span className="sr-only">, </span>
              <span className="ml-2 text-muted">{formatNumber(row.count)}</span>
            </span>
          </div>
          <div
            aria-hidden="true"
            className="flex h-1.5 overflow-hidden rounded-full"
            style={{ background: CHART_COLORS.track }}
          >
            {/* bar length = share of the total (a sliver stays visible for rows that round to 0 %) */}
            <div
              className="h-full rounded-full"
              style={{
                width: `${shares[i] > 0 ? shares[i] : row.count > 0 ? 1 : 0}%`,
                background: CHART_COLORS.accent,
              }}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}
