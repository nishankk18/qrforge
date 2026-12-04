/**
 * Accessible tabs (roving tabindex, ←/→/Home/End).
 *
 *   <Tabs label="Code settings" value={tab} onChange={setTab} items={[
 *     { id: 'content', label: 'Content', panel: <ContentForm/> },
 *     { id: 'design', label: 'Design', panel: <DesignForm/> },
 *   ]} />
 *
 * Without `panel`s only the tab list renders; wrap your content in <TabPanel tabsId=… id=…> to keep aria wiring.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from './cn';

export interface TabItem<T extends string = string> {
  id: T;
  label: ReactNode;
  /** Count / badge after the label. */
  badge?: ReactNode;
  disabled?: boolean;
  panel?: ReactNode;
}

export interface TabsProps<T extends string = string> {
  items: TabItem<T>[];
  /** Controlled value (use with onChange). */
  value?: T;
  defaultValue?: T;
  onChange?: (id: T) => void;
  /** aria-label of the tab list. */
  label: string;
  variant?: 'underline' | 'pills';
  /** Stable id prefix (needed to associate external <TabPanel>s). */
  id?: string;
  className?: string;
}

export function tabDomIds(prefix: string, tab: string) {
  return { tab: `${prefix}-tab-${tab}`, panel: `${prefix}-panel-${tab}` };
}

export function Tabs<T extends string = string>({
  items,
  value,
  defaultValue,
  onChange,
  label,
  variant = 'underline',
  id,
  className,
}: TabsProps<T>) {
  const autoId = useId();
  const prefix = id ?? `tabs${autoId.replace(/:/g, '')}`;
  const [inner, setInner] = useState<T | undefined>(defaultValue ?? items[0]?.id);
  const active = value ?? inner;
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const select = (tab: T) => {
    if (value === undefined) setInner(tab);
    onChange?.(tab);
  };

  const enabled = items.filter((i) => !i.disabled);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = enabled.findIndex((i) => i.id === active);
    let next: TabItem<T> | undefined;
    if (e.key === 'ArrowRight') next = enabled[(idx + 1) % enabled.length];
    else if (e.key === 'ArrowLeft') next = enabled[(idx - 1 + enabled.length) % enabled.length];
    else if (e.key === 'Home') next = enabled[0];
    else if (e.key === 'End') next = enabled[enabled.length - 1];
    if (next) {
      e.preventDefault();
      select(next.id);
      refs.current[next.id]?.focus();
    }
  };

  const activeItem = items.find((i) => i.id === active);
  return (
    <div className={className}>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className={cn(
          'flex max-w-full gap-1 overflow-x-auto scrollbar-thin',
          variant === 'underline' ? 'border-b border-line' : 'rounded-control bg-sand p-1',
        )}
      >
        {items.map((item) => {
          const selected = item.id === active;
          const ids = tabDomIds(prefix, item.id);
          return (
            <button
              key={item.id}
              ref={(el) => {
                refs.current[item.id] = el;
              }}
              id={ids.tab}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={ids.panel}
              tabIndex={selected ? 0 : -1}
              disabled={item.disabled}
              onClick={() => select(item.id)}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap px-3.5 text-[15px] font-medium transition-colors disabled:opacity-50',
                variant === 'underline'
                  ? cn(
                      '-mb-px border-b-2',
                      selected ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink',
                    )
                  : cn(
                      'rounded-[8px]',
                      selected ? 'bg-surface text-ink shadow-card' : 'text-body hover:text-ink',
                    ),
              )}
            >
              {item.label}
              {item.badge !== undefined && item.badge !== null && (
                <span className="rounded-full bg-sand px-2 py-0.5 text-xs font-semibold text-body">
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {activeItem?.panel !== undefined && active && (
        <TabPanel tabsId={prefix} id={active} className="pt-5">
          {activeItem.panel}
        </TabPanel>
      )}
    </div>
  );
}

export function TabPanel({
  tabsId,
  id,
  children,
  className,
}: {
  tabsId: string;
  id: string;
  children: ReactNode;
  className?: string;
}) {
  const ids = tabDomIds(tabsId, id);
  // The panel is a keyboard stop (APG tabs pattern), so it keeps the global :focus-visible ring (WCAG 2.4.7).
  // Pointer clicks don't match :focus-visible, so mouse users don't see it.
  return (
    <div
      role="tabpanel"
      id={ids.panel}
      aria-labelledby={ids.tab}
      tabIndex={0}
      className={cn('rounded-[4px]', className)}
    >
      {children}
    </div>
  );
}
