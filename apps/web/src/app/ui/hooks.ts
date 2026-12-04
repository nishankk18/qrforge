/** Small UI hooks shared by pages. */
import { BRAND } from '@qrforge/shared';
import { useEffect, useRef, useState, type RefObject } from 'react';

/** Sets `document.title` to "<title> · QRForge" while mounted. */
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    const prev = document.title;
    document.title = title ? `${title} · ${BRAND.name}` : BRAND.name;
    return () => {
      document.title = prev;
    };
  }, [title]);
}

/** Debounced copy of `value` (search inputs). */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return debounced;
}

/** Tracks a CSS media query, e.g. useMediaQuery('(min-width: 900px)'). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' && 'matchMedia' in window ? window.matchMedia(query).matches : false,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Calls `handler` on pointer-down outside every given element. */
export function useClickOutside(
  refs: RefObject<HTMLElement | null>[],
  handler: () => void,
  enabled = true,
): void {
  const saved = useRef(handler);
  saved.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (refs.every((r) => !r.current || !r.current.contains(target))) saved.current();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}

const FOCUSABLE =
  'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** Focusable descendants in DOM order (visible ones only). */
export function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      !el.hasAttribute('inert') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      el.getClientRects().length > 0,
  );
}

/**
 * Active focus traps, innermost last. Only the top-most trap handles Tab, so a dialog opened on top of another
 * dialog (confirm, upgrade prompt after a 402, …) or on top of the mobile drawer keeps normal Tab order.
 */
const trapStack: HTMLElement[] = [];

/** True when `el` belongs to the top-most active focus trap (or no trap is active). */
export function isTopmostTrap(el: HTMLElement | null): boolean {
  return trapStack.length === 0 || trapStack[trapStack.length - 1] === el;
}

/**
 * Traps Tab focus inside `ref` while `active`, focuses the first focusable (or `initialFocus`) on activation,
 * and restores focus to the previously focused element on deactivation. Nested traps stack correctly.
 */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  initialFocus?: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) return;
    const root = ref.current;
    if (!root) return;
    trapStack.push(root);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const first = initialFocus?.current ?? getFocusable(root)[0] ?? root;
    // defer so the element is painted (animations/portals)
    const raf = requestAnimationFrame(() => first.focus({ preventScroll: true }));

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !isTopmostTrap(root)) return;
      const items = getFocusable(root);
      if (items.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === firstEl || !root.contains(current))) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (current === lastEl || !root.contains(current))) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKeyDown);
      const idx = trapStack.lastIndexOf(root);
      if (idx >= 0) trapStack.splice(idx, 1);
      if (previouslyFocused && document.contains(previouslyFocused))
        previouslyFocused.focus({ preventScroll: true });
    };
  }, [active, ref, initialFocus]);
}

let scrollLocks = 0;
let overflowBeforeLock = '';
/** Prevents body scrolling while `locked` (nesting-safe, in any unlock order). */
export function useScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    if (scrollLocks === 0) overflowBeforeLock = document.body.style.overflow;
    scrollLocks++;
    document.body.style.overflow = 'hidden';
    return () => {
      scrollLocks = Math.max(0, scrollLocks - 1);
      if (scrollLocks === 0) document.body.style.overflow = overflowBeforeLock;
    };
  }, [locked]);
}
