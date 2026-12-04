/**
 * One-row heat strip for "time of day" (24 hours) and "day of week" (7 days).
 * Magnitude = one hue, light → dark (5 steps), zero = paper. The busiest cell is labelled directly.
 * Hover or keyboard (one tab stop, ←/→/Home/End) shows the exact count; a screen-reader list carries every value.
 */
import { formatNumber } from '@qrforge/shared';
import { useId, useState, type KeyboardEvent } from 'react';
import { cn } from '../../ui';
import { HEAT_COLORS } from './colors';
import { pluralize } from './format';
import { HEAT_STEPS, heatLevel } from './scale';

export interface HeatStripProps {
  values: readonly number[];
  /** Full label per cell, e.g. "14:00–15:00" or "Monday". */
  labels: readonly string[];
  /** Short axis labels under some cells (null = no label), e.g. "0", "6", "12", "18". */
  ticks?: readonly (string | null)[];
  /** Accessible name, e.g. "Scans by hour of day (UTC)". */
  label: string;
  className?: string;
}

export function HeatStrip({ values, labels, ticks, label, className }: HeatStripProps) {
  const [active, setActive] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const autoId = useId();
  const listId = `hs${autoId.replace(/:/g, '')}-list`;
  const n = values.length;
  const max = Math.max(0, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  const peak = max > 0 ? values.indexOf(max) : -1;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const cur = active ?? (peak >= 0 ? peak : 0);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = Math.min(n - 1, cur + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'Escape') setActive(null);
    if (next !== null) {
      e.preventDefault();
      setKeyboard(true);
      setActive(next);
    }
  };

  const describe = (i: number) => `${labels[i]}: ${pluralize(values[i], 'scan')}`;

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div
        tabIndex={0}
        role="group"
        aria-roledescription="heat strip"
        aria-label={label}
        aria-describedby={listId}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (active === null) {
            setKeyboard(true);
            setActive(peak >= 0 ? peak : 0);
          }
        }}
        onBlur={() => {
          setKeyboard(false);
          setActive(null);
        }}
        onPointerLeave={() => !keyboard && setActive(null)}
        className="relative rounded-[6px] outline-offset-4"
      >
        <div
          aria-hidden="true"
          className="grid gap-[2px]"
          style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
        >
          {values.map((v, i) => (
            <div
              key={i}
              onPointerEnter={() => {
                setKeyboard(false);
                setActive(i);
              }}
              className={cn(
                'h-9 rounded-[4px] transition-[box-shadow]',
                active === i && 'ring-2 ring-ink ring-offset-1 ring-offset-surface',
              )}
              style={{ background: HEAT_COLORS[heatLevel(v, max)] }}
            />
          ))}
        </div>
        {active !== null && active < n && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-full z-10 mb-2 whitespace-nowrap rounded-[10px] border border-line bg-surface px-3 py-2 text-[13px] shadow-pop"
            style={{
              left: `${((active + 0.5) / n) * 100}%`,
              transform:
                active < n * 0.2
                  ? 'translateX(-12px)'
                  : active > n * 0.8
                    ? 'translateX(calc(-100% + 12px))'
                    : 'translateX(-50%)',
            }}
          >
            <strong className="tabular font-semibold text-ink">{formatNumber(values[active])}</strong>{' '}
            <span className="text-muted">
              {values[active] === 1 ? 'scan' : 'scans'} · {labels[active]}
            </span>
          </div>
        )}
      </div>

      {ticks && (
        <div
          aria-hidden="true"
          className="grid gap-[2px] font-mono text-[12px] text-muted"
          style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
        >
          {ticks.map((t, i) => (
            <span key={i} className="overflow-visible whitespace-nowrap">
              {t ?? ''}
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-body">
        <span>
          {peak >= 0 ? (
            <>
              Busiest: <strong className="font-semibold text-ink">{labels[peak]}</strong>
              <span className="text-muted"> · {pluralize(max, 'scan')}</span>
            </>
          ) : (
            <span className="text-muted">No scans yet.</span>
          )}
        </span>
        <span aria-hidden="true" className="flex items-center gap-1 text-muted">
          Fewer
          {Array.from({ length: HEAT_STEPS }, (_, i) => (
            <span key={i} className="h-2.5 w-2.5 rounded-[2px]" style={{ background: HEAT_COLORS[i + 1] }} />
          ))}
          More
        </span>
      </div>

      <ul id={listId} className="sr-only">
        {values.map((_, i) => (
          <li key={i}>{describe(i)}</li>
        ))}
        {total === 0 && <li>No scans yet.</li>}
      </ul>
      <p className="sr-only" aria-live="polite">
        {keyboard && active !== null ? describe(active) : ''}
      </p>
    </div>
  );
}
