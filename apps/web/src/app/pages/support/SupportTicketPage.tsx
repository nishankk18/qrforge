/**
 * One support ticket for the customer (/app/support/:id): the conversation with our team and a reply box.
 * GET /support/tickets/:id (own tickets only) · POST /support/tickets/:id/messages {body} — a reply reopens the
 * ticket and emails support. Everything in the thread is rendered as plain text.
 */
import {
  CustomerTicketMessageInputSchema,
  TICKET_TOPIC_LABELS,
  issuesToFields,
  type TicketDetail,
  type TicketMessage,
} from '@qrforge/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, errorMessage, queryKeys } from '../../api/client';
import { paths } from '../../router';
import { ErrorState } from '../../shell';
import { Badge, Button, Card, Field, Icon, PageSpinner, Textarea, cn, usePageTitle, useToast } from '../../ui';
import { TICKET_STATUS_UI } from './SupportPage';

const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** The thread with the original message first (it may or may not be stored as the first thread entry). */
export function ticketThread(t: TicketDetail): TicketMessage[] {
  const first = t.messages[0];
  if (first && first.author === 'customer' && first.body.trim() === t.message.trim()) return t.messages;
  return [{ id: 'original', author: 'customer', body: t.message, createdAt: t.createdAt }, ...t.messages];
}

export default function SupportTicketPage() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const toast = useToast();
  const key = [...queryKeys.tickets, 'detail', id] as const;
  const [reply, setReply] = useState('');
  const [replyError, setReplyError] = useState<string | null>(null);

  const ticket = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api.get<TicketDetail>(`/support/tickets/${encodeURIComponent(id)}`, undefined, { signal }),
    enabled: !!id,
  });
  usePageTitle(ticket.data ? `${TICKET_TOPIC_LABELS[ticket.data.topic] ?? 'Message'} · Support` : 'Support');

  const send = useMutation({
    mutationFn: (body: string) =>
      api.post<TicketDetail>(`/support/tickets/${encodeURIComponent(id)}/messages`, { body }),
    onSuccess: (t) => {
      qc.setQueryData(key, t);
      void qc.invalidateQueries({ queryKey: queryKeys.tickets, exact: false });
      setReply('');
      toast.success('Message sent', 'We will reply by email.');
    },
    onError: (err) => setReplyError(errorMessage(err)),
  });

  if (ticket.isPending) return <PageSpinner label="Loading your message" />;
  if (ticket.isError) {
    return (
      <ErrorState error={ticket.error} onRetry={() => void ticket.refetch()} title="Could not load this message" />
    );
  }
  const t = ticket.data;
  const status = TICKET_STATUS_UI[t.status];

  const submit = (e: { preventDefault(): void }) => {
    e.preventDefault();
    const parsed = CustomerTicketMessageInputSchema.safeParse({ body: reply });
    if (!parsed.success) {
      setReplyError(issuesToFields(parsed.error.issues).body ?? 'Write a message');
      return;
    }
    setReplyError(null);
    send.mutate(parsed.data.body);
  };

  return (
    <div className="flex flex-col gap-5">
      <Link to={paths.support} className="inline-flex w-fit items-center gap-1 text-sm font-medium">
        ← Help & support
      </Link>

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-display text-2xl font-bold text-ink">{TICKET_TOPIC_LABELS[t.topic] ?? t.topic}</h1>
          <Badge tone={status.tone}>{status.label}</Badge>
          {t.priority === 'high' && <Badge tone="accent">Priority</Badge>}
        </div>
        <p className="text-sm text-muted">
          Sent {DATE_TIME.format(t.createdAt)} from {t.email} · Reference #{t.id.slice(0, 8)}
        </p>
        {(t.codeLink || t.attachmentUrl) && (
          <dl className="m-0 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            {t.codeLink && (
              <div>
                <dt className="text-muted">Code</dt>
                <dd className="m-0 break-all text-body">{t.codeLink}</dd>
              </div>
            )}
            {t.attachmentUrl && (
              <div>
                <dt className="text-muted">Screenshot</dt>
                <dd className="m-0">
                  <a
                    href={t.attachmentUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1"
                  >
                    <Icon name="external" size={16} />
                    Open screenshot
                  </a>
                </dd>
              </div>
            )}
          </dl>
        )}
      </Card>

      <section aria-label="Conversation" className="flex flex-col gap-3">
        {ticketThread(t).map((m) => (
          <article
            key={m.id}
            className={cn(
              'max-w-3xl rounded-card border px-4 py-3',
              m.author === 'staff' ? 'self-start border-accent/30 bg-accent-soft' : 'self-end border-line bg-surface',
            )}
          >
            <p className="mb-1 text-[13px] font-semibold text-muted">
              {m.author === 'staff' ? 'Support team' : 'You'} · {DATE_TIME.format(m.createdAt)}
            </p>
            <p className="whitespace-pre-wrap break-words text-[15px] text-ink">{m.body}</p>
          </article>
        ))}
      </section>

      <Card as="section" aria-labelledby="reply-title">
        <h2 id="reply-title" className="mb-1 font-display text-lg font-bold text-ink">
          {t.status === 'closed' ? 'Need more help?' : 'Reply'}
        </h2>
        <p className="mb-3 text-sm text-muted">
          {t.status === 'closed'
            ? 'This conversation is closed. Writing here opens it again.'
            : 'We read every message and reply by email.'}
        </p>
        <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
          <Field label="Your message" labelHidden error={replyError}>
            <Textarea
              value={reply}
              onChange={(e) => {
                setReply(e.target.value);
                if (replyError) setReplyError(null);
              }}
              rows={5}
              maxLength={5000}
            />
          </Field>
          <div>
            <Button type="submit" leftIcon="mail" loading={send.isPending}>
              Send message
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
