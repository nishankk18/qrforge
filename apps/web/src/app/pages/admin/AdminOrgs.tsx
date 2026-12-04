/**
 * Admin workspaces: search + list, and a detail view with plan override and trial controls. Workspaces whose plan has
 * ended show when that happened (only when that date is exact) and the last UTC day their data is kept (the daily
 * cron deletes it at its first run after that day), or that it is due for deletion.
 */
import {
  PLANS,
  PLAN_IDS,
  ROLE_LABELS,
  formatNumber,
  type AdminOrgDetail,
  type AdminOrgsResponse,
  type AdminUpdateOrgInput,
  type PlanId,
} from '@qrforge/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorMessage, queryKeys } from '../../api/client';
import {
  ErrorState,
  formatPlanDate,
  keptUntilText,
  planEndDates,
  retentionPeriod,
  retentionStatus,
  type PlanEndFields,
} from '../../shell';
import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CopyButton,
  EmptyState,
  Field,
  Input,
  PageSpinner,
  Pagination,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
  cn,
  useConfirm,
  useDebouncedValue,
  useToast,
} from '../../ui';
import { DATE, PlanBadge, useListParams } from './common';

const PAGE_SIZE = 25;
const DAY = 86_400_000;

/** The list's line under an ended workspace's plan badge: the last UTC day its data is kept, or that it is due. */
export function adminRetentionLine(o: PlanEndFields, now: number = Date.now()): string | null {
  if (o.plan !== 'none') return null;
  const status = retentionStatus(o, now);
  if (status.kind === 'kept') return `data kept until ${formatPlanDate(status.keptUntil)}`;
  if (status.kind === 'due') return 'data due for deletion';
  return null;
}

/** The detail page's explanation for a workspace whose plan has ended. */
export function adminPlanEndedText(o: PlanEndFields, now: number = Date.now()): string {
  const { endedAt } = planEndDates(o);
  const status = retentionStatus(o, now);
  const ended = endedAt !== null ? `It ended on ${formatPlanDate(endedAt)}. ` : '';
  const data =
    status.kind === 'kept'
      ? `Its data is kept until ${keptUntilText(status.keptUntil)}, so it has ${status.countdown} to renew.`
      : status.kind === 'due'
        ? 'Its data is due for deletion and may be removed at any time.'
        : `Its data is deleted ${retentionPeriod()} after the plan ended unless it renews.`;
  return `${ended}Its dashboard is locked and its dynamic codes show the expired page (paused codes keep their paused page). ${data} A plan override or a longer trial switches everything back on.`;
}

