/**
 * Admin blocked domains: destinations on these hosts are rejected when codes are created or edited, and adding a
 * domain also blocks the live dynamic codes that already point there (the count is shown after adding).
 */
import {
  AddBlockedDomainInputSchema,
  issuesToFields,
  type AddBlockedDomainResponse,
  type BlockedDomainsResponse,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, errorMessage, fieldErrors, queryKeys } from '../../api/client';
import { ErrorState } from '../../shell';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  PageSpinner,
  useConfirm,
  useToast,
} from '../../ui';
import { DATE } from './common';

export function AdminBlockedDomains() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const key = queryKeys.admin('blocked-domains');
  const [hostname, setHostname] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lastResult, setLastResult] = useState<AddBlockedDomainResponse | null>(null);

  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.get<BlockedDomainsResponse>('/admin/blocked-domains', undefined, { signal }),
  });

  const add = useMutation({
    mutationFn: (body: { hostname: string; reason?: string }) =>
      api.post<AddBlockedDomainResponse>('/admin/blocked-domains', body),
    onSuccess: (d) => {
      setLastResult(d);
      toast.success(
        `${d.hostname} is blocked`,
        d.blockedCodes > 0
          ? `${d.blockedCodes} existing ${d.blockedCodes === 1 ? 'code was' : 'codes were'} blocked too.`
          : 'No existing codes pointed there.',
      );
      void qc.invalidateQueries({ queryKey: queryKeys.admin('codes') });
      setHostname('');
      setReason('');
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => {
      const f = fieldErrors(err);
      setErrors(Object.keys(f).length ? f : { hostname: errorMessage(err) });
    },
  });

  const remove = useMutation({
    mutationFn: (host: string) => api.del('/admin/blocked-domains', { hostname: host }),
    onSuccess: (_r, host) => {
      toast.success(`${host} is allowed again`);
      void qc.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.error('Could not remove the domain', errorMessage(err)),
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = AddBlockedDomainInputSchema.safeParse({ hostname, reason: reason || undefined });
    if (!parsed.success) {
      setErrors(issuesToFields(parsed.error.issues));
      return;
    }
    setErrors({});
    add.mutate(parsed.data);
  };

  if (list.isPending) return <PageSpinner label="Loading blocked domains" />;
  if (list.isError)
    return (
      <ErrorState
        error={list.error}
        onRetry={() => void list.refetch()}
        title="Could not load blocked domains"
      />
    );

  return (
    <div className="flex flex-col gap-5">
      <Card as="section" aria-labelledby="block-domain-title">
        <CardHeader
          title={<span id="block-domain-title">Block a domain</span>}
          description="New and edited codes can't point to this host or its subdomains. Live dynamic codes that already point there are blocked right away."
        />
        <form
          onSubmit={submit}
          className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start"
          noValidate
        >
          <Field label="Hostname" error={errors.hostname}>
            <Input
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              placeholder="bad.example"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Field>
          <Field label="Reason (optional)" error={errors.reason}>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              placeholder="Phishing"
            />
          </Field>
          <Button type="submit" className="sm:mt-[26px]" loading={add.isPending}>
            Block
          </Button>
        </form>
        {lastResult && (
          <p role="status" className="mt-3 text-sm text-body">
            <span className="font-mono text-[13px] text-ink">{lastResult.hostname}</span> blocked.{' '}
            {lastResult.blockedCodes > 0
              ? `${lastResult.blockedCodes} existing ${lastResult.blockedCodes === 1 ? 'code' : 'codes'} now show${lastResult.blockedCodes === 1 ? 's' : ''} the blocked page (reason “Blocked domain: ${lastResult.hostname}”).`
              : 'No existing codes pointed there.'}
          </p>
        )}
      </Card>

      <Card padding="none">
        {list.data.items.length === 0 ? (
          <EmptyState compact icon="shield" title="No blocked domains" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2.5 font-semibold">
                    Hostname
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Reason
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Added
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((d) => (
                  <tr key={d.hostname} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-3 font-mono text-[13px] font-medium text-ink">
                      {d.hostname}
                    </th>
                    <td className="px-3 py-3 text-body">{d.reason || '—'}</td>
                    <td className="px-3 py-3 text-body">{DATE.format(d.createdAt)}</td>
                    <td className="px-5 py-3 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={remove.isPending && remove.variables === d.hostname}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `Allow ${d.hostname} again?`,
                            message: 'Codes can point to it again.',
                            confirmLabel: 'Allow',
                          });
                          if (ok) remove.mutate(d.hostname);
                        }}
                      >
                        Remove
                      </Button>
                    </td>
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
