/**
 * Dropdown menu (button + role="menu", ↑/↓/Home/End, Esc returns focus, click-outside closes).
 *
 *   <Menu label="Code actions" items={[
 *     { label: 'Duplicate', icon: 'copy', onSelect: duplicate },
 *     { label: 'Open analytics', icon: 'chart', to: `/analytics?codeId=${id}` },
 *     { label: 'Move to trash', icon: 'trash', danger: true, onSelect: trash, separatorBefore: true },
 *   ]} />
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { cn } from './cn';
import { useClickOutside } from './hooks';
import { Icon, type IconName } from './Icon';

export interface MenuItem {
  label: ReactNode;
  icon?: IconName;
  onSelect?: () => void;
  /** In-app route (react-router). */
  to?: string;
  /** External link (opens in a new tab). */
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  /** Checkmark (for single-choice menus such as the org switcher). */
  checked?: boolean;
  description?: ReactNode;
}

export interface MenuTriggerProps {
  id: string;
  'aria-haspopup': 'menu';
  'aria-expanded': boolean;
  'aria-controls': string;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  ref: (el: HTMLButtonElement | null) => void;
}

export interface MenuProps {
  items: MenuItem[];
  /** Accessible name of the default trigger. */
  label: string;
  /** Default trigger icon (icon-only button). */
  icon?: IconName;
  /** Custom trigger: spread the props onto a <button>. */
  renderTrigger?: (props: MenuTriggerProps, open: boolean) => ReactNode;
  align?: 'start' | 'end';
  /** Open upwards (e.g. user menu at the bottom of the nav). */
  side?: 'bottom' | 'top';
  className?: string;
  menuClassName?: string;
}

export function Menu({
  items,
  label,
  icon = 'more',
  renderTrigger,
  align = 'end',
  side = 'bottom',
  className,
  menuClassName,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const navigate = useNavigate();
  const autoId = useId();
  const baseId = `menu${autoId.replace(/:/g, '')}`;

  const enabledIdx = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);

  const close = (focusTrigger = true) => {
    setOpen(false);
    setActiveIndex(-1);
    if (focusTrigger) triggerRef.current?.focus();
  };
  useClickOutside([wrapperRef], () => close(false), open);

  useEffect(() => {
    if (open && activeIndex >= 0) itemRefs.current[activeIndex]?.focus();
  }, [open, activeIndex]);

  const openWith = (index: number) => {
    setOpen(true);
    setActiveIndex(index);
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openWith(enabledIdx[0] ?? -1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openWith(enabledIdx[enabledIdx.length - 1] ?? -1);
    }
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const pos = enabledIdx.indexOf(activeIndex);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(enabledIdx[(pos + 1) % enabledIdx.length]);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(enabledIdx[(pos - 1 + enabledIdx.length) % enabledIdx.length]);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(enabledIdx[0]);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIndex(enabledIdx[enabledIdx.length - 1]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  const choose = (item: MenuItem) => {
    if (item.disabled) return;
    close();
    if (item.to) navigate(item.to);
    else if (item.href) window.open(item.href, '_blank', 'noopener,noreferrer');
    item.onSelect?.();
  };

  const triggerProps: MenuTriggerProps = {
    id: `${baseId}-trigger`,
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': `${baseId}-list`,
    onClick: () => (open ? close(false) : openWith(-1)),
    onKeyDown: onTriggerKeyDown,
    ref: (el) => {
      triggerRef.current = el;
    },
  };

  return (
    <div ref={wrapperRef} className={cn('relative inline-flex', className)}>
      {renderTrigger ? (
        renderTrigger(triggerProps, open)
      ) : (
        <button
          type="button"
          {...triggerProps}
          aria-label={label}
          title={label}
          className="inline-flex h-11 w-11 items-center justify-center rounded-control text-body transition-colors hover:bg-sand hover:text-ink sm:h-9 sm:w-9"
        >
          <Icon name={icon} size={20} />
        </button>
      )}
      {open && (
        <div
          id={`${baseId}-list`}
          role="menu"
          aria-labelledby={`${baseId}-trigger`}
          onKeyDown={onMenuKeyDown}
          className={cn(
            'absolute z-40 min-w-[13rem] animate-pop-in rounded-card border border-line bg-surface p-1.5 shadow-pop',
            align === 'end' ? 'right-0' : 'left-0',
            side === 'bottom' ? 'top-full mt-1.5' : 'bottom-full mb-1.5',
            menuClassName,
          )}
        >
          {items.map((item, i) => (
            <div key={i}>
              {item.separatorBefore && <div role="separator" className="my-1.5 h-px bg-line" />}
              <button
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role={item.checked !== undefined ? 'menuitemradio' : 'menuitem'}
                aria-checked={item.checked}
                aria-disabled={item.disabled || undefined}
                tabIndex={i === activeIndex ? 0 : -1}
                onClick={() => choose(item)}
                onMouseEnter={() => !item.disabled && setActiveIndex(i)}
                className={cn(
                  'flex min-h-10 w-full items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left text-[15px] outline-none',
                  item.danger ? 'text-danger' : 'text-ink',
                  item.disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-paper focus-visible:bg-paper',
                  i === activeIndex && !item.disabled && 'bg-paper',
                )}
              >
                {item.icon && (
                  <Icon name={item.icon} size={18} className={item.danger ? 'text-danger' : 'text-body'} />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{item.label}</span>
                  {item.description && (
                    <span className="truncate text-[13px] text-muted">{item.description}</span>
                  )}
                </span>
                {item.checked && <Icon name="check" size={18} className="text-accent" />}
                {item.href && <Icon name="external" size={16} className="text-muted" />}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
