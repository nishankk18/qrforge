/** Feedback tab (feedback codes): average rating + paginated list of answers from GET /codes/:id/feedback. */
import { formatNumber, formatRelativeTime } from '@qrforge/shared';
import type { FeedbackListResponse } from '@qrforge/shared/api';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, queryKeys, type ApiError } from '../../../api/client';
import { ErrorState } from '../../../shell';
import { EmptyState, Icon, Pagination, Skeleton } from '../../../ui';

const PAGE_SIZE = 20;

export function Stars({ rating, size = 18 }: { rating: number; size?: number }) {
  const rounded = Math.round(rating);
  return (
    <span
      className="inline-flex items-center gap-0.5 text-amber"
      role="img"
      aria-label={`${rating.toFixed(1)} out of 5`}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Icon
          key={n}
          name="star"
          size={size}
          fill={n <= rounded ? 'currentColor' : 'none'}
          className={n <= rounded ? 'text-amber' : 'text-line-2'}
        />
      ))}
    </span>
  );
}

export function FeedbackPanel({ codeId }: { codeId: string }) {
  const [page, setPage] = useState(1);
  const query = useQuery<FeedbackListResponse, ApiError>({
    queryKey: queryKeys.codeFeedback(codeId, { page }),
    queryFn: ({ signal }) =>
      api.get<FeedbackListResponse>(
        `/codes/${encodeURIComponent(codeId)}/feedback`,
        { page, pageSize: PAGE_SIZE },
        { signal },
      ),
    placeholderData: keepPreviousData,
  });

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton height={64} />
        <Skeleton height={80} />
        <Skeleton height={80} />
      </div>
    );
  }
  if (query.isError) {
    return (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} title="Could not load feedback" />
    );
  }

  const { items, total, average } = query.data;
  if (total === 0) {
    return (
      <EmptyState
        icon="star"
        title="No feedback yet"
        description="Answers show up here as soon as people send them from your feedback page."
        compact
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-paper-2 p-4">
        <span className="tabular font-display text-[34px] font-bold leading-none text-ink">
          {average !== null ? average.toFixed(1) : '—'}
        </span>
        <div className="flex flex-col gap-1">
          {average !== null && <Stars rating={average} />}
          <span className="text-sm text-muted">
            Average from {formatNumber(total)} answer{total === 1 ? '' : 's'}
          </span>
        </div>
      </div>
      <ul className="flex flex-col" aria-label="Feedback answers">
        {items.map((f) => (
          <li
            key={f.id}
            className="flex flex-col gap-1.5 border-b border-line py-4 first:pt-0 last:border-b-0"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Stars rating={f.rating} size={16} />
              <time className="text-[13px] text-muted" dateTime={new Date(f.createdAt).toISOString()}>
                {formatRelativeTime(f.createdAt)}
              </time>
            </div>
            {f.comment ? (
              <p className="whitespace-pre-line break-words text-[15px] text-ink">{f.comment}</p>
            ) : (
              <p className="text-sm italic text-muted">No comment</p>
            )}
            {f.email && (
              <a href={`mailto:${f.email}`} className="w-fit break-all text-sm">
                {f.email}
              </a>
            )}
          </li>
        ))}
      </ul>
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} onPageChange={setPage} noun="answers" />
    </div>
  );
}
