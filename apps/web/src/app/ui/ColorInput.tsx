/**
 * Colour picker: native swatch + hex text input (validated, normalised to #RRGGBB on blur).
 *
 *   <Field label="Code colour"><ColorInput value={fg} onChange={setFg} /></Field>
 */
import { normalizeHex } from '@qrforge/shared';
import { useEffect, useState } from 'react';
import { cn } from './cn';
import { useFieldControl, useFieldContext } from './Field';
import { controlClasses } from './Input';

export interface ColorInputProps {
  value: string;
  onChange: (hex: string) => void;
  /** Accessible name for the swatch (defaults to "Pick colour"). */
  swatchLabel?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

export function ColorInput({
  value,
  onChange,
  swatchLabel = 'Pick colour',
  disabled,
  id,
  className,
}: ColorInputProps) {
  const [text, setText] = useState(value);
  const ctx = useFieldContext();
  useEffect(() => setText(value), [value]);
  const valid = normalizeHex(text) !== null;
  const a11y = useFieldControl({ id, invalid: !valid || undefined });

  const commit = (raw: string) => {
    const hex = normalizeHex(raw);
    if (hex) {
      setText(hex);
      if (hex !== value) onChange(hex);
    }
  };

  return (
    <div className={cn('flex items-center gap-2', className)}>
      <span className="relative inline-flex h-11 w-11 shrink-0 overflow-hidden rounded-control border border-line-2">
        <span
          aria-hidden="true"
          className="absolute inset-0"
          style={{ background: normalizeHex(value) ?? '#000000' }}
        />
        <input
          type="color"
          aria-label={ctx ? `${swatchLabel}` : swatchLabel}
          value={normalizeHex(value)?.toLowerCase() ?? '#000000'}
          disabled={disabled}
          onChange={(e) => {
            const hex = e.target.value.toUpperCase();
            setText(hex);
            onChange(hex);
          }}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
      </span>
      <input
        type="text"
        inputMode="text"
        autoComplete="off"
        spellCheck={false}
        maxLength={7}
        disabled={disabled}
        {...a11y}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const hex = normalizeHex(e.target.value);
          if (hex && e.target.value.replace('#', '').length === 6) onChange(hex);
        }}
        onBlur={() => (valid ? commit(text) : setText(value))}
        className={cn(controlClasses, 'h-11 w-[7.5rem] px-3 font-mono text-sm uppercase')}
      />
    </div>
  );
}
