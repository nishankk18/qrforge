/** Admin codes: search by slug, name or destination; block (with a reason) or unblock. */
import {
  BlockCodeInputSchema,
  QR_TYPES,
  formatNumber,
  issuesToFields,
  type AdminCodeSummary,
  type AdminCodesResponse,
} from '@qrforge/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, errorMessage, queryKeys } from '../../api/client';
import { ErrorState } from '../../shell';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  Field,
  Pagination,
  SearchInput,
  Skeleton,
  StatusBadge,
  Textarea,
  cn,
  useConfirm,
  useDebouncedValue,
  useToast,
} from '../../ui';
import { DATE, safeHref, useListParams } from './common';

const PAGE_SIZE = 25;

export function AdminCodes() {
  const { page, q, set } = useListParams();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [search, setSearch] = useState(q);
  const debounced = useDebouncedValue(search, 300);
  const [blocking, setBlocking] = useState<AdminCodeSummary | null>(null);
  useEffect(() => {
    if (debounced !== q) set({ q: debounced || null, page: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const codes = useQuery({
    queryKey: queryKeys.admin('codes', { q, page }),
    queryFn: ({ signal }) =>
      api.get<AdminCodesResponse>(
        '/admin/codes',
        { q: q || undefined, page, pageSize: PAGE_SIZE },
        { signal },
      ),
    placeholderData: keepPreviousData,
  });

  const unblock = useMutation({
    mutationFn: (id: string) => api.post<AdminCodeSummary>(`/admin/codes/${encodeURIComponent(id)}/unblock`),
    onSuccess: (c) => {
      toast.success(`${c.name} is unblocked`);
      void qc.invalidateQueries({ queryKey: queryKeys.admin('codes') });
    },
    onError: (err) => toast.error('Could not unblock the code', errorMessage(err)),
  });

  return (
    <div className="flex flex-col gap-4">
      <SearchInput
        value={search}
        onValueChange={setSearch}
        label="Search codes"
        placeholder="Search by slug, name or destination"
        className="sm:max-w-md"
      />
      {codes.isError ? (
        <ErrorState error={codes.error} onRetry={() => void codes.refetch()} title="Could not load codes" />
      ) : (
        <Card padding="none" className={cn(codes.isPlaceholderData && 'opacity-60')}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-left text-sm">
              <thead className="text-muted">
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2.5 font-semibold">
                    Code
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Destination
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-semibold">
                    Scans
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {codes.isPending
                  ? Array.from({ length: 5 }, (_, i) => (
                      <tr key={i} className="border-b border-line">
                        <td colSpan={5} className="px-5 py-3">
                          <Skeleton height={20} />
                        </td>
                      </tr>
                    ))
                  : codes.data.items.map((c) => {
                      const dest = safeHref(c.destination);
                      return (
                        <tr key={c.id} className="border-b border-line align-top last:border-0">
                          <th scope="row" className="px-5 py-3 font-normal">
                            <span className="font-semibold text-ink">{c.name}</span>
                            <span className="block text-[13px] text-muted">
                              {QR_TYPES[c.type]?.label ?? c.type} · {c.mode} ·{' '}
                              <Link to={`/admin/orgs/${encodeURIComponent(c.orgId)}`}>{c.orgName}</Link>
                            </span>
                            {c.shortUrl && (
                              <span className="block font-mono text-[12px] text-muted">{c.shortUrl}</span>
                            )}
                            {c.deletedAt && <span className="block text-[12px] text-warn-ink">In trash</span>}
                          </th>
                          <td className="max-w-80 px-3 py-3">
                            {dest ? (
                              <a
                                href={dest}
                                target="_blank"
                                rel="noopener noreferrer nofollow"
                                className="break-all"
                              >
                                {c.destination}
                              </a>
                            ) : (
                              <span className="break-all text-body">{c.destination || '—'}</span>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <StatusBadge status={c.status} />
                            {c.blockedReason && (
                              <span className="mt-1 block max-w-56 text-[13px] text-muted">
                                {c.blockedReason}
                              </span>
                            )}
                          </td>
                          <td className="tabular px-3 py-3 text-right">{formatNumber(c.scanCount)}</td>
                          <td className="px-5 py-3 text-right">
                            {c.status === 'blocked' ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={unblock.isPending && unblock.variables === c.id}
                                onClick={async () => {
                                  const ok = await confirm({
                                    title: `Unblock ${c.name}?`,
                                    message: 'Scans reach the destination again within a minute.',
                                    confirmLabel: 'Unblock',
                                  });
                                  if (ok) unblock.mutate(c.id);
                                }}
                              >
                                Unblock
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-danger hover:bg-danger-soft hover:text-danger"
                                onClick={() => setBlocking(c)}
                              >
                                Block
                              </Button>
                            )}
                            <span className="mt-1 block text-[12px] text-muted">
                              Created {DATE.format(c.createdAt)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
              </tbody>
            </table>
          </div>
          {codes.data && codes.data.items.length === 0 && (
            <EmptyState
              compact
              icon="search"
              title="No codes found"
              description={q ? `Nothing matches “${q}”.` : undefined}
            />
          )}
          {codes.data && (
            <Pagination
              className="border-t border-line px-5 py-3"
              page={page}
              pageSize={PAGE_SIZE}
              total={codes.data.total}
              onPageChange={(p) => set({ page: p })}
              noun="codes"
            />
          )}
        </Card>
      )}
      <BlockDialog code={blocking} onClose={() => setBlocking(null)} />
    </div>
  );
}

function BlockDialog({ code, onClose }: { code: AdminCodeSummary | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const block = useMutation({
    mutationFn: ({ id, reason: r }: { id: string; reason: string }) =>
      api.post<AdminCodeSummary>(`/admin/codes/${encodeURIComponent(id)}/block`, { reason: r }),
    onSuccess: (c) => {
      toast.success(`${c.name} is blocked`);
      void qc.invalidateQueries({ queryKey: queryKeys.admin('codes') });
      close();
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const close = () => {
    setReason('');
    setError(null);
    block.reset();
    onClose();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code) return;
    const parsed = BlockCodeInputSchema.safeParse({ reason });
    if (!parsed.success) {
      setError(issuesToFields(parsed.error.issues).reason ?? 'Give a reason');
      return;
    }
    block.mutate({ id: code.id, reason: parsed.data.reason });
  };

  return (
    <Dialog
      open={!!code}
      onClose={close}
      title={code ? `Block ${code.name}?` : 'Block code'}
      description="People who scan it see a “this code was blocked” page. The owner sees the reason in their dashboard."
      dismissible={!block.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={block.isPending}>
            Cancel
          </Button>
          <Button variant="danger" type="submit" form="block-form" loading={block.isPending}>
            Block code
          </Button>
        </>
      }
    >
      <form id="block-form" onSubmit={submit} noValidate>
        <Field
          label="Reason"
          error={error}
          hint="Shown to the code's owner. Keep it factual, e.g. “Phishing page”."
        >
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={300}
            autoFocus
          />
        </Field>
      </form>
    </Dialog>
  );
}
