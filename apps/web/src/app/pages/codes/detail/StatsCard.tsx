/** Quick stats for a code with a link to the full analytics page (dynamic codes only; static codes aren't tracked). */
import { formatNumber, formatRelativeTime } from '@qrforge/shared';
import type { Code } from '@qrforge/shared/api';
import { describeRules } from '../../../components/rules/rulesForm';
import { paths } from '../../../router';
import { Card, Icon, LinkButton } from '../../../ui';

const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export function StatsCard({ code }: { code: Code }) {
  if (code.mode === 'static') {
    return (
      <Card padding="sm" as="section" aria-labelledby="stats-title" className="flex flex-col gap-2">
        <h2 id="stats-title" className="font-display text-base font-bold text-ink">
          Scans
        </h2>
        <p className="text-sm text-body">
          Static codes open their content directly on the phone, so scans can&apos;t be counted. Use a dynamic
          code when you want stats.
        </p>
        <p className="text-[13px] text-muted">Created {dateFmt.format(code.createdAt)}</p>
      </Card>
    );
  }
  const rules = describeRules(code.rules);
  return (
    <Card padding="sm" as="section" aria-labelledby="stats-title" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="stats-title" className="font-display text-base font-bold text-ink">
          Scans
        </h2>
        <span className="tabular font-display text-[28px] font-bold leading-none text-ink">
          {formatNumber(code.scanCount)}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Last scan</dt>
        <dd className="text-right text-ink">
          {code.lastScanAt ? formatRelativeTime(code.lastScanAt) : 'No scans yet'}
        </dd>
        <dt className="text-muted">Created</dt>
        <dd className="text-right text-ink">{dateFmt.format(code.createdAt)}</dd>
      </dl>
      {rules.length > 0 && (
        <ul
          className="flex flex-col gap-1 border-t border-line pt-3 text-[13px] text-body"
          aria-label="Active rules"
        >
          {rules.map((r) => (
            <li key={r} className="flex items-center gap-2">
              <Icon name="check" size={14} className="text-accent" />
              {r}
            </li>
          ))}
        </ul>
      )}
      <LinkButton to={paths.analytics(code.id)} variant="secondary" size="sm" leftIcon="chart">
        View analytics
      </LinkButton>
    </Card>
  );
}
