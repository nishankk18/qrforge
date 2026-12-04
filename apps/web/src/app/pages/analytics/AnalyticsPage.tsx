/**
 * Analytics (docs/design/Analytics.dc.html): org-wide or per code (?codeId=), date presets or a custom range,
 * KPI tiles, scans per day, breakdown panels, busy times, top codes and CSV export.
 *
 * URL state: ?codeId=<id>&range=7d|30d|90d|12m|custom&from=YYYY-MM-DD&to=YYYY-MM-DD (so views can be shared).
 * Basic plan (Starter / expired): the API clamps to 30 days and fills only totals, series, countries and devices
 * (`limited: true`); the page shows what is available plus one upgrade prompt.
 */
import {
  DEFAULT_ANALYTICS_DAYS,
  MAX_ANALYTICS_DAYS,
  canUse,
  formatNumber,
  type AnalyticsResponse,
  type Code,
  type CountItem,
  type ListCodesResponse,
} from '@qrforge/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, errorMessage, isApiError, queryKeys } from '../../api/client';
import { AnalyticsFilters, type CodeOption } from '../../components/analytics/AnalyticsFilters';
import {
  HOUR_LABELS,
  HOUR_TICKS,
  WEEKDAY_LABELS_MON_FIRST,
  WEEKDAY_TICKS_MON_FIRST,
  busiestWeekday,
  cityLabel,
  countryName,
  deviceLabel,
  languageName,
  mondayFirst,
  plainLabel,
  topItem,
} from '../../components/analytics/labels';
import { resolveRange, type DayRange, type RangePreset } from '../../components/analytics/range';
import {
  HBarList,
  HeatStrip,
  Sparkline,
  TimeSeries,
  TimeSeriesLegend,
  formatDayLong,
  sharePercents,
  type HBarItem,
} from '../../components/charts';
import { ErrorState, UpgradeCard, openUpgradeDialog, useMeData } from '../../shell';
import { paths } from '../../router';
import {
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Icon,
  LinkButton,
  PageHeader,
  Skeleton,
  cn,
  useToast,
} from '../../ui';

type Params = Record<string, string | null>;

