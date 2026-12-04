/**
 * Help & support: links to the help center and the contact form (static site pages), plus the user's tickets
 * (GET /support/tickets, paged) with their status. Each ticket opens its conversation (/support/:id).
 */
import {
  TICKET_TOPIC_LABELS,
  canUse,
  formatRelativeTime,
  type ListTicketsResponse,
  type TicketStatus,
} from '@qrforge/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, queryKeys } from '../../api/client';
import { paths } from '../../router';
import { ErrorState, useMeData } from '../../shell';
import {
  AnchorButton,
  Badge,
  Banner,
  Card,
  EmptyState,
  Icon,
  PageHeader,
  Pagination,
  Skeleton,
  cn,
  type BadgeTone,
  type IconName,
} from '../../ui';

const PAGE_SIZE = 20;

export const TICKET_STATUS_UI: Record<TicketStatus, { label: string; tone: BadgeTone; hint: string }> = {
  open: { label: 'Open', tone: 'warning', hint: 'We have it and will reply soon.' },
  pending: { label: 'Waiting for you', tone: 'info', hint: 'We replied. Open it to answer.' },
  closed: { label: 'Closed', tone: 'neutral', hint: 'Solved. Write again to reopen it.' },
};

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function SupportPage() {
  const me = useMeData();
  const priority = canUse(me.plan, 'prioritySupport');
  const [page, setPage] = useState(1);

  const tickets = useQuery({
    queryKey: [...queryKeys.tickets, { page }],
    queryFn: ({ signal }) =>
      api.get<ListTicketsResponse>('/support/tickets', { page, pageSize: PAGE_SIZE }, { signal }),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Help & support" description="Find an answer, or ask us. A real person replies." />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <HelpLink
          href="/help"
          icon="help"
          title="Help center"
          text="Short guides on creating, designing, printing and tracking codes."
          cta="Browse the guides"
        />
        <HelpLink
          href="/help/contact"
          icon="mail"
          title="Contact support"
          text={
            priority
              ? 'Your plan includes priority support. We reply within one business day.'
              : 'Tell us what went wrong and we will get back to you by email.'
          }
          cta="Send us a message"
        />
      </div>

      {priority && (
        <Banner tone="success" icon="star" title="Priority support is on">
          Your messages go to the front of the queue.
        </Banner>
      )}

      <Card as="section" padding="none" aria-labelledby="tickets-title">
        <div className="px-5 pb-2 pt-5 sm:px-6">
          <h2 id="tickets-title" className="font-display text-lg font-bold text-ink">
            Your messages
          </h2>
          <p className="mt-1 text-sm text-muted">
            Messages you sent from {me.user.email}. Open one to see our replies or answer.
          </p>
        </div>

        {tickets.isPending ? (
          <div className="flex flex-col gap-3 px-5 py-4 sm:px-6" aria-busy="true">
            <Skeleton height={48} />
            <Skeleton height={48} />
          </div>
        ) : tickets.isError ? (
          <ErrorState
            error={tickets.error}
            onRetry={() => void tickets.refetch()}
            title="Could not load your messages"
          />
        ) : tickets.data.items.length === 0 ? (
          <EmptyState
            compact
            icon="inbox"
            title="No messages yet"
            description="When you contact us, your messages show up here with their status."
          />
        ) : (
          <>
            <ul className={cn('m-0 list-none p-0', tickets.isPlaceholderData && 'opacity-60')}>
              {tickets.data.items.map((t) => {
                const status = TICKET_STATUS_UI[t.status];
                return (
                  <li key={t.id} className="flex flex-col gap-1.5 border-t border-line px-5 py-4 sm:px-6">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={paths.supportTicket(t.id)} className="font-semibold text-ink">
                        {TICKET_TOPIC_LABELS[t.topic] ?? t.topic}
                      </Link>
                      <Badge tone={status.tone}>{status.label}</Badge>
                      {t.priority === 'high' && <Badge tone="accent">Priority</Badge>}
                    </div>
                    <p className="line-clamp-2 text-[15px] text-body">{t.preview}</p>
                    <p className="text-[13px] text-muted">
                      Sent {DATE.format(t.createdAt)} · updated {formatRelativeTime(t.updatedAt)} ·{' '}
                      {status.hint}
                    </p>
                  </li>
                );
              })}
            </ul>
            {tickets.data.total > PAGE_SIZE && (
              <Pagination
                className="border-t border-line px-5 py-4 sm:px-6"
                page={page}
                pageSize={PAGE_SIZE}
                total={tickets.data.total}
                onPageChange={setPage}
                noun="messages"
              />
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function HelpLink({
  href,
  icon,
  title,
  text,
  cta,
}: {
  href: string;
  icon: IconName;
  title: string;
  text: string;
  cta: string;
}) {
  return (
    <Card className="flex flex-col items-start gap-3">
      <span className="inline-flex h-10 w-10 items-center justify-center rounded-control bg-accent-soft text-accent-ink">
        <Icon name={icon} size={20} />
      </span>
      <div>
        <h2 className="font-sans text-base font-semibold text-ink">{title}</h2>
        <p className="mt-1 text-[15px] text-body">{text}</p>
      </div>
      <AnchorButton href={href} variant="secondary" size="sm" rightIcon="arrow-right">
        {cta}
      </AnchorButton>
    </Card>
  );
}
