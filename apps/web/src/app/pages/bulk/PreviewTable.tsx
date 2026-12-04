/** Validated rows: ready vs needs fixing, with the exact problem per column. Paged so big files stay fast. */
import { QR_TYPES, formatNumber } from '@qrforge/shared';
import { useEffect, useMemo, useState } from 'react';
import type { BulkRow } from '../../lib/csv';
import { Badge, Chip, Icon, Pagination } from '../../ui';

const PAGE_SIZE = 50;

export type RowFilter = 'all' | 'ready' | 'problems';

export function PreviewTable({ rows }: { rows: readonly BulkRow[] }) {
  const [filter, setFilter] = useState<RowFilter>('all');
  const [page, setPage] = useState(1);
  const ready = rows.filter((r) => r.input).length;
  const problems = rows.length - ready;

  const visible = useMemo(
    () => rows.filter((r) => (filter === 'all' ? true : filter === 'ready' ? !!r.input : !r.input)),
    [rows, filter],
  );
  useEffect(() => setPage(1), [filter, rows]);
  const pageRows = visible.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Show rows" className="flex flex-wrap gap-2">
        <Chip selected={filter === 'all'} onClick={() => setFilter('all')} count={rows.length}>
          All rows
        </Chip>
        <Chip selected={filter === 'ready'} onClick={() => setFilter('ready')} count={ready}>
          Ready
        </Chip>
        <Chip selected={filter === 'problems'} onClick={() => setFilter('problems')} count={problems}>
          Need fixing
        </Chip>
      </div>
      <div className="overflow-x-auto rounded-card border border-line">
        <table className="w-full min-w-[760px] text-left text-sm">
          <caption className="sr-only">Rows from your file</caption>
          <thead className="bg-paper-2 text-muted">
            <tr>
              <th scope="col" className="w-16 px-3 py-2.5 font-semibold">
                Row
              </th>
              <th scope="col" className="px-3 py-2.5 font-semibold">
                Name
              </th>
              <th scope="col" className="px-3 py-2.5 font-semibold">
                Type
              </th>
              <th scope="col" className="px-3 py-2.5 font-semibold">
                Content
              </th>
              <th scope="col" className="px-3 py-2.5 font-semibold">
                Folder
              </th>
              <th scope="col" className="w-[34%] px-3 py-2.5 font-semibold">
                Status
              </th>
            </tr>
          </thead>
          <tbody>
            {pageRows.map((r) => (
              <tr key={r.index} className="border-t border-line align-top">
                <td className="tabular px-3 py-2.5 text-muted">{r.line}</td>
                <th scope="row" className="max-w-56 truncate px-3 py-2.5 font-medium text-ink">
                  {r.name || <span className="font-normal italic text-muted">No name</span>}
                </th>
                <td className="whitespace-nowrap px-3 py-2.5 text-body">
                  {r.type ? QR_TYPES[r.type].label : '—'}
                  {r.mode && <span className="ml-1 text-[13px] text-muted">· {r.mode}</span>}
                </td>
                <td className="max-w-64 truncate px-3 py-2.5 text-body" title={r.destination}>
                  {r.destination || '—'}
                </td>
                <td className="px-3 py-2.5 text-body">{r.folder ?? '—'}</td>
                <td className="px-3 py-2.5">
                  {r.input ? (
                    <Badge tone="success" icon="check">
                      Ready
                    </Badge>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-danger">
                      {r.errors.map((e) => (
                        <li key={`${e.column}:${e.message}`} className="flex items-start gap-1.5">
                          <Icon name="alert" size={14} className="mt-0.5" />
                          <span>
                            <span className="font-mono font-medium">{e.column}</span>: {e.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
            {pageRows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-muted">
                  {filter === 'problems' ? 'Every row is ready.' : 'No rows to show.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {visible.length > PAGE_SIZE && (
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={visible.length}
          onPageChange={setPage}
          noun="rows"
        />
      )}
      {problems > 0 && (
        <p className="text-[13px] text-muted">
          Fix the {formatNumber(problems)} {problems === 1 ? 'row' : 'rows'} in your file and upload it again,
          or create only the ready rows now.
        </p>
      )}
    </div>
  );
}
