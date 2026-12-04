/**
 * Scans-per-day chart: total (accent) with unique scanners nested inside (lighter step of the same hue), as in
 * docs/design/Analytics.dc.html.
 *
 * - Up to 92 days → columns (≤ 24 px, 4 px rounded tops, 2 px gaps). Longer ranges → area + line, because a year
 *   of columns would be hairlines without gaps.
 * - Hover: the whole column is the hit target; the tooltip lists every series for that day.
 * - Keyboard: the chart is one tab stop; ←/→ move day by day (Home/End, PageUp/PageDown = ±7 days) and the
 *   focused day is announced through a polite live region. Same details on focus as on hover.
 * - A plain data table (inside <details>) carries every value for screen readers and for copying.
 */
import { formatNumber } from '@qrforge/shared';
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '../../ui';
import { CHART_COLORS } from './colors';
import { formatDayLong, formatDayShort, formatTick, pluralize } from './format';
import {
  areaPath,
  bandLayout,
  estimateLabelWidth,
  linePath,
  nearestIndex,
  nearestPointIndex,
  niceTicks,
  pickLabelIndices,
  roundedTopBarPath,
  scaleLinear,
} from './scale';
import { useElementWidth } from './useElementWidth';

export interface TimeSeriesPoint {
  /** 'YYYY-MM-DD' (UTC). */
  day: string;
  total: number;
  unique: number;
}

export interface TimeSeriesProps {
  data: readonly TimeSeriesPoint[];
  /** Accessible name, e.g. "Scans per day". */
  label: string;
  /** Draw the nested unique series (hidden on the basic analytics plan). */
  showUnique?: boolean;
  /** Plot height in px (default 220). */
  height?: number;
  /** Force a form; default = columns up to 92 points, area beyond. */
  form?: 'bars' | 'area';
  className?: string;
}

/** Columns stay readable (with gaps) up to about a quarter of a year. */
export const MAX_BAR_POINTS = 92;

const PAD_TOP = 22; // room for the peak label
const AXIS_H = 26; // x labels
const MIN_X_LABEL_SPACING = 72;

