/**
 * Billing (docs/design/Pricing.dc.html inside the app): current plan, usage, monthly/yearly toggle (yearly first),
 * the three plans from the shared PLANS table, Polar checkout and the customer portal.
 *
 * - Choose plan → POST /billing/checkout → redirect to Polar. Polar sends people back to ?checkout=success; we then
 *   poll /api/me until the webhook has updated the plan (up to a minute).
 * - Orgs with a subscription that is still billing (active/trialing/past_due, including one cancelled at the period
 *   end) change plans in the Polar portal: a second checkout would create a second subscription, and the server
 *   refuses it with 409.
 * - 503 (Polar not configured on the server) → a friendly "payments aren't set up yet" message.
 * - Only admins and owners can start checkouts or open the portal; everyone else sees a read-only page.
 * - Plan ended (effective plan 'none'): the current-plan card becomes PlanEndedCard (ended on, the last UTC day the
 *   data is kept with the days left, what renewing brings back) and the plan cards are the way to renew. This page
 *   stays open while the rest of the dashboard is locked.
 */
import {
  BRAND,
  PLANS,
  PLAN_IDS,
  formatLimit,
  formatNumber,
  formatStorage,
  isSafeHttpUrl,
  type BillingInterval,
  type BillingResponse,
  type CheckoutResponse,
  type Me,
  type PlanId,
  type PlanInfo,
  type PortalResponse,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { api, errorMessage, isApiError, queryKeys } from '../../api/client';
import {
  DATA_DUE_TEXT,
  ErrorState,
  PLAN_ENDED_TITLE,
  codeCount,
  formatPlanDate,
  isPlanEnded,
  planEndDates,
  retentionPeriod,
  retentionStatus,
  useHasRole,
  useMeData,
} from '../../shell';
import {
  Badge,
  Banner,
  Button,
  Card,
  Icon,
  PageHeader,
  PageSpinner,
  ProgressBar,
  Spinner,
  cn,
  type BadgeTone,
} from '../../ui';
import {
  billedLine,
  formatUsd,
  hasActiveSubscription,
  isCurrentPlan,
  monthlyDisplayCents,
  planCtaLabel,
  planStatus,
  pricesFor,
  subscriptionEnding,
  yearlyDiscountPercent,
} from './pricing';

const PENDING_KEY = 'qf.checkout.pending';
const POLL_MS = 2500;
const POLL_TIMEOUT_MS = 60_000;

interface PendingCheckout {
  plan: PlanId;
  interval: BillingInterval;
  orgId: string;
}

function readPending(): PendingCheckout | null {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as PendingCheckout) : null;
  } catch {
    return null;
  }
}

function writePending(value: PendingCheckout | null) {
  try {
    if (value) sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    /* storage unavailable: polling falls back to "any subscription" */
  }
}

/** The plan the checkout was for is now active. */
function checkoutApplied(plan: PlanInfo, pending: PendingCheckout | null): boolean {
  if (plan.source !== 'subscription') return false;
  if (!pending) return true;
  return plan.plan === pending.plan;
}

/** Message for checkout/portal failures (503 = Polar not configured). */
function billingErrorText(err: unknown): string {
  if (isApiError(err) && err.status === 503) {
    return `Online payments aren't set up yet. Email ${BRAND.supportEmail} and we'll help you choose a plan.`;
  }
  return errorMessage(err);
}