export default function AnalyticsPage() {
  const me = useMeData();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const plan = me.plan;
  const full = plan.features.analytics === 'full';
  const csvAllowed = canUse(plan, 'csvExport');
  const maxDays = Math.min(plan.limits.analyticsDays || DEFAULT_ANALYTICS_DAYS, MAX_ANALYTICS_DAYS);

  const codeId = params.get('codeId') ?? '';
  const { preset, range } = resolveRange(
    { range: params.get('range'), from: params.get('from'), to: params.get('to') },
    maxDays,
  );

  const update = (changes: Params) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '') next.delete(k);
          else next.set(k, v);
        }
        return next;
      },
      { replace: true },
    );

  const onRangeChange = (p: RangePreset, r?: DayRange) =>
    update(
      p === 'custom' && r
        ? { range: 'custom', from: r.from, to: r.to }
        : { range: p === '30d' ? null : p, from: null, to: null },
    );

  // Code picker: dynamic codes only (scanning a static code never reaches our servers, so they have no scans).
  const codesQuery = useQuery({
    queryKey: queryKeys.codes({ mode: 'dynamic', sort: 'scans', pageSize: 100, view: 'analytics-picker' }),
    queryFn: ({ signal }) =>
      api.get<ListCodesResponse>('/codes', { mode: 'dynamic', sort: 'scans', pageSize: 100 }, { signal }),
    staleTime: 60_000,
  });
  const listed = codesQuery.data?.items.find((c) => c.id === codeId);

  // Selected code outside the first 100 (or a deep link): load it for the header.
  const codeQuery = useQuery({
    queryKey: queryKeys.code(codeId),
    queryFn: ({ signal }) =>
      api.get<Code>(`/codes/${encodeURIComponent(codeId)}`, undefined, { signal, silent: true }),
    enabled: !!codeId && !!codesQuery.data && !listed,
    retry: false,
  });
  const codeMissing = !!codeId && isApiError(codeQuery.error) && codeQuery.error.status === 404;

  const codeOptions: CodeOption[] = useMemo(() => {
    const items: CodeOption[] = (codesQuery.data?.items ?? []).map((c) => ({ id: c.id, name: c.name }));
    if (codeId && !items.some((c) => c.id === codeId)) {
      items.unshift({
        id: codeId,
        name: codeQuery.data?.name ?? (codeMissing ? 'Unknown code' : 'Loading…'),
      });
    }
    return items;
  }, [codesQuery.data, codeId, codeQuery.data, codeMissing]);

  const query = useQuery({
    queryKey: queryKeys.analytics({ codeId, from: range.from, to: range.to }),
    queryFn: ({ signal }) =>
      api.get<AnalyticsResponse>(
        '/analytics',
        { codeId: codeId || undefined, from: range.from, to: range.to },
        { signal },
      ),
    placeholderData: keepPreviousData,
    enabled: !codeMissing,
  });

  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    if (!csvAllowed) {
      openUpgradeDialog({ reason: 'feature', limit: 'csvExport' });
      return;
    }
    setExporting(true);
    try {
      // Long ranges come in several parts (X-Next-Cursor); they are joined into one file.
      await api.downloadParts(
        '/analytics/export.csv',
        { codeId: codeId || undefined, from: range.from, to: range.to },
        `scans-${range.from}-to-${range.to}.csv`,
      );
    } catch (err) {
      if (!isApiError(err) || !err.isPlanError) toast.error('Could not export the scans', errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const selectedName = listed?.name ?? codeQuery.data?.name;
  const shortUrl = listed?.shortUrl ?? codeQuery.data?.shortUrl ?? null;
  const destination = listed?.destination;

  const data = query.data;
  const refreshing = query.isFetching && query.isPlaceholderData;
  // The server has the final say (it clamps and empties fields on the basic plan).
  const limited = !full || !!data?.limited;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={codeId && selectedName ? selectedName : 'Analytics'}
        back={codeId && !codeMissing ? { to: paths.code(codeId), label: 'Back to code' } : undefined}
        description={
          codeId && shortUrl ? (
            <span className="break-all font-mono text-[13px] text-muted">
              {shortUrl}
              {destination ? ` → ${destination}` : ''}
            </span>
          ) : (
            'Scans across all your dynamic codes.'
          )
        }
        actions={
          <Button
            variant="outline"
            leftIcon={csvAllowed ? 'download' : 'lock'}
            onClick={exportCsv}
            loading={exporting}
            disabled={!data || data.total === 0}
          >
            Export CSV
          </Button>
        }
      />

      <AnalyticsFilters
        codeId={codeId}
        codes={codeOptions}
        codesLoading={codesQuery.isPending}
        onCodeChange={(id) => update({ codeId: id || null })}
        preset={preset}
        range={range}
        onRangeChange={onRangeChange}
        maxDays={maxDays}
      />

      {limited && (
        <Banner
          tone="info"
          icon="chart"
          title="You're seeing basic analytics"
          action={
            <Button
              variant="amber"
              size="sm"
              onClick={() => openUpgradeDialog({ reason: 'feature', limit: 'analytics' })}
            >
              Upgrade
            </Button>
          }
        >
          The last 30 days, with countries and devices. Upgrade to see unique scanners, cities, times of day,
          longer ranges and CSV export.
        </Banner>
      )}

      {codeMissing ? (
        <EmptyState
          icon="search"
          title="We couldn't find that code"
          description="It may have been deleted, or it belongs to another workspace."
          action={
            <Button variant="secondary" onClick={() => update({ codeId: null })}>
              Show all codes
            </Button>
          }
        />
      ) : query.isError && !data ? (
        <ErrorState
          error={query.error}
          onRetry={() => void query.refetch()}
          title="Could not load analytics"
        />
      ) : !data ? (
        <LoadingState />
      ) : data.total === 0 ? (
        <NoScans hasCodes={(codesQuery.data?.total ?? 1) > 0} filtered={!!codeId} />
      ) : (
        <div
          aria-busy={refreshing || undefined}
          className={cn('flex flex-col gap-6 transition-opacity', refreshing && 'opacity-60')}
        >
          <AnalyticsBody
            data={data}
            full={!limited}
            codeId={codeId}
            onPickCode={(id) => update({ codeId: id })}
          />
        </div>
      )}
    </div>
  );
}

