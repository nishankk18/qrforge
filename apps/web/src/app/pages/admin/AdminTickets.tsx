/**
 * Admin tickets: status filter + list, and a thread view with reply (emails the customer), status changes and
 * the attachment. Everything in a ticket is customer input: rendered as text only, links only for http(s).
 */
import {
  TICKET_STATUSES,
  TICKET_TOPIC_LABELS,
  TicketReplyInputSchema,
  formatRelativeTime,
  issuesToFields,
  type AdminTicketDetail as AdminTicketData,
  type AdminTicketsResponse,
  type TicketStatus,
} from '@qrforge/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorMessage, queryKeys } from '../../api/client';
import { ErrorState } from '../../shell';
import {
  Badge,
  Button,
  Card,
  Chip,
  EmptyState,
  Field,
  Icon,
  PageSpinner,
  Pagination,
  Select,
  Skeleton,
  Textarea,
  cn,
  useToast,
} from '../../ui';
import { TICKET_STATUS_UI } from '../support/SupportPage';
import { DATE_TIME, safeHref, useListParams } from './common';

const PAGE_SIZE = 25;

const ADMIN_STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open',
  pending: 'Waiting for customer',
  closed: 'Closed',
};

export function AdminTicketsList() {
  const { page, values, set } = useListParams(['status']);
  const status = (TICKET_STATUSES as readonly string[]).includes(values.status)
    ? (values.status as TicketStatus)
    : undefined;

  const tickets = useQuery({
    queryKey: queryKeys.admin('tickets', { status, page }),
    queryFn: ({ signal }) =>
      api.get<AdminTicketsResponse>('/admin/tickets', { status, page, pageSize: PAGE_SIZE }, { signal }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-2">
        <Chip selected={!status} onClick={() => set({ status: null, page: null })}>
          All
        </Chip>
        {TICKET_STATUSES.map((s) => (
          <Chip key={s} selected={status === s} onClick={() => set({ status: s, page: null })}>
            {ADMIN_STATUS_LABEL[s]}
          </Chip>
        ))}
      </div>
      {tickets.isError ? (
        <ErrorState
          error={tickets.error}
          onRetry={() => void tickets.refetch()}
          title="Could not load tickets"
        />
      ) : (
        <Card padding="none" className={cn(tickets.isPlaceholderData && 'opacity-60')}>
          {tickets.isPending ? (
            <div className="flex flex-col gap-3 p-5" aria-busy="true">
              <Skeleton height={56} />
              <Skeleton height={56} />
              <Skeleton height={56} />
            </div>
          ) : tickets.data.items.length === 0 ? (
            <EmptyState compact icon="inbox" title="No tickets here" />
          ) : (
            <ul className="m-0 list-none p-0">
              {tickets.data.items.map((t) => (
                <li key={t.id} className="border-b border-line last:border-0">
                  <Link
                    to={`/admin/tickets/${encodeURIComponent(t.id)}`}
                    className="flex flex-col gap-1 px-5 py-3.5 text-inherit no-underline hover:bg-paper-2"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">
                        {TICKET_TOPIC_LABELS[t.topic] ?? t.topic}
                      </span>
                      <Badge tone={TICKET_STATUS_UI[t.status].tone}>{ADMIN_STATUS_LABEL[t.status]}</Badge>
                      {t.priority === 'high' && (
                        <Badge tone="accent" icon="star">
                          Priority
                        </Badge>
                      )}
                      <span className="ml-auto text-[13px] text-muted">
                        {formatRelativeTime(t.updatedAt)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-body">
                      <span className="break-all">
                        {t.name} · {t.email}
                      </span>
                      <SenderBadge verified={t.emailVerified === true} />
                    </span>
                    <span className="line-clamp-2 text-[15px] text-body">{t.preview}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {tickets.data && tickets.data.total > 0 && (
            <Pagination
              className="border-t border-line px-5 py-3"
              page={page}
              pageSize={PAGE_SIZE}
              total={tickets.data.total}
              onPageChange={(p) => set({ page: p })}
              noun="tickets"
            />
          )}
        </Card>
      )}
    </div>
  );
}

/**
 * Whether the ticket email belongs to a signed-in account (verified) or was typed into the public form. Staff must
 * never disclose or change account details for an unverified sender.
 */
export function SenderBadge({ verified }: { verified: boolean }) {
  return verified ? (
    <Badge tone="success" icon="check">
      Signed-in account
    </Badge>
  ) : (
    <Badge tone="warning" icon="alert">
      Email not verified
    </Badge>
  );
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)(\?|$)/i;

export function AdminTicketDetail() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const key = queryKeys.admin('ticket', id);
  const [reply, setReply] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);

  const ticket = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api.get<AdminTicketData>(`/admin/tickets/${encodeURIComponent(id)}`, undefined, { signal }),
    enabled: !!id,
  });

  const onUpdated = (t: AdminTicketData) => {
    qc.setQueryData(key, t);
    void qc.invalidateQueries({ queryKey: queryKeys.admin('tickets') });
    void qc.invalidateQueries({ queryKey: queryKeys.admin('stats') });
  };

  const send = useMutation({
    mutationFn: (message: string) =>
      api.post<AdminTicketData>(`/admin/tickets/${encodeURIComponent(id)}/reply`, { message }),
    onSuccess: (t) => {
      onUpdated(t);
      setReply('');
      toast.success('Reply sent', `Emailed to ${t.email}.`);
    },
    onError: (err) => setReplyError(errorMessage(err)),
  });

  const setStatus = useMutation({
    mutationFn: (status: TicketStatus) =>
      api.patch<AdminTicketData>(`/admin/tickets/${encodeURIComponent(id)}`, { status }),
    onSuccess: (t) => {
      onUpdated(t);
      toast.success(`Marked as ${ADMIN_STATUS_LABEL[t.status].toLowerCase()}`);
    },
    onError: (err) => toast.error('Could not change the status', errorMessage(err)),
  });

  if (ticket.isPending) return <PageSpinner label="Loading ticket" />;
  if (ticket.isError)
    return (
      <ErrorState
        error={ticket.error}
        onRetry={() => void ticket.refetch()}
        title="Could not load this ticket"
      />
    );
  const t = ticket.data;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = TicketReplyInputSchema.safeParse({ message: reply });
    if (!parsed.success) {
      setReplyError(issuesToFields(parsed.error.issues).message ?? 'Write a reply');
      return;
    }
    setReplyError(null);
    send.mutate(parsed.data.message);
  };

  // The original message may or may not be repeated as the first thread entry.
  const thread =
    t.messages.length > 0 &&
    t.messages[0].author === 'customer' &&
    t.messages[0].body.trim() === t.message.trim()
      ? t.messages
      : [
          { id: 'original', author: 'customer' as const, body: t.message, createdAt: t.createdAt },
          ...t.messages,
        ];
  const codeHref = safeHref(t.codeLink);
  const attachmentHref = safeHref(t.attachmentUrl);

  return (
    <div className="flex flex-col gap-5">
      <Link to="/admin/tickets" className="inline-flex w-fit items-center gap-1 text-sm font-medium">
        ← All tickets
      </Link>

      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl font-bold text-ink">
                {TICKET_TOPIC_LABELS[t.topic] ?? t.topic}
              </h2>
              {t.priority === 'high' && (
                <Badge tone="accent" icon="star">
                  Priority
                </Badge>
              )}
            </div>
            <p className="mt-1 text-sm text-body">
              From {t.name} ·{' '}
              <a href={`mailto:${encodeURIComponent(t.email).replace(/%40/g, '@')}`}>{t.email}</a> ·{' '}
              {DATE_TIME.format(t.createdAt)}
            </p>
            <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <SenderBadge verified={t.emailVerified} />
              {t.userId ? (
                <span>
                  Account <span className="font-mono">{t.userId}</span>
                </span>
              ) : (
                <span>Sent from the public form. Don't share account details based on this email.</span>
              )}
              {t.orgId && (
                <Link to={`/admin/orgs/${encodeURIComponent(t.orgId)}`} className="whitespace-nowrap">
                  Open workspace
                </Link>
              )}
            </p>
          </div>
          <Field label="Status" className="w-full sm:w-56">
            <Select
              value={t.status}
              disabled={setStatus.isPending}
              onChange={(e) => setStatus.mutate(e.target.value as TicketStatus)}
            >
              {TICKET_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ADMIN_STATUS_LABEL[s]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {(t.codeLink || t.attachmentUrl) && (
          <dl className="m-0 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            {t.codeLink && (
              <div>
                <dt className="text-muted">Code link</dt>
                <dd className="m-0 break-all">
                  {codeHref ? (
                    <a href={codeHref} target="_blank" rel="noopener noreferrer nofollow">
                      {t.codeLink}
                    </a>
                  ) : (
                    <span className="text-body">{t.codeLink}</span>
                  )}
                  {codeHref && (
                    <Link
                      to={`/admin/codes?q=${encodeURIComponent(t.codeLink)}`}
                      className="ml-2 whitespace-nowrap"
                    >
                      Find code
                    </Link>
                  )}
                </dd>
              </div>
            )}
            {attachmentHref && (
              <div>
                <dt className="text-muted">Attachment</dt>
                <dd className="m-0 flex flex-col items-start gap-2">
                  <a
                    href={attachmentHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1"
                  >
                    <Icon name="external" size={16} />
                    Open attachment
                  </a>
                  {IMAGE_EXT.test(attachmentHref) && (
                    <img
                      src={attachmentHref}
                      alt="Screenshot attached by the customer"
                      className="max-h-64 max-w-full rounded-control border border-line object-contain"
                      loading="lazy"
                      referrerPolicy="no-referrer"
                    />
                  )}
                </dd>
              </div>
            )}
          </dl>
        )}
      </Card>

      <section aria-label="Conversation" className="flex flex-col gap-3">
        {thread.map((m) => (
          <article
            key={m.id}
            className={cn(
              'max-w-3xl rounded-card border px-4 py-3',
              m.author === 'staff'
                ? 'self-end border-accent/30 bg-accent-soft'
                : 'self-start border-line bg-surface',
            )}
          >
            <p className="mb-1 text-[13px] font-semibold text-muted">
              {m.author === 'staff' ? 'Support' : t.name} · {DATE_TIME.format(m.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words text-[15px] text-ink">{m.body}</p>
          </article>
        ))}
      </section>

      <Card as="section" aria-labelledby="reply-title">
        <h2 id="reply-title" className="mb-3 font-display text-lg font-bold text-ink">
          Reply
        </h2>
        <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
          <Field
            label="Message"
            labelHidden
            error={replyError}
            hint={`Sent by email to ${t.email}. The ticket moves to “Waiting for customer”.`}
          >
            <Textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={6} maxLength={10_000} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" leftIcon="mail" loading={send.isPending}>
              Send reply
            </Button>
            {t.status !== 'closed' && (
              <Button
                variant="secondary"
                disabled={setStatus.isPending}
                onClick={() => setStatus.mutate('closed')}
              >
                Close ticket
              </Button>
            )}
          </div>
        </form>
      </Card>
    </div>
  );
}
