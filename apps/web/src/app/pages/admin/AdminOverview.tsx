/**
 * Admin overview: users, workspaces, paying workspaces by plan, MRR estimate, codes, scans, open tickets, and the
 * workspaces whose plan has ended (with the data deletions due in the next 30 days).
 *
 * GET /admin/stats counts whole tables (users, orgs, codes, tickets), so its D1 reads grow with the platform. The
 * API keeps the numbers in its edge cache for 10 minutes and the page never polls: it loads once, is treated as
 * fresh for 10 minutes (switching admin tabs doesn't reload it) and has a manual Refresh button, which asks the API
 * to recompute (`?fresh=1`).
 */
import { PLAN_IDS, PLANS, formatNumber, type AdminStats } from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, errorMessage, queryKeys } from '../../api/client';
import { ErrorState, retentionPeriod } from '../../shell';
import { Button, StatTile, useToast } from '../../ui';
import { formatUsd } from '../billing/pricing';

/** How long loaded stats count as fresh. */
export const ADMIN_STATS_STALE_MS = 10 * 60_000;

/** Query options for the stats (no refetchInterval: every call scans whole tables). */
export function adminStatsQuery() {
  return {
    queryKey: queryKeys.admin('stats'),
    queryFn: ({ signal }: { signal?: AbortSignal }) =>
      api.get<AdminStats>('/admin/stats', undefined, { signal }),
    staleTime: ADMIN_STATS_STALE_MS,
    refetchOnWindowFocus: false,
  } as const;
}

const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

/** GET /admin/stats?fresh=1: recomputed numbers (they also replace the API's cached copy). */
export function fetchFreshAdminStats(): Promise<AdminStats> {
  return api.get<AdminStats>('/admin/stats', { fresh: 1 });
}

export function AdminOverview() {
  const qc = useQueryClient();
  const toast = useToast();
  const stats = useQuery(adminStatsQuery());
  const refresh = useMutation({
    mutationFn: fetchFreshAdminStats,
    onSuccess: (fresh) => qc.setQueryData(queryKeys.admin('stats'), fresh),
    onError: (err) => toast.error('Could not refresh the stats', errorMessage(err)),
  });

  if (stats.isError) {
    return (
      <ErrorState error={stats.error} onRetry={() => void stats.refetch()} title="Could not load stats" />
    );
  }
  const s = stats.data;
  const loading = stats.isPending;
  const paying = s ? PLAN_IDS.reduce((sum, id) => sum + (s.payingOrgs[id] ?? 0), 0) : 0;
  // The API may answer from its cache: show when the numbers were computed, not when they were fetched.
  const updatedAt = s?.generatedAt ?? stats.dataUpdatedAt;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {s && updatedAt > 0 && (
          <p className="text-[13px] text-muted" aria-live="polite">
            Updated {TIME.format(updatedAt)}
          </p>
        )}
        <Button
          variant="secondary"
          size="sm"
          leftIcon="refresh"
          loading={stats.isFetching || refresh.isPending}
          disabled={loading}
          onClick={() => refresh.mutate()}
        >
          Refresh
        </Button>
      </div>
      <section aria-label="Business" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label="Monthly revenue (estimate)"
          value={s ? formatUsd(s.mrrCents) : ''}
          loading={loading}
          hint="Yearly plans counted as 1/12"
        />
        <StatTile label="Paying workspaces" value={formatNumber(paying)} loading={loading} />
        <StatTile
          label="Workspaces on trial"
          value={s ? formatNumber(s.trialingOrgs) : ''}
          loading={loading}
        />
        <StatTile
          label="Open tickets"
          value={s ? formatNumber(s.openTickets) : ''}
          loading={loading}
          hint={<Link to="/admin/tickets?status=open">See open tickets</Link>}
        />
      </section>

      <section aria-label="Paying workspaces by plan" className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {PLAN_IDS.map((id) => (
          <StatTile
            key={id}
            label={`${PLANS[id].name} workspaces`}
            value={s ? formatNumber(s.payingOrgs[id] ?? 0) : ''}
            loading={loading}
          />
        ))}
      </section>

      {s && (s.expiredOrgs !== undefined || s.deletionsDue30d !== undefined) && (
        <section aria-label="Ended plans" className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <StatTile
            label="Workspaces with an ended plan"
            value={formatNumber(s.expiredOrgs ?? 0)}
            hint="Locked; their dynamic codes show the expired page"
          />
          <StatTile
            label="Data deletions due in 30 days"
            value={formatNumber(s.deletionsDue30d ?? 0)}
            hint={`Data is deleted ${retentionPeriod()} after a plan ends, unless it is renewed`}
          />
        </section>
      )}

      <section aria-label="Usage" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label="Users" value={s ? formatNumber(s.users) : ''} loading={loading} />
        <StatTile label="Workspaces" value={s ? formatNumber(s.orgs) : ''} loading={loading} />
        <StatTile
          label="QR codes"
          value={s ? formatNumber(s.codes.total) : ''}
          loading={loading}
          hint={
            s
              ? `${formatNumber(s.codes.dynamic)} dynamic · ${formatNumber(s.codes.static)} static`
              : undefined
          }
        />
        <StatTile label="Scans, last 30 days" value={s ? formatNumber(s.scans30d) : ''} loading={loading} />
      </section>
    </div>
  );
}