// ───────────────────────── body ─────────────────────────

function AnalyticsBody({
  data,
  full,
  codeId,
  onPickCode,
}: {
  data: AnalyticsResponse;
  full: boolean;
  codeId: string;
  onPickCode: (id: string) => void;
}) {
  const busiest = busiestWeekday(data.series);
  const topCountry = topItem(data.countries);
  const countryShare = topCountry && data.total ? Math.round((topCountry.count / data.total) * 100) : 0;
  const uniqueShare = data.total ? Math.round((data.unique / data.total) * 100) : 0;
  const rangeText = `${formatDayLong(data.from)} to ${formatDayLong(data.to)} (UTC)`;

  const toItems = (items: CountItem[], label: (key: string) => string): HBarItem[] =>
    items.map((i) => ({ key: i.key, label: label(i.key), count: i.count }));

  return (
    <>
      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Total scans" value={formatNumber(data.total)}>
          <Sparkline values={data.series.map((p) => p.total)} height={28} className="mt-1" />
        </Kpi>
        {full ? (
          <Kpi label="Unique scanners" value={formatNumber(data.unique)} hint={`${uniqueShare}% of scans`} />
        ) : (
          <Kpi
            label="Unique scanners"
            value="—"
            hint={
              <button
                type="button"
                className="inline-flex items-center gap-1 font-medium text-accent hover:text-accent-ink"
                onClick={() => openUpgradeDialog({ reason: 'feature', limit: 'analytics' })}
              >
                <Icon name="lock" size={14} /> Available on Advanced
              </button>
            }
          />
        )}
        <Kpi
          label="Busiest day"
          value={busiest ? busiest.name : '—'}
          hint={busiest ? `${formatNumber(busiest.total)} scans on ${busiest.name}s` : undefined}
        />
        <Kpi
          label="Top country"
          value={topCountry ? countryName(topCountry.key) : '—'}
          hint={topCountry ? `${countryShare}% of scans` : undefined}
        />
      </section>

      <Card as="section" aria-labelledby="series-title">
        <CardHeader
          title={<span id="series-title">Scans per day</span>}
          description={rangeText}
          actions={<TimeSeriesLegend showUnique={full} />}
        />
        <TimeSeries data={data.series} label="Scans per day" showUnique={full} />
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel title="Countries">
          <HBarList
            label="Scans by country"
            items={toItems(data.countries, countryName)}
            total={data.total}
          />
        </Panel>
        <Panel title="Devices">
          <HBarList label="Scans by device" items={toItems(data.devices, deviceLabel)} total={data.total} />
        </Panel>
        {full && (
          <>
            <Panel title="Cities">
              <HBarList label="Scans by city" items={toItems(data.cities, cityLabel)} total={data.total} />
            </Panel>
            <Panel title="Operating systems">
              <HBarList
                label="Scans by operating system"
                items={toItems(data.os, plainLabel)}
                total={data.total}
              />
            </Panel>
            <Panel title="Browsers">
              <HBarList
                label="Scans by browser"
                items={toItems(data.browsers, plainLabel)}
                total={data.total}
              />
            </Panel>
            <Panel title="Languages">
              <HBarList
                label="Scans by language"
                items={toItems(data.languages, languageName)}
                total={data.total}
              />
            </Panel>
          </>
        )}
      </div>

      {full ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Time of day" description="Hours in UTC.">
            <HeatStrip
              values={data.hours.length === 24 ? data.hours : new Array(24).fill(0)}
              labels={HOUR_LABELS}
              ticks={HOUR_TICKS}
              label="Scans by hour of day, UTC"
            />
          </Panel>
          <Panel title="Day of week">
            <HeatStrip
              values={mondayFirst(data.weekdays)}
              labels={WEEKDAY_LABELS_MON_FIRST}
              ticks={WEEKDAY_TICKS_MON_FIRST}
              label="Scans by day of week"
            />
          </Panel>
        </div>
      ) : (
        <UpgradeCard
          feature="analytics"
          title="See cities, operating systems, browsers, languages and busy times"
          description="Full analytics are included in Advanced and Professional."
        />
      )}

      {!codeId && data.topCodes.length > 0 && (
        <TopCodes items={data.topCodes} total={data.total} onPick={onPickCode} />
      )}
    </>
  );
}

