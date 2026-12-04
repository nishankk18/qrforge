/** Shared pieces of the staff admin area: sub-navigation, badges, URL-state helpers. */
import { planName, type EffectivePlanId, type PlanSource } from '@qrforge/shared';
import { NavLink, useSearchParams } from 'react-router';
import { Badge, cn, type BadgeTone } from '../../ui';

export const ADMIN_LINKS = [
  { to: '/admin', label: 'Overview', end: true },
  { to: '/admin/orgs', label: 'Workspaces' },
  { to: '/admin/codes', label: 'Codes' },
  { to: '/admin/tickets', label: 'Tickets' },
  { to: '/admin/blocked-domains', label: 'Blocked domains' },
  { to: '/admin/files', label: 'Files' },
] as const;

export function AdminNav() {
  return (
    <nav
      aria-label="Admin sections"
      className="flex max-w-full gap-1 overflow-x-auto border-b border-line scrollbar-thin"
    >
      {ADMIN_LINKS.map((l) => (
        <NavLink
          key={l.to}
          to={l.to}
          end={'end' in l ? l.end : false}
          className={({ isActive }) =>
            cn(
              '-mb-px inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3.5 text-[15px] font-medium no-underline transition-colors',
              isActive ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink',
            )
          }
        >
          {l.label}
        </NavLink>
      ))}
    </nav>
  );
}

const PLAN_TONE: Record<EffectivePlanId, BadgeTone> = {
  none: 'danger',
  starter: 'neutral',
  advanced: 'success',
  professional: 'ink',
};

const SOURCE_LABEL: Record<PlanSource, string> = {
  trial: 'trial',
  subscription: 'paid',
  override: 'override',
  none: 'expired',
};

export function PlanBadge({ plan, source }: { plan: EffectivePlanId; source: PlanSource }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={PLAN_TONE[plan]}>{planName(plan)}</Badge>
      <span className="text-[13px] text-muted">{SOURCE_LABEL[source]}</span>
    </span>
  );
}

export const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
export const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** `?q=&page=` list state kept in the URL so admin views can be shared and survive reloads. */
export function useListParams(extra: string[] = []) {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const q = params.get('q') ?? '';
  const values = Object.fromEntries(extra.map((k) => [k, params.get(k) ?? ''])) as Record<string, string>;
  const set = (changes: Record<string, string | number | null>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(changes)) {
          if (v === null || v === '' || (k === 'page' && v === 1)) next.delete(k);
          else next.set(k, String(v));
        }
        return next;
      },
      { replace: true },
    );
  return { page, q, values, set };
}

/** http(s) links from user input only; anything else is shown as text. */
export function safeHref(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}