export function AdminOrgsList() {
  const { page, q, set } = useListParams();
  const [search, setSearch] = useState(q);
  const debounced = useDebouncedValue(search, 300);
  useEffect(() => {
    if (debounced !== q) set({ q: debounced || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const orgs = useQuery({
    queryKey: queryKeys.admin('orgs', { q, page }),
    queryFn: ({ signal }) =>
      api.get<AdminOrgsResponse>('/admin/orgs', { q: q || undefined, page, pageSize: PAGE_SIZE }, { signal }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex flex-col gap-4">
      <SearchInput
        value={search}
        onValueChange={setSearch}
        label="Search workspaces"
        placeholder="Search by name, owner email or id"
        className="sm:max-w-md"
      />
      {orgs.isError ? (
        <ErrorState
          error={orgs.error}
          onRetry={() => void orgs.refetch()}
          title="Could not load workspaces"
        />
      ) : (
        <Card padding="none" className={cn(orgs.isPlaceholderData && 'opacity-60')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2.5 font-semibold">
                    Workspace
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Plan
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                    Members
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                    Codes
                  </th>
                  <th scope="col" className="px-5 py-2.5 font-semibold">
                    Created
                  </th>
                </tr>
              </thead>
              <tbody>
                {orgs.isPending
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} className="border-b border-line">
                        <td colSpan={5} className="px-5 py-3">
                          <Skeleton height={20} />
                        </td>
                      </tr>
                    ))
                  : orgs.data.items.map((o) => (
                      <tr key={o.id} className="border-b border-line last:border-0">
                        <th scope="row" className="px-5 py-3 font-normal">
                          <Link to={`/admin/orgs/${encodeURIComponent(o.id)}`} className="font-semibold">
                            {o.name}
                          </Link>
                          <span className="block text-[13px] text-muted">{o.ownerEmail ?? 'No owner'}</span>
                        </th>
                        <td className="px-3 py-3">
                          <PlanBadge plan={o.plan} source={o.planSource} />
                          {o.planSource === 'trial' && o.trialEndsAt && (
                            <span className="block text-[13px] text-muted">
                              until {formatPlanDate(o.trialEndsAt)}
                            </span>
                          )}
                          {adminRetentionLine(o) && (
                            <span className="block text-[13px] text-muted">{adminRetentionLine(o)}</span>
                          )}
                        </td>
                        <td className="tabular px-3 py-3 text-right">{formatNumber(o.members)}</td>
                        <td className="tabular px-3 py-3 text-right">{formatNumber(o.codes)}</td>
                        <td className="px-5 py-3 text-body">{DATE.format(o.createdAt)}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
          {orgs.data && orgs.data.items.length === 0 && (
            <EmptyState
              compact
              icon="search"
              title="No workspaces found"
              description={q ? `Nothing matches “${q}”.` : undefined}
            />
          )}
          {orgs.data && (
            <Pagination
              className="border-t border-line px-5 py-3"
              page={page}
              pageSize={PAGE_SIZE}
              total={orgs.data.total}
              onPageChange={(p) => set({ page: p })}
              noun="workspaces"
            />
          )}
        </Card>
      )}
    </div>
  );
}

export function AdminOrgDetailPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const key = queryKeys.admin('org', id);

  const org = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api.get<AdminOrgDetail>(`/admin/orgs/${encodeURIComponent(id)}`, undefined, { signal }),
    enabled: !!id,
  });

  const update = useMutation({
    mutationFn: (body: AdminUpdateOrgInput) =>
      api.patch<AdminOrgDetail>(`/admin/orgs/${encodeURIComponent(id)}`, body),
    onSuccess: (data) => {
      qc.setQueryData(key, data);
      void qc.invalidateQueries({ queryKey: queryKeys.admin('orgs') });
      void qc.invalidateQueries({ queryKey: queryKeys.admin('stats') });
      toast.success('Workspace updated');
    },
    onError: (err) => toast.error('Could not update the workspace', errorMessage(err)),
  });

  const [override, setOverride] = useState<string>('');
  const [trialDate, setTrialDate] = useState('');
  useEffect(() => {
    if (org.data) {
      setOverride(org.data.planOverride ?? '');
      setTrialDate(org.data.trialEndsAt ? new Date(org.data.trialEndsAt).toISOString().slice(0, 10) : '');
    }
  }, [org.data]);

  if (org.isPending) return <PageSpinner label="Loading workspace" />;
  if (org.isError)
    return (
      <ErrorState
        error={org.error}
        onRetry={() => void org.refetch()}
        title="Could not load this workspace"
      />
    );
  const o = org.data;

  const extendTrial = (days: number) => {
    const base = Math.max(Date.now(), o.trialEndsAt ?? 0);
    update.mutate({ trialEndsAt: base + days * DAY });
  };

  const setTrialFromDate = () => {
    if (!trialDate) return;
    // end of the chosen UTC day
    const ms = Date.parse(`${trialDate}T23:59:59.000Z`);
    if (Number.isFinite(ms)) update.mutate({ trialEndsAt: ms });
  };

  const usageRows: [string, number][] = [
    ['Dynamic codes', o.usage.dynamicCodes],
    ['Static codes', o.usage.staticCodes],
    ['Scans this month', o.usage.scansThisMonth],
    ['Seats', o.usage.seats],
    ['Domains', o.usage.domains],
  ];

  return (
    <div className="flex flex-col gap-5">
      <Link to="/admin/orgs" className="inline-flex w-fit items-center gap-1 text-sm font-medium">
        ← All workspaces
      </Link>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-2xl font-bold text-ink">{o.name}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-body">
              <span>Owner: {o.ownerEmail ?? '—'}</span>
              <span>Created {DATE.format(o.createdAt)}</span>
              <span className="inline-flex items-center gap-1 font-mono text-[13px] text-muted">
                {o.id}
                <CopyButton value={o.id} iconOnly label="Copy workspace id" />
              </span>
            </p>
          </div>
          <PlanBadge plan={o.plan} source={o.planSource} />
        </div>
      </Card>

      {o.plan === 'none' && (
        <Banner tone="warning" title="This workspace's plan has ended">
          {adminPlanEndedText(o)}
        </Banner>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card as="section" aria-labelledby="org-plan-title">
          <CardHeader
            title={<span id="org-plan-title">Plan override</span>}
            description="Gives this workspace a plan without payment. It wins over subscriptions and trials."
          />
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Plan" className="w-full sm:w-56">
              <Select value={override} onChange={(e) => setOverride(e.target.value)}>
                <option value="">No override</option>
                {PLAN_IDS.map((p) => (
                  <option key={p} value={p}>
                    {PLANS[p].name}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              loading={update.isPending && update.variables && 'planOverride' in update.variables}
              disabled={override === (o.planOverride ?? '')}
              onClick={async () => {
                const next = override ? (override as PlanId) : null;
                const ok = await confirm({
                  title: next
                    ? `Give ${o.name} the ${PLANS[next].name} plan?`
                    : `Remove the override for ${o.name}?`,
                  message: next
                    ? 'It applies right away, without payment, until you remove it.'
                    : 'The workspace falls back to its subscription or trial.',
                  confirmLabel: next ? 'Apply override' : 'Remove override',
                });
                if (ok) update.mutate({ planOverride: next });
              }}
            >
              Save
            </Button>
          </div>
          {o.subscription && (
            <dl className="mt-5 grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted">Subscription</dt>
                <dd className="m-0 font-medium text-ink">
                  {o.subscription.status} · {o.subscription.interval === 'year' ? 'yearly' : 'monthly'}
                </dd>
              </div>
              <div>
                <dt className="text-muted">{o.subscription.cancelAtPeriodEnd ? 'Ends' : 'Renews'}</dt>
                <dd className="m-0 font-medium text-ink">
                  {o.subscription.currentPeriodEnd ? DATE.format(o.subscription.currentPeriodEnd) : '—'}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted">Polar customer</dt>
                <dd className="m-0 font-mono text-[13px] text-body">{o.polarCustomerId ?? '—'}</dd>
              </div>
            </dl>
          )}
        </Card>

        <Card as="section" aria-labelledby="org-trial-title">
          <CardHeader
            title={<span id="org-trial-title">Trial</span>}
            description={
              o.trialEndsAt
                ? `${o.trialEndsAt > Date.now() ? 'Ends' : 'Ended'} ${formatPlanDate(o.trialEndsAt)}.`
                : 'No trial.'
            }
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => extendTrial(7)} disabled={update.isPending}>
              Extend by 7 days
            </Button>
            <Button variant="secondary" size="sm" onClick={() => extendTrial(30)} disabled={update.isPending}>
              Extend by 30 days
            </Button>
            {o.trialEndsAt && (
              <Button
                variant="ghost"
                size="sm"
                className="text-danger hover:bg-danger-soft hover:text-danger"
                disabled={update.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: 'Clear the trial?',
                    message:
                      'Without a subscription or override, its plan ends right away: the dashboard locks and dynamic codes show the expired page.',
                    confirmLabel: 'Clear trial',
                    tone: 'danger',
                  });
                  if (ok) update.mutate({ trialEndsAt: null });
                }}
              >
                Clear trial
              </Button>
            )}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label="Or set the end date (UTC)" className="w-full sm:w-56">
              <Input type="date" value={trialDate} onChange={(e) => setTrialDate(e.target.value)} />
            </Field>
            <Button variant="secondary" onClick={setTrialFromDate} disabled={!trialDate || update.isPending}>
              Set date
            </Button>
          </div>
        </Card>
      </div>

      <Card as="section" aria-labelledby="org-usage-title">
        <CardHeader title={<span id="org-usage-title">Usage</span>} />
        <dl className="m-0 grid grid-cols-2 gap-4 sm:grid-cols-5">
          {usageRows.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[13px] text-muted">{label}</dt>
              <dd className="m-0 font-display text-2xl font-bold text-ink">{formatNumber(value)}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card as="section" padding="none" aria-labelledby="org-members-title">
        <h2 id="org-members-title" className="px-5 pb-2 pt-5 font-display text-lg font-bold text-ink">
          Members
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-sm">
            <thead className="text-muted">
              <tr className="border-b border-line">
                <th scope="col" className="px-5 py-2 font-semibold">
                  Person
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  Role
                </th>
                <th scope="col" className="px-5 py-2 font-semibold">
                  Joined
                </th>
              </tr>
            </thead>
            <tbody>
              {o.memberList.map((m) => (
                <tr key={m.userId} className="border-b border-line last:border-0">
                  <th scope="row" className="px-5 py-2.5 font-normal">
                    <span className="font-medium text-ink">{m.name || m.email}</span>
                    {m.name && <span className="block text-[13px] text-muted">{m.email}</span>}
                  </th>
                  <td className="px-3 py-2.5">
                    <Badge tone={m.role === 'owner' ? 'ink' : 'neutral'}>{ROLE_LABELS[m.role]}</Badge>
                  </td>
                  <td className="px-5 py-2.5 text-body">{DATE.format(m.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card as="section" padding="none" aria-labelledby="org-codes-title">
        <h2 id="org-codes-title" className="px-5 pb-2 pt-5 font-display text-lg font-bold text-ink">
          Recent codes
        </h2>
        {o.recentCodes.length === 0 ? (
          <EmptyState compact icon="qr" title="No codes yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2 font-semibold">
                    Code
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Destination
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Status
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-semibold">
                    Scans
                  </th>
                </tr>
              </thead>
              <tbody>
                {o.recentCodes.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-2.5 font-normal">
                      <Link
                        to={`/admin/codes?q=${encodeURIComponent(c.slug ?? c.name)}`}
                        className="font-medium"
                      >
                        {c.name}
                      </Link>
                      {c.slug && <span className="block font-mono text-[12px] text-muted">{c.slug}</span>}
                    </th>
                    <td className="max-w-72 truncate px-3 py-2.5 text-body">{c.destination}</td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={c.status} mode={c.mode} />
                    </td>
                    <td className="tabular px-5 py-2.5 text-right">{formatNumber(c.scanCount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