export default function BillingPage() {
  const me = useMeData();
  const qc = useQueryClient();
  const canManage = useHasRole('admin');
  const [params, setParams] = useSearchParams();
  const [interval, setBillingInterval] = useState<BillingInterval>('year');
  const [actionError, setActionError] = useState<string | null>(null);

  const billing = useQuery({
    queryKey: queryKeys.billing,
    queryFn: ({ signal }) => api.get<BillingResponse>('/billing', undefined, { signal }),
  });

  // ── return from Polar: poll /me until the webhook has switched the plan ──
  const checkoutSuccess = params.get('checkout') === 'success';
  const [pending] = useState(() => {
    const p = readPending();
    return p && p.orgId === me.org.id ? p : null;
  });
  const [applied, setApplied] = useState(() => checkoutSuccess && checkoutApplied(me.plan, pending));
  const [timedOut, setTimedOut] = useState(false);
  const polling = checkoutSuccess && !applied && !timedOut;

  const poll = useQuery({
    queryKey: [...queryKeys.me, 'checkout-poll'],
    queryFn: () => api.get<Me>('/me', undefined, { silent: true }),
    enabled: polling,
    refetchInterval: polling ? POLL_MS : false,
    gcTime: 0,
  });

  useEffect(() => {
    if (!polling) return;
    const t = setTimeout(() => setTimedOut(true), POLL_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [polling]);

  useEffect(() => {
    if (!poll.data || applied) return;
    if (checkoutApplied(poll.data.plan, pending)) {
      qc.setQueryData(queryKeys.me, poll.data);
      void qc.invalidateQueries({ queryKey: queryKeys.billing });
      writePending(null);
      setApplied(true);
    }
  }, [poll.data, applied, pending, qc]);

  const dismissCheckout = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('checkout');
        return next;
      },
      { replace: true },
    );

  // ── actions ──
  const checkout = useMutation({
    mutationFn: (input: { plan: PlanId; interval: BillingInterval }) =>
      api.post<CheckoutResponse>('/billing/checkout', input, { silent: true }),
    onMutate: () => setActionError(null),
    onSuccess: (res, input) => {
      if (!res?.url || !isSafeHttpUrl(res.url)) {
        setActionError('We could not open the checkout. Please try again.');
        return;
      }
      writePending({ ...input, orgId: me.org.id });
      window.location.assign(res.url);
    },
    onError: (err) => setActionError(billingErrorText(err)),
  });

  const portal = useMutation({
    // the variable only records which button opened the portal (for its spinner)
    mutationFn: (_from: PlanId | 'header') =>
      api.post<PortalResponse>('/billing/portal', undefined, { silent: true }),
    onMutate: () => setActionError(null),
    onSuccess: (res) => {
      if (!res?.url || !isSafeHttpUrl(res.url)) {
        setActionError('We could not open the billing portal. Please try again.');
        return;
      }
      window.location.assign(res.url);
    },
    onError: (err) => setActionError(billingErrorText(err)),
  });

  if (billing.isPending) return <PageSpinner label="Loading billing" />;
  if (billing.isError) {
    return (
      <>
        <PageHeader title="Billing" />
        <ErrorState
          error={billing.error}
          onRetry={() => void billing.refetch()}
          title="Could not load billing"
        />
      </>
    );
  }

  const data = billing.data;
  // /me is refreshed by the poll; prefer it right after checkout
  const plan = applied ? (qc.getQueryData<Me>(queryKeys.me)?.plan ?? data.plan) : data.plan;
  const discount = yearlyDiscountPercent(data.prices);
  const busyPlan = checkout.isPending ? checkout.variables?.plan : null;
  // Includes a subscription cancelled at the period end: it still bills until then, so the server refuses a second
  // checkout and plan changes (or reopening it) happen in the portal.
  const subscribed = hasActiveSubscription(plan);
  const ending = subscriptionEnding(plan);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Billing"
        description="Your plan, payments and invoices."
        actions={
          canManage && data.portalAvailable ? (
            <Button
              variant="secondary"
              leftIcon="external"
              loading={portal.isPending && portal.variables === 'header'}
              disabled={portal.isPending}
              onClick={() => portal.mutate('header')}
            >
              Manage billing and invoices
            </Button>
          ) : undefined
        }
      />

      {checkoutSuccess && (
        <CheckoutStatus
          applied={applied}
          timedOut={timedOut}
          planName={PLANS[pending?.plan ?? (plan.plan === 'none' ? 'advanced' : plan.plan)].name}
          onDismiss={dismissCheckout}
        />
      )}

      {actionError && (
        <Banner tone="danger" title="That didn't work" onDismiss={() => setActionError(null)}>
          {actionError}
        </Banner>
      )}

      {canManage && !data.checkoutAvailable && (
        <Banner tone="info" title="Online payments aren't set up yet">
          Email <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a> and we'll help you choose a
          plan.
        </Banner>
      )}

      {isPlanEnded(plan) ? (
        <PlanEndedCard plan={plan} usage={me.usage} canManage={canManage} />
      ) : (
        <CurrentPlan plan={plan} usage={me.usage} />
      )}

      <section aria-labelledby="plans-title" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="plans-title" className="font-display text-xl font-bold text-ink">
              {isPlanEnded(plan) ? 'Choose a plan to renew' : 'Plans'}
            </h2>
            {!canManage && (
              <p className="mt-1 text-sm text-body">Only workspace owners and admins can change the plan.</p>
            )}
          </div>
          <IntervalToggle value={interval} onChange={setBillingInterval} discount={discount} />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-5">
          {PLAN_IDS.map((id) => {
            const prices = pricesFor(id, data.prices);
            const current = isCurrentPlan(plan, id, interval);
            // A running subscription changes plan in the Polar portal; a second checkout would double-bill.
            const viaPortal = subscribed && !current;
            return (
              <PlanCard
                key={id}
                id={id}
                priceCents={monthlyDisplayCents(prices, interval)}
                billed={billedLine(prices, interval)}
                current={current || (plan.plan === id && plan.source === 'trial')}
                currentLabel={plan.source === 'trial' ? 'On trial' : 'Your plan'}
                ctaLabel={planCtaLabel(plan, id, interval)}
                external={viaPortal}
                ctaHint={
                  viaPortal
                    ? data.portalAvailable
                      ? ending
                        ? 'Your subscription is set to end. Reopen it in the billing portal to change plans.'
                        : 'Opens the billing portal, where plan changes are made.'
                      : `Email ${BRAND.supportEmail} to change your plan.`
                    : undefined
                }
                disabled={
                  !canManage ||
                  current ||
                  (viaPortal
                    ? !data.portalAvailable || portal.isPending
                    : !data.checkoutAvailable || checkout.isPending)
                }
                loading={busyPlan === id || (portal.isPending && portal.variables === id)}
                onChoose={() => (viaPortal ? portal.mutate(id) : checkout.mutate({ plan: id, interval }))}
              />
            );
          })}
        </div>

        <p className="text-center text-[13px] text-muted">
          Payments, VAT and invoices are handled by Polar. Prices in USD. Sales tax or VAT is added at
          checkout where it applies.
        </p>
      </section>
    </div>
  );
}

