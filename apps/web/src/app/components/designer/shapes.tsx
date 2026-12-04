/**
 * Visual radio groups for the designer (dot style, eye frame, eye dot, frame style) with small hand-drawn previews.
 * Built on native radio inputs, so arrow keys move between options and screen readers announce the group.
 */
import type { DotStyle, EyeDotStyle, EyeFrameStyle, FrameStyle } from '@qrforge/shared';
import { useId, type ReactNode } from 'react';
import { cn } from '../../ui';

export interface VisualOption<V extends string> {
  value: V;
  label: string;
  preview: ReactNode;
  disabled?: boolean;
}

export function VisualRadioGroup<V extends string>({
  legend,
  value,
  onChange,
  options,
  columns = 5,
  disabled,
}: {
  legend: string;
  value: V;
  onChange: (value: V) => void;
  options: VisualOption<V>[];
  columns?: 3 | 4 | 5;
  disabled?: boolean;
}) {
  const autoId = useId();
  const name = `vr${autoId.replace(/:/g, '')}`;
  const cols = { 3: 'grid-cols-3', 4: 'grid-cols-4', 5: 'grid-cols-3 sm:grid-cols-5' }[columns];
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0" disabled={disabled}>
      <legend className="mb-2.5 p-0 text-sm font-semibold text-ink">{legend}</legend>
      <div className={cn('grid gap-2', cols)}>
        {options.map((o) => {
          const checked = o.value === value;
          return (
            <label
              key={o.value}
              className={cn(
                'flex min-h-11 cursor-pointer flex-col items-center gap-1.5 rounded-control border bg-surface px-1.5 py-2 text-center transition-colors',
                checked ? 'border-ink ring-1 ring-ink' : 'border-line-2 hover:border-ink/40',
                'has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent',
                (o.disabled || disabled) && 'cursor-not-allowed opacity-50',
              )}
            >
              <input
                type="radio"
                name={name}
                value={o.value}
                checked={checked}
                disabled={o.disabled}
                onChange={() => onChange(o.value)}
                className="sr-only"
              />
              <span aria-hidden="true" className={checked ? 'text-ink' : 'text-body'}>
                {o.preview}
              </span>
              <span className={cn('text-[12px] leading-tight', checked ? 'font-semibold text-ink' : 'text-body')}>
                {o.label}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// ───────────────────────── previews ─────────────────────────

const PATTERN = [
  [1, 1, 0],
  [1, 0, 1],
  [0, 1, 1],
];

/** 3×3 module sample in the given dot style. */
export function DotPreview({ style }: { style: DotStyle }) {
  const cell = 12;
  const gap = 2;
  const shapes: ReactNode[] = [];
  PATTERN.forEach((row, r) =>
    row.forEach((on, c) => {
      if (!on) return;
      const x = c * (cell + gap) + 2;
      const y = r * (cell + gap) + 2;
      const key = `${r}-${c}`;
      if (style === 'dots') shapes.push(<circle key={key} cx={x + cell / 2} cy={y + cell / 2} r={cell / 2} />);
      else if (style === 'classy')
        shapes.push(
          <path
            key={key}
            d={`M${x + 5} ${y}h${cell - 5}v${cell - 5}a5 5 0 0 1 -5 5h-${cell - 5}v-${cell - 5}a5 5 0 0 1 5 -5z`}
          />,
        );
      else {
        const rx = style === 'square' ? 0 : style === 'rounded' ? 3 : 6;
        shapes.push(<rect key={key} x={x} y={y} width={cell} height={cell} rx={rx} />);
      }
    }),
  );
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="currentColor">
      {shapes}
    </svg>
  );
}

function ringPath(style: EyeFrameStyle): ReactNode {
  // 7×7 ring drawn as outer shape minus inner (even-odd), 4 px per module, offset 4.
  if (style === 'circle')
    return <path fillRule="evenodd" d="M22 4a18 18 0 1 1 0 36a18 18 0 1 1 0-36zM22 9a13 13 0 1 0 0 26a13 13 0 1 0 0-26z" />;
  const r = style === 'rounded' ? 8 : 0;
  const ri = style === 'rounded' ? 4 : 0;
  return (
    <path
      fillRule="evenodd"
      d={`M${4 + r} 4h${36 - 2 * r}${r ? `a${r} ${r} 0 0 1 ${r} ${r}` : ''}v${36 - 2 * r}${r ? `a${r} ${r} 0 0 1 -${r} ${r}` : ''}h-${36 - 2 * r}${r ? `a${r} ${r} 0 0 1 -${r} -${r}` : ''}v-${36 - 2 * r}${r ? `a${r} ${r} 0 0 1 ${r} -${r}` : ''}z
         M${9 + ri} 9h${26 - 2 * ri}${ri ? `a${ri} ${ri} 0 0 1 ${ri} ${ri}` : ''}v${26 - 2 * ri}${ri ? `a${ri} ${ri} 0 0 1 -${ri} ${ri}` : ''}h-${26 - 2 * ri}${ri ? `a${ri} ${ri} 0 0 1 -${ri} -${ri}` : ''}v-${26 - 2 * ri}${ri ? `a${ri} ${ri} 0 0 1 ${ri} -${ri}` : ''}z`}
    />
  );
}

function eyeDot(style: EyeDotStyle): ReactNode {
  if (style === 'circle') return <circle cx="22" cy="22" r="7.5" />;
  return <rect x="14.5" y="14.5" width="15" height="15" rx={style === 'rounded' ? 4 : 0} />;
}

export function EyeFramePreview({ style }: { style: EyeFrameStyle }) {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="currentColor">
      {ringPath(style)}
      {eyeDot('square')}
    </svg>
  );
}

export function EyeDotPreview({ style }: { style: EyeDotStyle }) {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="currentColor">
      <g opacity="0.35">{ringPath('square')}</g>
      {eyeDot(style)}
    </svg>
  );
}

/** Tiny QR glyph used inside the frame previews. */
function Glyph({ x, y, size }: { x: number; y: number; size: number }) {
  const m = size / 7;
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        fillRule="evenodd"
        d={`M0 0h${3 * m}v${3 * m}h-${3 * m}zM${4 * m} 0h${3 * m}v${3 * m}h-${3 * m}zM0 ${4 * m}h${3 * m}v${3 * m}h-${3 * m}zM${4 * m} ${4 * m}h${m}v${m}h-${m}zM${6 * m} ${6 * m}h${m}v${m}h-${m}zM${5 * m} ${5 * m}h${m}v${m}h-${m}z`}
      />
    </g>
  );
}

export function FramePreview({ style }: { style: FrameStyle }) {
  return (
    <svg width="44" height="52" viewBox="0 0 44 52" fill="currentColor">
      {style === 'none' && <Glyph x={8} y={12} size={28} />}
      {style === 'caption' && (
        <>
          <rect x="4" y="2" width="36" height="48" rx="6" />
          <rect x="8" y="6" width="28" height="28" rx="2" fill="#fff" />
          <Glyph x={11} y={9} size={22} />
          <rect x="11" y="39" width="22" height="4" rx="2" fill="#fff" />
        </>
      )}
      {style === 'card' && (
        <>
          <rect x="5" y="3" width="34" height="46" rx="6" fill="none" stroke="currentColor" strokeWidth="3" />
          <Glyph x={11} y={9} size={22} />
          <rect x="12" y="38" width="20" height="4" rx="2" />
        </>
      )}
      {style === 'badge' && (
        <>
          <Glyph x={9} y={4} size={26} />
          <rect x="6" y="36" width="32" height="12" rx="6" />
          <rect x="13" y="40.5" width="18" height="3" rx="1.5" fill="#fff" />
        </>
      )}
    </svg>
  );
}
