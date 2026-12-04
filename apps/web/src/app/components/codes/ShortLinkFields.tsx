/**
 * "Short link" controls of a dynamic code: which domain it uses (customDomain) and a custom ending (customSlug).
 * Used by the new-code wizard (Content step) and the code detail page (Content tab). Plans without either feature
 * see a one-line upsell instead.
 */
import type { Domain, DomainsResponse } from '@qrforge/shared/api';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, queryKeys } from '../../api/client';
import { paths } from '../../router';
import { openUpgradeDialog } from '../../shell/upgrade';
import { Field, Icon, Input, Select, type SelectOption } from '../../ui';
import { displayShortUrl } from './codeList';
import {
  defaultShortHost,
  shortBaseFor,
  type ShortLinkChoice,
  type ShortLinkErrors,
  type ShortLinkPermissions,
} from './shortLink';

/** GET /domains, shared with the Domains page cache. Only fetched when the plan has custom domains. */
export function useWorkspaceDomains(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.domains,
    queryFn: ({ signal }) => api.get<DomainsResponse>('/domains', undefined, { signal }),
    enabled,
    staleTime: 60_000,
  });
}

export function domainOptions(domains: readonly Domain[], current?: string | null): SelectOption[] {
  const options: SelectOption[] = [{ value: '', label: `${defaultShortHost()} (our short domain)` }];
  for (const d of domains) {
    if (d.status === 'active') options.push({ value: d.id, label: d.hostname });
    else if (d.id === current) options.push({ value: d.id, label: `${d.hostname} (not connected)` });
  }
  return options;
}

export function ShortLinkFields({
  value,
  onChange,
  perms,
  domains,
  domainsLoading,
  errors = {},
  disabled,
  slugRequired,
  savedDomainId,
}: {
  value: ShortLinkChoice;
  onChange: (next: ShortLinkChoice) => void;
  perms: ShortLinkPermissions;
  /** All workspace domains (only connected ones are offered, plus the code's current one). */
  domains: readonly Domain[];
  domainsLoading?: boolean;
  errors?: ShortLinkErrors;
  disabled?: boolean;
  /** Detail page: a saved code always has an ending. */
  slugRequired?: boolean;
  /** Detail page: the code's current domain, kept in the list even when it is not connected any more. */
  savedDomainId?: string | null;
}) {
  if (!perms.canDomain && !perms.canSlug) {
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-sm text-body">
        <Icon name="lock" size={16} className="text-muted" />
        Your own short domain and custom link endings are available on Professional.
        <button
          type="button"
          className="font-medium text-accent hover:text-accent-ink"
          onClick={() => openUpgradeDialog({ reason: 'feature', limit: 'customDomain' })}
        >
          See Professional
        </button>
      </p>
    );
  }

  const options = domainOptions(domains, savedDomainId ?? value.domainId);
  const base = shortBaseFor(value.domainId, domains);
  const ending = value.slug.trim();

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {perms.canDomain &&
          (options.length > 1 ? (
            <Field label="Domain" error={errors.domainId}>
              <Select
                value={value.domainId}
                disabled={disabled || domainsLoading}
                onChange={(e) => onChange({ ...value, domainId: e.target.value })}
                options={options}
              />
            </Field>
          ) : (
            <div className="flex flex-col gap-1.5">
              <p className="m-0 text-sm font-semibold text-ink">Domain</p>
              <p className="m-0 text-[13px] leading-snug text-muted">
                {domainsLoading ? (
                  'Loading your domains…'
                ) : (
                  <>
                    No domain of yours is connected yet.{' '}
                    <Link to={paths.domains}>Add one on the Domains page</Link> to use it here.
                  </>
                )}
              </p>
              {errors.domainId && <p className="m-0 text-[13px] text-danger">{errors.domainId}</p>}
            </div>
          ))}
        {perms.canSlug && (
          <Field
            label="Link ending"
            hint={
              slugRequired
                ? '3–32 letters, numbers, - or _.'
                : 'Optional. Leave it empty for a random ending. 3–32 letters, numbers, - or _.'
            }
            error={errors.slug}
          >
            <Input
              value={value.slug}
              maxLength={32}
              placeholder="spring-menu"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              onChange={(e) => onChange({ ...value, slug: e.target.value.replace(/\s+/g, '-') })}
            />
          </Field>
        )}
      </div>
      <p className="m-0 min-w-0 break-all text-sm text-body">
        Short link:{' '}
        <span className="font-mono text-[13px] text-ink">
          {displayShortUrl(base)}/{ending || <span className="text-muted">random ending</span>}
        </span>
      </p>
    </div>
  );
}
