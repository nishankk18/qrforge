/**
 * Tiny trend line for stat tiles: muted line, accent end dot. Decorative unless `label` is given
 * (then it is exposed as an image with that description).
 */
import { useMemo } from 'react';
import { cn } from '../../ui';
import { CHART_COLORS } from './colors';
import { areaPath, linePath, scaleLinear } from './scale';
import { useElementWidth } from './useElementWidth';

export interface SparklineProps {
  values: readonly number[];
  /** Height in px (default 32). Width follows the container. */
  height?: number;
  /** Accessible description; omit for a decorative sparkline. */
  label?: string;
  className?: string;
}

export function Sparkline({ values, height = 32, label, className }: SparklineProps) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const geometry = useMemo(() => {
    const n = values.length;
    if (n < 2 || width <= 0) return null;
    const pad = 4; // room for the end dot
    const max = Math.max(1, ...values);
    const x = scaleLinear([0, n - 1], [pad, width - pad]);
    const y = scaleLinear([0, max], [height - pad, pad]);
    const points = values.map((v, i) => ({ x: x(i), y: y(v) }));
    return { points, baseline: height - pad, end: points[n - 1] };
  }, [values, width, height]);

  return (
    <div ref={ref} className={cn('w-full', className)} style={{ height }}>
      {geometry && (
        <svg
          width={width}
          height={height}
          role={label ? 'img' : undefined}
          aria-label={label}
          aria-hidden={label ? undefined : true}
          className="block overflow-visible"
        >
          <path d={areaPath(geometry.points, geometry.baseline)} style={{ fill: CHART_COLORS.accentWash }} />
          <path
            d={linePath(geometry.points)}
            fill="none"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ stroke: CHART_COLORS.accentLight }}
          />
          <circle
            cx={geometry.end.x}
            cy={geometry.end.y}
            r={3.5}
            strokeWidth={2}
            style={{ fill: CHART_COLORS.accent, stroke: CHART_COLORS.surface }}
          />
        </svg>
      )}
    </div>
  );
}
