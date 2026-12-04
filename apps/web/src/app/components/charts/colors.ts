/**
 * Chart colours, all derived from the design tokens in src/styles/global.css (never hard-coded hexes).
 * Used through `style={{ fill: … }}` because CSS variables and color-mix() are reliable in style, not in
 * SVG presentation attributes.
 *
 * - Single series → the accent green.
 * - Second, nested series (unique scanners) → a lighter step of the same hue.
 * - Magnitude (heat strips) → one hue, light → dark.
 */
import { HEAT_STEPS } from './scale';

export const CHART_COLORS = {
  accent: 'var(--color-accent)',
  /** Lighter step of the accent for the nested "unique" series (matches the mockup's #9CCBB4). */
  accentLight: 'color-mix(in srgb, var(--color-accent) 42%, var(--color-surface))',
  /** ~10 % wash under area lines. */
  accentWash: 'color-mix(in srgb, var(--color-accent) 10%, transparent)',
  grid: 'var(--color-line)',
  axis: 'var(--color-line-2)',
  track: 'var(--color-sand)',
  hover: 'color-mix(in srgb, var(--color-sand) 70%, transparent)',
  surface: 'var(--color-surface)',
  ink: 'var(--color-ink)',
  muted: 'var(--color-muted)',
} as const;

/** Sequential steps for heat cells: index 0 = no scans, 1…HEAT_STEPS = light → dark accent. */
export const HEAT_COLORS: string[] = [
  'var(--color-paper-2)',
  ...Array.from({ length: HEAT_STEPS }, (_, i) => {
    const pct = Math.round(18 + (i * (100 - 18)) / (HEAT_STEPS - 1));
    return `color-mix(in srgb, var(--color-accent) ${pct}%, var(--color-surface))`;
  }),
];
