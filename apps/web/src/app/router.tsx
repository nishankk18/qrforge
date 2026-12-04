/**
 * All /app routes (SPEC §12). Pages are lazy-loaded; each page module default-exports its component.
 *
 * Public:           /login, /invite
 * Signed in, full-screen:  /codes/new (wizard, no nav — Designer mockup)
 * Signed in, app shell:    /, /codes/:id, /analytics, /bulk, /team, /domains, /billing, /settings, /support,
 *                          /support/:id, /admin/*
 *
 * Plan ended (effective plan 'none'): the shell shows the "Your plan has ended" screen on every route except
 * /billing, /settings, /support(/:id) and, for staff, /admin/* (shell/planLock.ts); the wizard shows it too.
 */
import type { QrTypeId } from '@qrforge/shared';
import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { AppShell, NotFoundPage, RequireActivePlan, RequireAdmin, RequireAuth } from './shell';
import { PageSpinner } from './ui';

const LoginPage = lazy(() => import('./pages/auth/LoginPage'));
const InvitePage = lazy(() => import('./pages/auth/InvitePage'));
const CodesPage = lazy(() => import('./pages/codes/CodesPage'));
const CodeDetailPage = lazy(() => import('./pages/codes/CodeDetailPage'));
const NewCodePage = lazy(() => import('./pages/editor/NewCodePage'));
const AnalyticsPage = lazy(() => import('./pages/analytics/AnalyticsPage'));
const BulkPage = lazy(() => import('./pages/bulk/BulkPage'));
const TeamPage = lazy(() => import('./pages/team/TeamPage'));
const DomainsPage = lazy(() => import('./pages/domains/DomainsPage'));
const BillingPage = lazy(() => import('./pages/billing/BillingPage'));
const SettingsPage = lazy(() => import('./pages/settings/SettingsPage'));
const SupportPage = lazy(() => import('./pages/support/SupportPage'));
const SupportTicketPage = lazy(() => import('./pages/support/SupportTicketPage'));
const AdminPage = lazy(() => import('./pages/admin/AdminPage'));

/** Route builders (relative to the /app basename) — use these instead of hand-written strings. */
export const paths = {
  codes: '/',
  trash: '/?trash=1',
  newCode: (type?: QrTypeId) => (type ? `/codes/new?type=${type}` : '/codes/new'),
  code: (id: string, tab?: 'content' | 'design' | 'rules' | 'tracking' | 'feedback') =>
    tab ? `/codes/${id}?tab=${tab}` : `/codes/${id}`,
  analytics: (codeId?: string) => (codeId ? `/analytics?codeId=${encodeURIComponent(codeId)}` : '/analytics'),
  bulk: '/bulk',
  team: '/team',
  domains: '/domains',
  billing: '/billing',
  settings: '/settings',
  support: '/support',
  supportTicket: (id: string) => `/support/${encodeURIComponent(id)}`,
  admin: '/admin',
  login: (redirect?: string) => (redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login'),
  invite: (token: string) => `/invite?token=${encodeURIComponent(token)}`,
} as const;

export function AppRoutes() {
  return (
    <Suspense fallback={<PageSpinner fullScreen />}>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route path="invite" element={<InvitePage />} />
        <Route
          path="codes/new"
          element={
            <RequireAuth>
              <RequireActivePlan>
                <NewCodePage />
              </RequireActivePlan>
            </RequireAuth>
          }
        />
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route index element={<CodesPage />} />
          <Route path="codes/:id" element={<CodeDetailPage />} />
          <Route path="analytics" element={<AnalyticsPage />} />
          <Route path="bulk" element={<BulkPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="domains" element={<DomainsPage />} />
          <Route path="billing" element={<BillingPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="support" element={<SupportPage />} />
          <Route path="support/:id" element={<SupportTicketPage />} />
          <Route
            path="admin/*"
            element={
              <RequireAdmin>
                <AdminPage />
              </RequireAdmin>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}