function Kpi({
  label,
  value,
  hint,
  children,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  const text = typeof value === 'string' ? value : null;
  // Long values ("United States") were cut off at 28 px in a quarter-width tile: step the size down instead, and keep
  // the full text as a tooltip for the rare value that still doesn't fit.
  const size = text && text.length > 11 ? 'text-[22px] sm:text-[24px]' : 'text-[28px] sm:text-[30px]';
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-card border border-line bg-surface px-5 py-4">
      <span className="text-[13px] text-muted">{label}</span>
      <span className={`truncate font-display ${size} font-bold leading-tight text-ink`} title={text ?? undefined}>
        {value}
      </span>
      {hint && <span className="text-[13px] text-muted">{hint}</span>}
      {children}
    </div>
  );
}

function Panel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card as="section" padding="sm" className="flex flex-col gap-3 sm:p-5">
      <div>
        <h2 className="font-sans text-base font-semibold text-ink">{title}</h2>
        {description && <p className="text-[13px] text-muted">{description}</p>}
      </div>
      {children}
    </Card>
  );
}

function TopCodes({
  items,
  total,
  onPick,
}: {
  items: AnalyticsResponse['topCodes'];
  total: number;
  onPick: (id: string) => void;
}) {
  const shares = sharePercents(
    items.map((i) => i.count),
    total,
  );
  return (
    <Card as="section" padding="none" aria-labelledby="top-codes-title">
      <div className="px-5 pb-2 pt-5 sm:px-6">
        <h2 id="top-codes-title" className="font-sans text-base font-semibold text-ink">
          Top codes
        </h2>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] text-left text-sm">
          <thead className="text-muted">
            <tr className="border-b border-line">
              <th scope="col" className="w-12 px-5 py-2 font-semibold sm:px-6">
                #
              </th>
              <th scope="col" className="px-3 py-2 font-semibold">
                Code
              </th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Scans
              </th>
              <th scope="col" className="px-5 py-2 text-right font-semibold sm:px-6">
                Share
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((c, i) => (
              <tr key={c.id} className="border-b border-line last:border-0">
                <td className="tabular px-5 py-2.5 text-muted sm:px-6">{i + 1}</td>
                <th scope="row" className="px-3 py-2.5 font-normal">
                  <button
                    type="button"
                    onClick={() => onPick(c.id)}
                    className="min-h-11 text-left font-medium text-accent underline-offset-2 hover:text-accent-ink hover:underline sm:min-h-0"
                  >
                    {c.name}
                  </button>
                </th>
                <td className="tabular px-3 py-2.5 text-right text-ink">{formatNumber(c.count)}</td>
                <td className="tabular px-5 py-2.5 text-right text-body sm:px-6">{shares[i]}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function LoadingState() {
  return (
    <div aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only" role="status">
        Loading analytics
      </span>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-card border border-line bg-surface px-5 py-4">
            <Skeleton width="40%" height={14} />
            <Skeleton width="60%" height={30} />
          </div>
        ))}
      </div>
      <Card>
        <Skeleton height={260} />
      </Card>
    </div>
  );
}

function NoScans({ hasCodes, filtered }: { hasCodes: boolean; filtered: boolean }) {
  if (!hasCodes) {
    return (
      <Card>
        <EmptyState
          icon="chart"
          title="No dynamic codes yet"
          description="Analytics track dynamic codes. Create one, then scan it with your phone to see it here."
          action={
            <LinkButton to={paths.newCode()} leftIcon="plus">
              Create a QR code
            </LinkButton>
          }
        />
      </Card>
    );
  }
  return (
    <Card>
      <EmptyState
        icon="chart"
        title={filtered ? 'No scans for this code yet' : 'No scans in this period'}
        description={
          <>
            Scan your code with your phone to see it here. Scans show up within a minute.{' '}
            <Link to={paths.codes}>Go to your codes</Link>
          </>
        }
      />
    </Card>
  );
}