// ───────────────────────── pieces ─────────────────────────

function CheckoutStatus({
  applied,
  timedOut,
  planName,
  onDismiss,
}: {
  applied: boolean;
  timedOut: boolean;
  planName: string;
  onDismiss: () => void;
}) {
  if (applied) {
    return (
      <Banner tone="success" title={`You're on ${planName} now`} onDismiss={onDismiss}>
        Thanks for your payment. Your receipt is on its way by email.
      </Banner>
    );
  }
  if (timedOut) {
    return (
      <Banner tone="info" title="Payment received" onDismiss={onDismiss}>
        Your plan can take a few minutes to update. Refresh this page in a moment. If it still looks wrong,
        email <a href={`mailto:${BRAND.supportEmail}`}>{BRAND.supportEmail}</a>.
      </Banner>
    );
  }
  return (
    <Banner tone="info" icon="clock" title="Thanks. We're updating your plan">
      <span className="inline-flex items-center gap-2">
        <Spinner size={14} label={null} />
        This usually takes a few seconds.
      </span>
    </Banner>
  );
}

const TONE_BADGE: Record<ReturnType<typeof planStatus>['tone'], BadgeTone> = {
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  info: 'info',
};

function CurrentPlan({ plan, usage }: { plan: PlanInfo; usage: Me['usage'] }) {
  const status = planStatus(plan);
  const badgeText = {
    trial: 'Trial',
    subscription:
      plan.subscription?.status === 'past_due'
        ? 'Payment due'
        : plan.subscription?.cancelAtPeriodEnd
          ? 'Cancelled'
          : 'Active',
    override: 'Set by our team',
    none: 'Expired',
  }[plan.source];
  const rows: {
    label: string;
    used: number;
    limit: number | null;
    format?: (n: number | null) => string;
  }[] = [
    { label: 'Dynamic codes', used: usage.dynamicCodes, limit: plan.limits.dynamicCodes },
    { label: 'Static codes', used: usage.staticCodes, limit: plan.limits.staticCodes },
    { label: 'Scans this month', used: usage.scansThisMonth, limit: plan.limits.scansPerMonth },
    { label: 'Team seats', used: usage.seats, limit: plan.limits.seats },
    {
      label: 'File storage',
      used: usage.storageBytes ?? 0,
      limit: plan.limits.storageBytes,
      format: formatStorage,
    },
  ];
  return (
    <Card as="section" aria-labelledby="current-plan-title" className="grid grid-cols-1 gap-6 md:grid-cols-2">
      <div className="flex flex-col gap-2">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-muted">Current plan</p>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="current-plan-title" className="font-display text-2xl font-bold text-ink">
            {status.title}
          </h2>
          <Badge tone={TONE_BADGE[status.tone]}>{badgeText}</Badge>
        </div>
        <p className="text-[15px] text-body">{status.detail}</p>
      </div>
      <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {rows.map((r) => {
          const ratio = r.limit ? r.used / r.limit : 0;
          const used = r.format ? r.format(r.used) : formatNumber(r.used);
          const limit = r.format ? r.format(r.limit) : formatLimit(r.limit);
          return (
            <div key={r.label} className="flex flex-col gap-1.5">
              <dt className="text-[13px] text-muted">{r.label}</dt>
              <dd className="m-0 flex flex-col gap-1.5">
                <span className="text-[15px] font-semibold text-ink">
                  {used}
                  <span className="font-normal text-muted"> of {limit}</span>
                </span>
                {r.limit !== null && r.limit > 0 && (
                  <ProgressBar
                    value={ratio}
                    label={`${r.label}: ${used} of ${limit}`}
                    tone={ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'amber' : 'accent'}
                  />
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}

/**
 * Current-plan card once the plan has ended: when it ended (only when that date is exact), the last day the data is
 * kept (a UTC day, with the days left) or that it is due for deletion, and what renewing brings back. The plan cards
 * below are the way to renew.
 */
export function PlanEndedCard({
  plan,
  usage,
  canManage,
  now = Date.now(),
}: {
  plan: PlanInfo;
  usage: Me['usage'];
  canManage: boolean;
  now?: number;
}) {
  const { endedAt } = planEndDates(plan);
  const retention = retentionStatus(plan, now);
  const facts: { label: string; value: ReactNode }[] = [];
  if (endedAt !== null) facts.push({ label: 'Ended on', value: formatPlanDate(endedAt) });
  if (retention.kind === 'due') {
    facts.push({ label: 'Data deletion', value: 'Due now' });
  } else {
    facts.push({
      label: 'Data kept until',
      value:
        retention.kind === 'kept' ? (
          <>
            The end of {formatPlanDate(retention.keptUntil)}
            <span className="font-normal text-muted"> · {retention.countdown}</span>
          </>
        ) : (
          `${retentionPeriod()} after the plan ended`
        ),
    });
  }
  facts.push({
    label: 'In this workspace',
    value: `${codeCount(usage.dynamicCodes, 'dynamic')} · ${codeCount(usage.staticCodes, 'static')}`,
  });

  return (
    <Card as="section" aria-labelledby="current-plan-title" className="flex flex-col gap-5 border-danger/40">
      <div className="flex flex-col gap-2">
        <p className="text-[13px] font-semibold uppercase tracking-wide text-muted">Current plan</p>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="current-plan-title" className="font-display text-2xl font-bold text-ink">
            {PLAN_ENDED_TITLE}
          </h2>
          <Badge tone="danger">Expired</Badge>
        </div>
        <p className="max-w-[70ch] text-[15px] text-body">
          Renew to switch everything back on right away: your dynamic codes work again with the same short
          links, your uploaded files are served again and the dashboard unlocks. Nothing needs reprinting.
        </p>
      </div>
      {retention.kind === 'due' && (
        <p className="flex items-start gap-2 rounded-card border border-danger/40 bg-danger-soft px-3.5 py-3 text-[15px] font-semibold leading-snug text-danger">
          <Icon name="alert" size={18} className="mt-px shrink-0" />
          {DATA_DUE_TEXT}
        </p>
      )}
      <dl className="m-0 grid grid-cols-1 gap-4 sm:grid-cols-3">
        {facts.map((f) => (
          <div key={f.label} className="flex flex-col gap-1">
            <dt className="text-[13px] text-muted">{f.label}</dt>
            <dd className="m-0 text-[15px] font-semibold text-ink">{f.value}</dd>
          </div>
        ))}
      </dl>
      {!canManage && (
        <p className="flex items-center gap-2 text-[15px] font-semibold text-ink">
          <Icon name="info" size={18} className="shrink-0" />
          Ask a workspace owner or admin to renew.
        </p>
      )}
    </Card>
  );
}

function IntervalToggle({
  value,
  onChange,
  discount,
}: {
  value: BillingInterval;
  onChange: (v: BillingInterval) => void;
  discount: number;
}) {
  const options: { id: BillingInterval; label: string }[] = [
    { id: 'year', label: discount > 0 ? `Yearly · save ${discount}%` : 'Yearly' },
    { id: 'month', label: 'Monthly' },
  ];
  return (
    <div role="radiogroup" aria-label="Billing period" className="flex rounded-[12px] bg-sand p-1">
      {options.map((o) => {
        const checked = value === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(o.id)}
            onKeyDown={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault();
                const next = o.id === 'year' ? 'month' : 'year';
                onChange(next);
                (
                  e.currentTarget.parentElement?.querySelector(
                    `[data-interval="${next}"]`,
                  ) as HTMLElement | null
                )?.focus();
              }
            }}
            data-interval={o.id}
            className={cn(
              'min-h-11 rounded-[9px] px-4 text-[15px] transition-colors sm:min-h-10',
              checked
                ? 'bg-surface font-semibold text-ink shadow-card'
                : 'font-medium text-body hover:text-ink',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function PlanCard({
  id,
  priceCents,
  billed,
  current,
  currentLabel,
  ctaLabel,
  external,
  ctaHint,
  disabled,
  loading,
  onChoose,
}: {
  id: PlanId;
  priceCents: number;
  billed: string;
  current: boolean;
  currentLabel: string;
  ctaLabel: string;
  /** The button leaves the app (billing portal). */
  external?: boolean;
  ctaHint?: string;
  disabled: boolean;
  loading: boolean;
  onChoose: () => void;
}) {
  const def = PLANS[id];
  const dark = !!def.recommended;
  return (
    <article
      aria-labelledby={`plan-${id}`}
      className={cn(
        'flex flex-col gap-3.5 rounded-sheet p-6 sm:p-7',
        dark ? 'bg-ink text-white' : 'border border-line bg-surface text-ink',
        current && !dark && 'ring-2 ring-accent',
        current && dark && 'ring-2 ring-amber',
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 id={`plan-${id}`} className="font-sans text-2xl font-semibold">
          {def.name}
        </h3>
        {def.recommended && (
          <span className="rounded-full bg-amber px-2.5 py-1 text-xs font-semibold text-ink">
            Most popular
          </span>
        )}
        {current && (
          <span
            className={cn(
              'rounded-full px-2.5 py-1 text-xs font-semibold',
              dark ? 'bg-white text-ink' : 'bg-accent-soft text-accent-ink',
            )}
          >
            {currentLabel}
          </span>
        )}
      </div>
      <p className={cn('text-[15px]', dark ? 'text-nav-text' : 'text-muted')}>{def.tagline}</p>
      <p className="flex items-baseline gap-1.5">
        <span className="font-display text-5xl font-bold tracking-tight">{formatUsd(priceCents)}</span>
        <span className={cn('text-base', dark ? 'text-nav-text' : 'text-muted')}>/ month</span>
      </p>
      <p className={cn('min-h-5 text-sm', dark ? 'text-nav-text' : 'text-muted')}>{billed}</p>
      <Button
        size="lg"
        variant={dark ? 'amber' : 'primary'}
        fullWidth
        disabled={disabled}
        loading={loading}
        onClick={onChoose}
        rightIcon={external ? 'external' : undefined}
        aria-describedby={ctaHint ? `plan-${id}-hint` : undefined}
      >
        {ctaLabel}
      </Button>
      {ctaHint && (
        <p id={`plan-${id}-hint`} className={cn('-mt-1 text-[13px]', dark ? 'text-nav-text' : 'text-muted')}>
          {ctaHint}
        </p>
      )}
      <ul className="mt-2 flex list-none flex-col gap-3 p-0 text-[15px]">
        {def.highlights.map((h) => (
          <li key={h} className="flex items-start gap-2.5">
            <Icon
              name="check"
              size={18}
              strokeWidth={2.2}
              className={cn('mt-0.5', dark ? 'text-amber' : 'text-accent')}
            />
            <span>{h}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}
