/**
 * Custom short-link domains (Professional, `customDomain`). Add a hostname, copy the DNS records, check status,
 * delete. Existing domains stay listed after a downgrade so people can still see and remove them.
 */
import {
  AddDomainInputSchema,
  DOMAIN_CLAIM_DAYS,
  canUse,
  issuesToFields,
  type DnsRecord,
  type Domain,
  type DomainStatus,
  type DomainsResponse,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, errorMessage, fieldErrors, isApiError, queryKeys } from '../../api/client';
import { ErrorState, UpgradeCard, useHasRole, useMeData } from '../../shell';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CopyButton,
  EmptyState,
  Field,
  Icon,
  Input,
  PageHeader,
  PageSpinner,
  useConfirm,
  useToast,
  type BadgeTone,
} from '../../ui';

const STATUS: Record<DomainStatus, { label: string; tone: BadgeTone; help: string }> = {
  pending: {
    label: 'Waiting for DNS',
    tone: 'warning',
    help: 'Add the records below at your domain provider. Changes can take up to a few hours to show up.',
  },
  active: { label: 'Active', tone: 'success', help: 'New dynamic codes can use this domain.' },
  failed: {
    label: 'Not working',
    tone: 'danger',
    help: 'We could not verify the records. Check they match exactly, then check again.',
  },
};

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function DomainsPage() {
  const me = useMeData();
  const allowed = canUse(me.plan, 'customDomain');
  const isAdmin = useHasRole('admin');

  const domains = useQuery({
    queryKey: queryKeys.domains,
    queryFn: ({ signal }) => api.get<DomainsResponse>('/domains', undefined, { signal }),
  });

  if (domains.isPending) return <PageSpinner label="Loading domains" />;

  const items = domains.data?.items ?? [];
  const limit = domains.data?.limit ?? me.plan.limits.customDomains;
  const atLimit = items.length >= limit;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Domains"
        description="Use your own short link, like qr.yourbrand.com/menu, on dynamic codes."
        actions={
          <a href="/help/dynamic/custom-domain/" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium">
            <Icon name="help" size={16} />
            How to set up a domain
          </a>
        }
      />

      {domains.isError ? (
        <ErrorState
          error={domains.error}
          onRetry={() => void domains.refetch()}
          title="Could not load your domains"
        />
      ) : (
        <>
          {!allowed && (
            <UpgradeCard
              feature="customDomain"
              description="Your codes then show your brand in the link people see before they open it."
            />
          )}

          {allowed && isAdmin && !atLimit && <AddDomainCard />}
          {allowed && isAdmin && atLimit && (
            <p className="text-sm text-body">
              Your plan includes {limit} custom {limit === 1 ? 'domain' : 'domains'}. Delete one to add
              another.
            </p>
          )}
          {allowed && !isAdmin && (
            <p className="text-sm text-body">Only workspace admins can add or change domains.</p>
          )}

          {items.length === 0
            ? allowed && (
                <Card>
                  <EmptyState
                    icon="globe"
                    title="No domains yet"
                    description="Add a subdomain you own, like qr.yourbrand.com. We'll show you the DNS record to add."
                  />
                </Card>
              )
            : items.map((d) => (
                <DomainCard
                  key={d.id}
                  domain={d}
                  cnameTarget={domains.data.cnameTarget}
                  canManage={isAdmin}
                />
              ))}
        </>
      )}
    </div>
  );
}

function AddDomainCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const [hostname, setHostname] = useState('');
  const [error, setError] = useState<string | null>(null);

  const add = useMutation({
    mutationFn: (host: string) => api.post<Domain>('/domains', { hostname: host }),
    onSuccess: (d) => {
      toast.success(`${d.hostname} added`, 'Now add the DNS record below.');
      setHostname('');
      void qc.invalidateQueries({ queryKey: queryKeys.domains });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (err) => {
      if (isApiError(err) && err.isPlanError) return; // the upgrade dialog explains it
      setError(fieldErrors(err).hostname ?? errorMessage(err));
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = AddDomainInputSchema.safeParse({ hostname });
    if (!parsed.success) {
      setError(issuesToFields(parsed.error.issues).hostname ?? 'Enter a domain like qr.yourbrand.com');
      return;
    }
    setError(null);
    add.mutate(parsed.data.hostname);
  };

  return (
    <Card as="section" aria-labelledby="add-domain-title">
      <CardHeader
        title={<span id="add-domain-title">Add a domain</span>}
        description="Use a subdomain you don't use for anything else, like qr. or go."
      />
      <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-start" noValidate>
        <Field label="Domain" labelHidden error={error} className="flex-1">
          <Input
            value={hostname}
            onChange={(e) => setHostname(e.target.value)}
            placeholder="qr.yourbrand.com"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
          />
        </Field>
        <Button type="submit" leftIcon="plus" loading={add.isPending}>
          Add domain
        </Button>
      </form>
    </Card>
  );
}

function DomainCard({
  domain,
  cnameTarget,
  canManage,
}: {
  domain: Domain;
  cnameTarget: string;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const status = STATUS[domain.status] ?? STATUS.pending;
  const records: DnsRecord[] =
    domain.verification && domain.verification.length > 0
      ? domain.verification
      : [{ type: 'CNAME', name: domain.hostname, value: cnameTarget, purpose: 'Sends scans to us' }];

  const verify = useMutation({
    mutationFn: () => api.post<Domain>(`/domains/${encodeURIComponent(domain.id)}/verify`),
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: queryKeys.domains });
      if (d.status === 'active') toast.success(`${d.hostname} is working`);
      else if (d.status === 'failed') toast.error('The records are not right yet', STATUS.failed.help);
      else if (d.ownershipVerified === false)
        toast.info(
          "We can't see the ownership TXT record yet",
          'Add it exactly as shown. DNS changes can take up to a few hours to show up.',
        );
      else toast.info('Still waiting for DNS', 'This can take up to a few hours. Try again later.');
    },
    onError: (err) => toast.error('Could not check the domain', errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () => api.del(`/domains/${encodeURIComponent(domain.id)}`),
    onSuccess: () => {
      toast.success(`${domain.hostname} removed`);
      void qc.invalidateQueries({ queryKey: queryKeys.domains });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (err) => toast.error('Could not delete the domain', errorMessage(err)),
  });

  const onDelete = async () => {
    const ok = await confirm({
      title: `Delete ${domain.hostname}?`,
      message:
        'Codes that use this domain stop working until you point them at another link. Printed codes with this domain will show an error.',
      confirmLabel: 'Delete domain',
      tone: 'danger',
    });
    if (ok) remove.mutate();
  };

  return (
    <Card as="section" aria-labelledby={`domain-${domain.id}`} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={`domain-${domain.id}`} className="break-all font-mono text-lg font-medium text-ink">
              {domain.hostname}
            </h2>
            <Badge
              tone={status.tone}
              icon={domain.status === 'active' ? 'check' : domain.status === 'failed' ? 'alert' : 'clock'}
            >
              {status.label}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-body">{status.help}</p>
          {domain.status !== 'active' && domain.ownershipVerified !== undefined && (
            <p className="mt-1 flex items-start gap-1.5 text-[13px] text-body">
              <Icon
                name={domain.ownershipVerified ? 'check' : 'clock'}
                size={16}
                className={domain.ownershipVerified ? 'mt-px text-accent' : 'mt-px text-muted'}
              />
              <span>
                {domain.ownershipVerified
                  ? 'Ownership confirmed: we found your TXT record.'
                  : `Ownership not confirmed yet: add the TXT record below. Domains that stay unconfirmed are released after ${DOMAIN_CLAIM_DAYS} days.`}
              </span>
            </p>
          )}
          <p className="mt-0.5 text-[13px] text-muted">Added {DATE.format(domain.createdAt)}</p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {domain.status !== 'active' && (
              <Button
                variant="secondary"
                size="sm"
                leftIcon="refresh"
                loading={verify.isPending}
                onClick={() => verify.mutate()}
              >
                Check status
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              leftIcon="trash"
              className="text-danger hover:bg-danger-soft hover:text-danger"
              loading={remove.isPending}
              onClick={() => void onDelete()}
            >
              Delete
            </Button>
          </div>
        )}
      </div>

      {domain.status !== 'active' && (
        <div className="flex flex-col gap-2">
          <h3 className="font-sans text-sm font-semibold text-ink">DNS records to add</h3>
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full min-w-[620px] text-left text-sm">
              <thead className="bg-paper-2 text-muted">
                <tr>
                  <th scope="col" className="w-20 px-3 py-2 font-semibold">
                    Type
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Name
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Value
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    For
                  </th>
                </tr>
              </thead>
              <tbody>
                {records.map((r, i) => (
                  <tr key={`${r.type}:${r.name}:${i}`} className="border-t border-line align-middle">
                    <td className="px-3 py-2 font-mono text-[13px] font-medium text-ink">{r.type}</td>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-1">
                        <span className="break-all font-mono text-[13px] text-body">{r.name}</span>
                        <CopyButton value={r.name} iconOnly label={`Copy ${r.type} name`} />
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-1">
                        <span className="break-all font-mono text-[13px] text-body">{r.value}</span>
                        <CopyButton value={r.value} iconOnly label={`Copy ${r.type} value`} />
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[13px] text-muted">{r.purpose ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[13px] text-muted">
            Some providers want only the first part of the name (for example "qr" instead of "
            {domain.hostname}"). If your provider has a proxy option, turn it off for this record.
          </p>
        </div>
      )}
    </Card>
  );
}
