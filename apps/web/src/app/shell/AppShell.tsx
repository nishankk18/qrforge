/**
 * Authenticated app layout (docs/design/Dashboard.dc.html): dark left nav (≥ 900px) with brand, workspace switcher,
 * links, plan/trial card and user menu; below 900px a top bar + slide-in drawer. Pages render in <Outlet/>.
 *
 * When the workspace's plan has ended (planLock.ts), every route except Billing, Settings, Support and (staff) Admin
 * renders the "Your plan has ended" screen instead of its page, and the nav shows the locked items greyed out.
 */
import { BRAND, ROLE_LABELS } from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';
import { useQueryClient } from '@tanstack/react-query';
import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, Outlet, useLocation } from 'react-router';
import { queryKeys } from '../api/client';
import {
  BrandMark,
  Icon,
  IconButton,
  Menu,
  PageSpinner,
  cn,
  isTopmostTrap,
  useFocusTrap,
  useScrollLock,
  type IconName,
  type MenuTriggerProps,
} from '../ui';
import { ShellBanners } from './Banners';
import { PlanCard } from './PlanCard';
import { PlanEndedScreen } from './PlanEndedScreen';
import { isBillingPath, isPathOpenWhenPlanEnded, isPlanEnded, isRouteLocked } from './planLock';
import { useLogout, useMeData, useSwitchOrg } from './useMe';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
  /** Only render when true. */
  show?: (me: Me) => boolean;
}

/** Primary navigation (order as in the mockup, plus Settings and Admin). */
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'QR codes', icon: 'qr' },
  { to: '/analytics', label: 'Analytics', icon: 'chart' },
  { to: '/bulk', label: 'Bulk create', icon: 'layers' },
  { to: '/team', label: 'Team', icon: 'users' },
  { to: '/domains', label: 'Domains', icon: 'globe' },
  { to: '/billing', label: 'Billing', icon: 'card' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
  { to: '/support', label: 'Help & support', icon: 'help' },
  { to: '/admin', label: 'Admin', icon: 'shield', show: (me) => me.user.isAdmin },
];

function initials(me: Me): string {
  const source = me.user.name?.trim() || me.user.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
}

export function OrgSwitcher({ me }: { me: Me }) {
  const switchOrg = useSwitchOrg();
  const label = (
    <span className="flex min-w-0 flex-col text-left">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-nav-text/80">Workspace</span>
      <span className="truncate text-sm font-semibold text-white">{me.org.name}</span>
    </span>
  );
  if (me.orgs.length <= 1) {
    return <div className="rounded-control px-3 py-2">{label}</div>;
  }
  return (
    <Menu
      label="Switch workspace"
      align="start"
      className="w-full"
      menuClassName="w-full"
      items={me.orgs.map((o) => ({
        label: o.name,
        description: ROLE_LABELS[o.role],
        checked: o.id === me.org.id,
        onSelect: () => o.id !== me.org.id && switchOrg(o.id),
      }))}
      renderTrigger={(props: MenuTriggerProps) => (
        <button
          type="button"
          {...props}
          className="flex w-full items-center gap-2 rounded-control px-3 py-2 transition-colors hover:bg-nav-active"
        >
          <span className="min-w-0 flex-1">{label}</span>
          <Icon name="chevron-down" size={16} className="text-nav-text" />
        </button>
      )}
    />
  );
}

export function UserMenu({ me }: { me: Me }) {
  const logout = useLogout();
  return (
    <Menu
      label="Account"
      align="start"
      side="top"
      className="w-full"
      menuClassName="w-full"
      items={[
        { label: 'Settings', icon: 'settings', to: '/settings' },
        { label: 'Help center', icon: 'help', href: '/help' },
        { label: 'Log out', icon: 'logout', onSelect: () => logout.mutate(), separatorBefore: true },
      ]}
      renderTrigger={(props: MenuTriggerProps) => (
        <button
          type="button"
          {...props}
          className="flex w-full items-center gap-3 rounded-control px-2 py-2 text-left transition-colors hover:bg-nav-active"
        >
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-nav-track text-xs font-semibold text-white"
          >
            {initials(me)}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-semibold text-white">{me.user.name || me.user.email}</span>
            {me.user.name && <span className="truncate text-xs text-nav-text">{me.user.email}</span>}
          </span>
          <Icon name="more-vertical" size={16} className="text-nav-text" />
        </button>
      )}
    />
  );
}

/** Whether a nav item leads to a page that is locked because the workspace's plan has ended. */
export function isNavItemLocked(item: Pick<NavItem, 'to'>, me: Me): boolean {
  return isPlanEnded(me.plan) && !isPathOpenWhenPlanEnded(item.to, me.user.isAdmin);
}

/**
 * A greyed-out nav entry for a locked page: a disabled link (announced as unavailable, not a tab stop, like a disabled
 * button). The lock screen on the page itself explains why.
 */
function LockedNavItem({ item }: { item: NavItem }) {
  return (
    <span
      role="link"
      aria-disabled="true"
      className="flex min-h-11 cursor-not-allowed select-none items-center gap-3 rounded-control px-3 py-2.5 text-[15px] text-nav-text/60"
    >
      <Icon name={item.icon} size={18} />
      <span className="min-w-0 flex-1">{item.label}</span>
      <Icon name="lock" size={14} className="shrink-0" />
      <span className="sr-only">(locked until the plan is renewed)</span>
    </span>
  );
}