export function TimeSeries({
  data,
  label,
  showUnique = true,
  height = 220,
  form,
  className,
}: TimeSeriesProps) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const autoId = useId();
  const summaryId = `ts${autoId.replace(/:/g, '')}-summary`;

  const n = data.length;
  const mode: 'bars' | 'area' = form ?? (n > MAX_BAR_POINTS ? 'area' : 'bars');

  const stats = useMemo(() => {
    let peak = 0;
    let sum = 0;
    let sumUnique = 0;
    data.forEach((p, i) => {
      sum += p.total;
      sumUnique += p.unique;
      if (p.total > data[peak].total) peak = i;
    });
    return { peak, sum, sumUnique, max: n ? data[peak].total : 0 };
  }, [data, n]);

  const ticks = useMemo(() => niceTicks(stats.max, 4), [stats.max]);
  const yMax = ticks[ticks.length - 1];
  const yLabelW = Math.max(...ticks.map((t) => estimateLabelWidth(formatTick(t)))) + 10;

  const plotLeft = yLabelW;
  const plotWidth = Math.max(0, width - plotLeft - 2);
  const plotTop = PAD_TOP;
  const baseline = plotTop + height;
  const svgHeight = baseline + AXIS_H;
  const y = scaleLinear([0, yMax], [baseline, plotTop]);

  const band = bandLayout(n, plotWidth);
  const pointStep = n > 1 ? plotWidth / (n - 1) : 0;
  /** x (relative to the plot) of point i's anchor. */
  const anchorX = (i: number) => (mode === 'bars' ? band.center(i) : n > 1 ? i * pointStep : plotWidth / 2);

  const xLabels = pickLabelIndices(n, Math.max(2, Math.floor(plotWidth / MIN_X_LABEL_SPACING)));

  const describe = (p: TimeSeriesPoint) =>
    showUnique
      ? `${formatDayLong(p.day)}: ${pluralize(p.total, 'scan')}, ${formatNumber(p.unique)} unique`
      : `${formatDayLong(p.day)}: ${pluralize(p.total, 'scan')}`;

  const summary =
    n === 0
      ? 'No data.'
      : `${n} days from ${formatDayLong(data[0].day)} to ${formatDayLong(data[n - 1].day)}. ` +
        `${pluralize(stats.sum, 'scan')} in total${showUnique ? `, ${formatNumber(stats.sumUnique)} unique` : ''}. ` +
        (stats.max > 0
          ? `Busiest day: ${formatDayLong(data[stats.peak].day)} with ${pluralize(stats.max, 'scan')}. `
          : '') +
        'Use the left and right arrow keys to read each day.';

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!n || plotWidth <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - plotLeft;
    setKeyboard(false);
    setActive(mode === 'bars' ? nearestIndex(x, band.step, n) : nearestPointIndex(x, pointStep, n));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!n) return;
    const cur = active ?? n - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = Math.min(n - 1, cur + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, cur - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else if (e.key === 'PageUp') next = Math.max(0, cur - 7);
    else if (e.key === 'PageDown') next = Math.min(n - 1, cur + 7);
    else if (e.key === 'Escape') {
      setActive(null);
      return;
    }
    if (next !== null) {
      e.preventDefault();
      setKeyboard(true);
      setActive(next);
    }
  };

  const activePoint = active !== null && active < n ? data[active] : null;
  const activeX = active !== null ? plotLeft + anchorX(active) : 0;
  const tooltipAlign = activeX < 90 ? 'start' : activeX > width - 90 ? 'end' : 'center';

  const points = (key: 'total' | 'unique') =>
    data.map((p, i) => ({ x: plotLeft + anchorX(i), y: y(p[key]) }));

  const crisp = (v: number) => Math.round(v) + 0.5;

  return (
    <figure className={cn('m-0', className)}>
      <div
        ref={wrapRef}
        tabIndex={n ? 0 : -1}
        role="group"
        aria-roledescription="chart"
        aria-label={label}
        aria-describedby={summaryId}
        onKeyDown={onKeyDown}
        onFocus={() => {
          if (active === null && n) {
            setKeyboard(true);
            setActive(n - 1);
          }
        }}
        onBlur={() => {
          if (keyboard) setActive(null);
          setKeyboard(false);
        }}
        className="relative w-full rounded-control outline-offset-4"
        style={{ height: svgHeight }}
      >
        {width > 0 && n > 0 && (
          <svg
            width={width}
            height={svgHeight}
            aria-hidden="true"
            className="block touch-pan-y select-none overflow-visible"
            onPointerMove={onPointerMove}
            onPointerDown={onPointerMove}
            onPointerLeave={() => !keyboard && setActive(null)}
          >
            {/* gridlines + y ticks (hairline, recessive) */}
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={plotLeft}
                  x2={width}
                  y1={crisp(y(t))}
                  y2={crisp(y(t))}
                  style={{ stroke: t === 0 ? CHART_COLORS.axis : CHART_COLORS.grid }}
                  strokeWidth={1}
                />
                <text
                  x={plotLeft - 10}
                  y={y(t)}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className="font-mono text-[12px] tabular"
                  style={{ fill: CHART_COLORS.muted }}
                >
                  {formatTick(t)}
                </text>
              </g>
            ))}

            {/* hover column */}
            {mode === 'bars' && active !== null && (
              <rect
                x={plotLeft + active * band.step}
                y={plotTop}
                width={band.step}
                height={height}
                rx={4}
                style={{ fill: CHART_COLORS.hover }}
              />
            )}

            {mode === 'bars' ? (
              <g>
                {data.map((p, i) => {
                  const x = plotLeft + band.x(i);
                  const hTotal = baseline - y(p.total);
                  const hUnique = baseline - y(Math.min(p.unique, p.total));
                  return (
                    <g key={p.day}>
                      <path
                        d={roundedTopBarPath(x, baseline - hTotal, band.barWidth, hTotal)}
                        style={{ fill: CHART_COLORS.accent }}
                      />
                      {showUnique && hUnique > 0 && (
                        <path
                          d={roundedTopBarPath(x, baseline - hUnique, band.barWidth, hUnique)}
                          style={{ fill: CHART_COLORS.accentLight }}
                        />
                      )}
                    </g>
                  );
                })}
              </g>
            ) : (
              <g>
                <path d={areaPath(points('total'), baseline)} style={{ fill: CHART_COLORS.accentWash }} />
                <path
                  d={linePath(points('total'))}
                  fill="none"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  style={{ stroke: CHART_COLORS.accent }}
                />
                {showUnique && (
                  <path
                    d={linePath(points('unique'))}
                    fill="none"
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    style={{ stroke: CHART_COLORS.accentLight }}
                  />
                )}
                {activePoint && active !== null && (
                  <g>
                    <line
                      x1={crisp(activeX)}
                      x2={crisp(activeX)}
                      y1={plotTop}
                      y2={baseline}
                      strokeWidth={1}
                      style={{ stroke: CHART_COLORS.axis }}
                    />
                    {showUnique && (
                      <circle
                        cx={activeX}
                        cy={y(activePoint.unique)}
                        r={4}
                        strokeWidth={2}
                        style={{ fill: CHART_COLORS.accentLight, stroke: CHART_COLORS.surface }}
                      />
                    )}
                    <circle
                      cx={activeX}
                      cy={y(activePoint.total)}
                      r={4}
                      strokeWidth={2}
                      style={{ fill: CHART_COLORS.accent, stroke: CHART_COLORS.surface }}
                    />
                  </g>
                )}
              </g>
            )}

            {/* direct label on the extreme only (never a number on every bar) */}
            {stats.max > 0 && (
              <text
                x={Math.min(Math.max(plotLeft + anchorX(stats.peak), plotLeft + 14), width - 14)}
                y={y(stats.max) - 7}
                textAnchor="middle"
                className="text-[12px] font-semibold tabular"
                style={{ fill: CHART_COLORS.ink }}
              >
                {formatNumber(stats.max)}
              </text>
            )}

            {/* x labels */}
            {xLabels.map((i, k) => {
              const first = k === 0;
              const last = k === xLabels.length - 1 && xLabels.length > 1;
              return (
                <text
                  key={i}
                  x={first ? plotLeft : last ? width : plotLeft + anchorX(i)}
                  y={baseline + 18}
                  textAnchor={first ? 'start' : last ? 'end' : 'middle'}
                  className="font-mono text-[12px]"
                  style={{ fill: CHART_COLORS.muted }}
                >
                  {formatDayShort(data[i].day)}
                </text>
              );
            })}
          </svg>
        )}

        {activePoint && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 z-10 min-w-36 rounded-[10px] border border-line bg-surface px-3 py-2 text-[13px] shadow-pop"
            style={{
              left: activeX,
              transform:
                tooltipAlign === 'start'
                  ? 'translateX(-8px)'
                  : tooltipAlign === 'end'
                    ? 'translateX(calc(-100% + 8px))'
                    : 'translateX(-50%)',
            }}
          >
            <p className="text-xs text-muted">{formatDayLong(activePoint.day)}</p>
            <p className="mt-1 flex items-center gap-2 text-ink">
              <span
                aria-hidden="true"
                className="h-0.5 w-3 rounded-full"
                style={{ background: CHART_COLORS.accent }}
              />
              <strong className="tabular font-semibold">{formatNumber(activePoint.total)}</strong>
              <span className="text-muted">{activePoint.total === 1 ? 'scan' : 'scans'}</span>
            </p>
            {showUnique && (
              <p className="mt-0.5 flex items-center gap-2 text-ink">
                <span
                  aria-hidden="true"
                  className="h-0.5 w-3 rounded-full"
                  style={{ background: CHART_COLORS.accentLight }}
                />
                <strong className="tabular font-semibold">{formatNumber(activePoint.unique)}</strong>
                <span className="text-muted">unique</span>
              </p>
            )}
          </div>
        )}
      </div>

      <p id={summaryId} className="sr-only">
        {summary}
      </p>
      <p className="sr-only" aria-live="polite">
        {keyboard && activePoint ? describe(activePoint) : ''}
      </p>

      {n > 0 && (
        <details className="group mt-3">
          <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1 text-sm font-medium text-body hover:text-ink sm:min-h-0">
            Show as table
          </summary>
          <div className="mt-2 max-h-72 overflow-auto rounded-control border border-line">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{label}</caption>
              <thead className="sticky top-0 bg-paper-2 text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Day
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    Scans
                  </th>
                  {showUnique && (
                    <th scope="col" className="px-3 py-2 text-right font-semibold">
                      Unique
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.map((p) => (
                  <tr key={p.day} className="border-t border-line">
                    <th scope="row" className="px-3 py-1.5 font-normal text-body">
                      {formatDayLong(p.day)}
                    </th>
                    <td className="tabular px-3 py-1.5 text-right text-ink">{formatNumber(p.total)}</td>
                    {showUnique && (
                      <td className="tabular px-3 py-1.5 text-right text-ink">{formatNumber(p.unique)}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </figure>
  );
}

/** Legend for the two series (a swatch per series; text stays in ink). */
export function TimeSeriesLegend({ showUnique = true }: { showUnique?: boolean }) {
  if (!showUnique) return null;
  return (
    <ul className="m-0 flex list-none items-center gap-4 p-0 text-sm text-body" aria-label="Legend">
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-3 w-3 rounded-[3px]"
          style={{ background: CHART_COLORS.accent }}
        />
        Total scans
      </li>
      <li className="flex items-center gap-1.5">
        <span
          aria-hidden="true"
          className="h-3 w-3 rounded-[3px]"
          style={{ background: CHART_COLORS.accentLight }}
        />
        Unique scanners
      </li>
    </ul>
  );
}
