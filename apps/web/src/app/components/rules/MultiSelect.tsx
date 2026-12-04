/**
 * Searchable multi-select (combobox + multi-selectable listbox) used for countries and languages.
 * Keyboard: type to filter, ↑/↓ to move, Enter to toggle, Esc to close, Backspace on an empty box removes the last
 * choice. Selected values show as removable chips above the input.
 */
import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Field, Icon, cn, useClickOutside, useFieldControl } from '../../ui';
import type { NamedOption } from './regions';

export interface MultiSelectProps {
  label: string;
  options: NamedOption[];
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  /** Noun for screen-reader messages, e.g. "country". */
  itemNoun?: string;
}

export function MultiSelect({
  label,
  options,
  value,
  onChange,
  placeholder = 'Search',
  error,
  hint,
  disabled,
  itemNoun = 'item',
}: MultiSelectProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = `ms${useId().replace(/:/g, '')}`;
  const byCode = useMemo(() => new Map(options.map((o) => [o.code, o])), [options]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.name.toLowerCase().includes(q) || o.code.toLowerCase() === q);
  }, [options, query]);

  useClickOutside([wrapperRef], () => setOpen(false), open);

  const toggle = (code: string) => {
    onChange(value.includes(code) ? value.filter((v) => v !== code) : [...value, code]);
  };

  const scrollIntoView = (index: number) => {
    const el = listRef.current?.children[index] as HTMLElement | undefined;
    el?.scrollIntoView?.({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const next =
        e.key === 'ArrowDown' ? Math.min(filtered.length - 1, active + 1) : Math.max(0, active - 1);
      setActive(next);
      scrollIntoView(next);
    } else if (e.key === 'Enter') {
      if (open && filtered[active]) {
        e.preventDefault();
        toggle(filtered[active].code);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    } else if (e.key === 'Backspace' && !query && value.length) {
      onChange(value.slice(0, -1));
    }
  };

  const activeId = open && filtered[active] ? `${baseId}-opt-${filtered[active].code}` : undefined;

  return (
    <div ref={wrapperRef} className="relative">
      <Field label={label} error={error} hint={hint}>
        <div
          className={cn(
            'flex min-h-11 w-full flex-wrap items-center gap-1.5 rounded-control border bg-surface px-2 py-1.5',
            'focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-accent',
            error ? 'border-danger' : 'border-line-2',
            disabled && 'bg-paper-2',
          )}
        >
          {value.map((code) => (
            <span
              key={code}
              className="inline-flex items-center gap-1 rounded-full bg-sand py-0.5 pl-2.5 pr-1 text-[13px] text-ink"
            >
              {byCode.get(code)?.name ?? code}
              <button
                type="button"
                onClick={() => toggle(code)}
                disabled={disabled}
                aria-label={`Remove ${byCode.get(code)?.name ?? code}`}
                className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-line hover:text-ink"
              >
                <Icon name="x" size={14} />
              </button>
            </span>
          ))}
          <MultiSelectInput
            listId={`${baseId}-list`}
            open={open}
            activeId={activeId}
            query={query}
            disabled={disabled}
            placeholder={value.length ? 'Add more' : placeholder}
            onQuery={(q) => {
              setQuery(q);
              setActive(0);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
          />
        </div>
      </Field>
      <span className="sr-only" aria-live="polite">
        {value.length} {itemNoun}
        {value.length === 1 ? '' : 's'} selected
      </span>
      {open && !disabled && (
        <ul
          ref={listRef}
          id={`${baseId}-list`}
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
          className="absolute left-0 right-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-card border border-line bg-surface p-1 shadow-pop scrollbar-thin"
        >
          {filtered.length === 0 && <li className="px-3 py-2 text-sm text-muted">No matches</li>}
          {filtered.map((o, i) => {
            const checked = value.includes(o.code);
            return (
              <li
                key={o.code}
                id={`${baseId}-opt-${o.code}`}
                role="option"
                aria-selected={checked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggle(o.code)}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[15px] text-ink',
                  i === active && 'bg-paper',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                    checked ? 'border-accent bg-accent text-white' : 'border-line-2 text-transparent',
                  )}
                >
                  <Icon name="check" size={14} strokeWidth={2.6} />
                </span>
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                <span className="font-mono text-xs text-muted">{o.code}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The text box inside the chip area; picks up id/aria wiring from the surrounding Field. */
function MultiSelectInput({
  listId,
  open,
  activeId,
  query,
  disabled,
  placeholder,
  onQuery,
  onFocus,
  onKeyDown,
}: {
  listId: string;
  open: boolean;
  activeId?: string;
  query: string;
  disabled?: boolean;
  placeholder: string;
  onQuery: (q: string) => void;
  onFocus: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const a11y = useFieldA11y();
  return (
    <input
      {...a11y}
      type="text"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={activeId}
      autoComplete="off"
      value={query}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(e) => onQuery(e.target.value)}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      className="h-8 min-w-[8rem] flex-1 border-0 bg-transparent px-1.5 text-[15px] text-ink outline-none placeholder:text-muted/70 focus-visible:outline-none"
    />
  );
}

/** id / aria-describedby / aria-invalid from the surrounding <Field>. */
function useFieldA11y() {
  return useFieldControl<{
    id?: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean | 'true' | 'false' | 'grammar' | 'spelling';
    required?: boolean;
  }>({});
}
