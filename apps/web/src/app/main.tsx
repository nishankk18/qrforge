/**
 * Dashboard SPA root, mounted by src/pages/app/index.astro with client:only="react".
 * Providers: TanStack Query → toasts → confirm dialogs → router (basename /app) → global API-error handling.
 *
 * The router is a data router (createBrowserRouter) with a single splat route that renders the <Routes> tree from
 * router.tsx. Pages keep using descendant <Routes>, and `useBlocker` works (unsaved-changes guard on Back/Forward).
 * `watchAppNavigation` reacts to route changes (closes the upgrade dialog, applies workspace switches).
 */
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { isApiError } from './api/client';
import { scrubAnalyticsEvent } from './lib/analytics';
import { AppRoutes } from './router';
import { GlobalHandlers } from './shell';
import { watchAppNavigation } from './shell/navigation';
import { ConfirmProvider, ToastProvider } from './ui';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache(),
    mutationCache: new MutationCache(),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: false,
        // don't retry client errors (401/403/404/422…); retry network/5xx twice
        retry: (count, error) =>
          (!isApiError(error) || error.status === 0 || error.status >= 500) && count < 2,
      },
      mutations: { retry: false },
    },
  });
}

/**
 * Optional product analytics — only when PUBLIC_POSTHOG_KEY is set (memory persistence, no cookies).
 * `before_send` strips query strings and hashes from every URL property, so invite tokens, sign-in redirects and
 * search terms never reach the analytics host.
 */
export function posthogOptions(host?: string) {
  return {
    api_host: host || 'https://eu.i.posthog.com',
    persistence: 'memory',
    autocapture: false,
    capture_pageview: 'history_change',
    disable_session_recording: true,
    before_send: scrubAnalyticsEvent,
  } as const;
}

function usePosthog() {
  useEffect(() => {
    const key = import.meta.env.PUBLIC_POSTHOG_KEY;
    if (!key) return;
    void import('posthog-js').then(({ default: posthog }) => {
      posthog.init(key, posthogOptions(import.meta.env.PUBLIC_POSTHOG_HOST));
    });
  }, []);
}

/** Everything under /app: global handlers (upgrade dialog, 401 → login) + the route tree. */
function RootRoute() {
  return (
    <>
      <GlobalHandlers />
      <AppRoutes />
    </>
  );
}

const APP_BASENAME = '/app';

/** Created on first render (never at import time: tests import this module without a browser). */
export function createAppRouter() {
  return createBrowserRouter([{ path: '*', element: <RootRoute /> }], { basename: APP_BASENAME });
}

export default function App() {
  const [queryClient] = useState(createQueryClient);
  const [router] = useState(createAppRouter);
  useEffect(() => watchAppNavigation(router, queryClient, APP_BASENAME), [router, queryClient]);
  usePosthog();
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
