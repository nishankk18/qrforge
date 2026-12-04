/**
 * Warns before leaving a page with unsaved edits (code detail page, new-code wizard).
 *
 * Covered ways of leaving:
 * - any route change inside the app — links, `navigate()`, and the browser Back/Forward buttons — through
 *   react-router's `useBlocker` (the app runs a data router, see main.tsx). Only pathname changes count, so tab
 *   switches that only touch `?tab=` never ask;
 * - clicking a link that leaves the SPA (help pages, other sites) → a capture-phase click listener asks with the
 *   app's confirm dialog, then continues if the user agrees;
 * - closing / reloading the tab → the browser's native `beforeunload` prompt.
 * Programmatic navigations the page triggers itself should `await confirmLeave()` first; a "yes" lets the next
 * navigation through without asking twice.
 *
 * Outside a data router (unit tests render pages in a <MemoryRouter>) the route blocker is skipped; the rest works.
 */
import { useCallback, useContext, useEffect, useRef, type RefObject } from 'react';
import { UNSAFE_DataRouterContext, useBlocker, useNavigate, type BlockerFunction } from 'react-router';
import { useConfirm } from '../../ui';

const BASENAME = '/app';
/** After a confirmed "leave", navigations within this window are let through without asking again. */
const BYPASS_MS = 10_000;

/**
 * Whether a route change must ask first: only while there are unsaved edits, not right after the user already
 * confirmed leaving, and only when the page (pathname) changes — `?tab=` switches stay silent.
 */
export function shouldBlockLeave(p: {
  dirty: boolean;
  now: number;
  bypassUntil: number;
  currentPathname: string;
  nextPathname: string;
}): boolean {
  return p.dirty && p.now >= p.bypassUntil && p.currentPathname !== p.nextPathname;
}

export interface LeaveGuardCopy {
  title?: string;
  message?: string;
  confirmLabel?: string;
}

const DEFAULT_COPY: Required<LeaveGuardCopy> = {
  title: 'Leave without saving?',
  message: 'You have changes that are not saved yet. If you leave now they will be lost.',
  confirmLabel: 'Leave page',
};

export function useUnsavedChangesGuard(
  dirty: boolean,
  copy: LeaveGuardCopy = {},
): { confirmLeave: () => Promise<boolean> } {
  const confirm = useConfirm();
  const navigate = useNavigate();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const bypassUntilRef = useRef(0);
  const copyRef = useRef(copy);
  copyRef.current = copy;

  /** Asks (never skips); true = leave. */
  const ask = useCallback(
    () =>
      confirm({
        title: copyRef.current.title ?? DEFAULT_COPY.title,
        message: copyRef.current.message ?? DEFAULT_COPY.message,
        confirmLabel: copyRef.current.confirmLabel ?? DEFAULT_COPY.confirmLabel,
        cancelLabel: 'Keep editing',
        tone: 'danger',
      }),
    [confirm],
  );

  const confirmLeave = useCallback(async () => {
    if (!dirtyRef.current) return true;
    const ok = await ask();
    if (ok) bypassUntilRef.current = Date.now() + BYPASS_MS;
    return ok;
  }, [ask]);

  // Route changes (links, navigate(), Back/Forward). Whether a data router is present never changes while the
  // component is mounted, so calling the blocker hook conditionally keeps the hook order stable.
  const inDataRouter = useContext(UNSAFE_DataRouterContext) != null;
  if (inDataRouter) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useRouteBlocker(dirtyRef, bypassUntilRef, ask);
  }

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Chrome < 119 needs returnValue set
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return; // mailto:, tel: … don't leave the page
      if (url.origin === window.location.origin) {
        const here = window.location.pathname + window.location.search;
        if (url.pathname + url.search === here) return; // same page (e.g. hash links)
      }
      e.preventDefault();
      e.stopPropagation();
      void ask().then((ok) => {
        if (!ok) return;
        dirtyRef.current = false;
        if (
          url.origin === window.location.origin &&
          (url.pathname === BASENAME || url.pathname.startsWith(`${BASENAME}/`))
        ) {
          navigate((url.pathname.slice(BASENAME.length) || '/') + url.search + url.hash);
        } else {
          window.location.assign(url.href);
        }
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty, ask, navigate]);

  return { confirmLeave };
}

/** useBlocker wiring: blocks pathname changes while dirty and asks with the app's confirm dialog. */
function useRouteBlocker(
  dirtyRef: RefObject<boolean>,
  bypassUntilRef: RefObject<number>,
  ask: () => Promise<boolean>,
): void {
  const shouldBlock = useCallback<BlockerFunction>(
    ({ currentLocation, nextLocation }) =>
      shouldBlockLeave({
        dirty: dirtyRef.current,
        now: Date.now(),
        bypassUntil: bypassUntilRef.current,
        currentPathname: currentLocation.pathname,
        nextPathname: nextLocation.pathname,
      }),
    [dirtyRef, bypassUntilRef],
  );
  const blocker = useBlocker(shouldBlock);
  const askingRef = useRef(false);

  useEffect(() => {
    if (blocker.state !== 'blocked' || askingRef.current) return;
    askingRef.current = true;
    void ask().then((ok) => {
      askingRef.current = false;
      if (ok) {
        dirtyRef.current = false;
        blocker.proceed();
      } else {
        blocker.reset();
      }
    });
  }, [blocker, ask, dirtyRef]);
}