/** Dark navigation column (used for the desktop sidebar and the mobile drawer). */
export function SideNav({ me, onNavigate }: { me: Me; onNavigate?: () => void }) {
  return (
    <nav
      aria-label="App"
      className="on-dark flex h-full w-full flex-col gap-1 overflow-y-auto bg-nav px-4 py-6 text-white scrollbar-thin"
    >
      <NavLink
        to="/"
        onClick={onNavigate}
        className="mb-3 flex items-center gap-2.5 px-2.5 text-white no-underline hover:text-white"
      >
        <BrandMark size={24} />
        <span className="font-display text-xl font-bold">{BRAND.name}</span>
      </NavLink>
      <OrgSwitcher me={me} />
      <ul className="mt-2 flex flex-col gap-1">
        {NAV_ITEMS.filter((i) => !i.show || i.show(me)).map((item) => (
          <li key={item.to}>
            {isNavItemLocked(item, me) ? (
              <LockedNavItem item={item} />
            ) : (
              <NavLink
                to={item.to}
                end={item.to === '/'}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-11 items-center gap-3 rounded-control px-3 py-2.5 text-[15px] no-underline transition-colors',
                    isActive
                      ? 'bg-nav-active font-semibold text-white hover:text-white'
                      : 'text-nav-text hover:bg-nav-active/60 hover:text-white',
                  )
                }
              >
                <Icon name={item.icon} size={18} />
                {item.label}
              </NavLink>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-auto flex flex-col gap-3 pt-6">
        <PlanCard me={me} onNavigate={onNavigate} />
        <UserMenu me={me} />
      </div>
    </nav>
  );
}

function MobileDrawer({ open, onClose, me }: { open: boolean; onClose: () => void; me: Me }) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, open);
  useScrollLock(open);
  useEffect(() => {
    if (!open) return;
    // a dialog opened on top of the drawer handles its own Esc first
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && isTopmostTrap(panelRef.current) && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 nav:hidden">
      <div aria-hidden="true" className="absolute inset-0 animate-fade-in bg-ink/50" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation"
        className="on-dark relative flex h-full w-[min(300px,85vw)] animate-slide-in-left flex-col bg-nav"
      >
        <div className="absolute right-2 top-4 z-10">
          <IconButton label="Close navigation" icon="x" variant="dark" onClick={onClose} />
        </div>
        <SideNav me={me} onNavigate={onClose} />
      </div>
    </div>,
    document.body,
  );
}

/**
 * While the plan has ended, checks /me again whenever the tab comes back into view: someone may have renewed in the
 * meantime (in another tab, or another admin of the workspace), and the lock should lift without a reload.
 */
function useRecheckEndedPlan(ended: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!ended) return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void qc.invalidateQueries({ queryKey: queryKeys.me, exact: true }, { cancelRefetch: false });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ended, qc]);
}

export function AppShell() {
  const me = useMeData();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  // Plan ended: locked routes show the lock screen instead of their page (their API calls would get 402 anyway).
  const locked = isRouteLocked(location.pathname, me);
  // The lock screen and the billing page explain the ended plan themselves.
  const hidePlanEndedBanner = locked || isBillingPath(location.pathname);
  useRecheckEndedPlan(isPlanEnded(me.plan));

  // close the drawer and move focus to the page on navigation
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  return (
    <div className="min-h-dvh bg-paper nav:flex">
      <a
        href="#main"
        className="sr-only z-[70] rounded-control bg-ink px-4 py-2 text-white focus:not-sr-only focus:fixed focus:left-4 focus:top-4"
      >
        Skip to content
      </a>

      <aside className="hidden shrink-0 nav:sticky nav:top-0 nav:flex nav:h-dvh nav:w-[248px]">
        <SideNav me={me} />
      </aside>

      <header className="on-dark sticky top-0 z-30 flex h-14 items-center gap-2 bg-nav px-2 text-white nav:hidden">
        <IconButton
          label="Open navigation"
          icon="menu"
          variant="dark"
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
        />
        <span className="flex items-center gap-2">
          <BrandMark size={20} />
          <span className="font-display text-lg font-bold">{BRAND.name}</span>
        </span>
        <span className="ml-auto truncate pr-2 text-sm text-nav-text">{me.org.name}</span>
      </header>
      <MobileDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} me={me} />

      <main
        id="main"
        ref={mainRef}
        tabIndex={-1}
        className="min-w-0 flex-1 px-4 py-6 outline-none sm:px-6 nav:px-10 nav:py-8"
      >
        <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6">
          <ShellBanners me={me} hidePlanEnded={hidePlanEndedBanner} />
          {locked ? (
            <PlanEndedScreen me={me} />
          ) : (
            <Suspense fallback={<PageSpinner />}>
              <Outlet />
            </Suspense>
          )}
        </div>
      </main>
    </div>
  );
}

/**
 * For full-screen routes outside the shell (the new-code wizard): while the workspace's plan has ended they show the
 * shell with its lock screen instead, like every other locked page.
 */
export function RequireActivePlan({ children }: { children: ReactNode }) {
  const me = useMeData();
  if (isPlanEnded(me.plan)) return <AppShell />;
  return <>{children}</>;
}
