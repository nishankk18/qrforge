/**
 * Codes list building blocks (docs/design/Dashboard.dc.html): list rows, grid cards, the row actions menu and
 * small display helpers (type tag, short link, thumbnail).
 */
import { QR_TYPES, formatNumber, formatRelativeTime, type QrTypeId } from '@qrforge/shared';
import type { CodeSummary } from '@qrforge/shared/api';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { paths } from '../../router';
import {
  Checkbox,
  CopyButton,
  Icon,
  Menu,
  Skeleton,
  StatusBadge,
  cn,
  type IconName,
  type MenuItem,
} from '../../ui';
import { isLegacyStatic } from '../../lib/codeModes';
import { QrPreview } from '../preview/QrPreview';
import { displayShortUrl } from './codeList';

export function TypeTag({ type, className }: { type: QrTypeId; className?: string }) {
  const meta = QR_TYPES[type];
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-body', className)}>
      <Icon name={meta.icon as IconName} size={16} className="text-muted" />
      <span className="truncate">{meta.label}</span>
    </span>
  );
}

/** Short link in mono with a copy button; "Static" for static codes. */
export function ShortLink({
  code,
  compact,
}: {
  code: Pick<CodeSummary, 'shortUrl' | 'mode'>;
  compact?: boolean;
}) {
  if (code.mode === 'static' || !code.shortUrl) {
    return <span className="text-sm text-muted">Static · no short link</span>;
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span className={cn('truncate font-mono text-[13px] text-body', compact && 'max-w-[11rem]')}>
        {displayShortUrl(code.shortUrl)}
      </span>
      <CopyButton value={code.shortUrl} iconOnly label="Copy short link" copiedLabel="Short link copied" />
    </span>
  );
}

export function CodeThumb({
  code,
  size,
}: {
  code: Pick<CodeSummary, 'qrPayload' | 'design' | 'name'>;
  size: number;
}) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-line bg-paper"
      style={{ width: size + 8, height: size + 8 }}
    >
      <QrPreview
        payload={code.qrPayload}
        design={code.design}
        size={size}
        label={`QR code for ${code.name}`}
      />
    </span>
  );
}

function metaLine(code: CodeSummary, folderName: string | undefined, trash: boolean): string {
  const parts: string[] = [];
  parts.push(folderName ?? 'No folder');
  if (trash && code.deletedAt) parts.push(`deleted ${formatRelativeTime(code.deletedAt)}`);
  else parts.push(`edited ${formatRelativeTime(code.updatedAt)}`);
  return parts.join(' · ');
}

export interface CodeItemProps {
  code: CodeSummary;
  folderName?: string;
  selectable: boolean;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  menuItems: MenuItem[];
  trash: boolean;
}

const ROW_GRID =
  'lg:grid lg:grid-cols-[28px_60px_minmax(0,2.2fr)_minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_44px] lg:gap-4';

/** Column labels for the list (hidden from screen readers — each row labels its own values). */
export function CodeListHeader({
  selectAll,
}: {
  /** Select-all checkbox for the current page. */
  selectAll?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'hidden items-center border-b border-line px-5 py-3 text-xs font-semibold uppercase tracking-[0.04em] text-muted',
        ROW_GRID,
      )}
    >
      <span className="flex items-center">{selectAll}</span>
      <span aria-hidden="true" />
      <span aria-hidden="true">Name</span>
      <span aria-hidden="true">Type</span>
      <span aria-hidden="true">Short link</span>
      <span aria-hidden="true">Scans</span>
      <span aria-hidden="true">Status</span>
      <span aria-hidden="true" />
    </div>
  );
}

export function CodeRow({
  code,
  folderName,
  selectable,
  selected,
  onSelectedChange,
  menuItems,
  trash,
}: CodeItemProps) {
  return (
    <li
      className={cn(
        'flex items-center gap-3 border-b border-[#EFECE4] px-3 py-3 last:border-b-0 sm:px-5',
        ROW_GRID,
        'lg:items-center',
        selected && 'bg-accent-soft/40',
      )}
    >
      <span className="flex w-7 shrink-0 items-center">
        {selectable && (
          <Checkbox
            label={`Select ${code.name}`}
            labelHidden
            checked={selected}
            onCheckedChange={onSelectedChange}
          />
        )}
      </span>
      <CodeThumb code={code} size={44} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link
          to={paths.code(code.id)}
          className="truncate text-[15px] font-semibold text-ink no-underline hover:text-accent-ink hover:underline"
        >
          {code.name}
        </Link>
        <span className="truncate text-[13px] text-muted">{metaLine(code, folderName, trash)}</span>
        {/* compact meta for small screens */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px] lg:hidden">
          <span className="min-[480px]:hidden">
            <StatusBadge status={code.status} mode={code.mode} />
          </span>
          <TypeTag type={code.type} />
          {code.mode === 'dynamic' && (
            <span className="tabular text-body">
              {formatNumber(code.scanCount)} scan{code.scanCount === 1 ? '' : 's'}
            </span>
          )}
        </span>
      </div>
      <span className="hidden text-[15px] lg:flex">
        <TypeTag type={code.type} />
      </span>
      <span className="hidden min-w-0 lg:flex">
        <ShortLink code={code} />
      </span>
      <span className="tabular hidden text-[15px] font-semibold text-ink lg:block">
        <span className="sr-only">Scans: </span>
        {code.mode === 'dynamic' ? formatNumber(code.scanCount) : '—'}
      </span>
      <span className="hidden shrink-0 min-[480px]:block">
        <StatusBadge status={code.status} mode={code.mode} />
      </span>
      <span className="flex shrink-0 justify-end">
        <Menu label={`Actions for ${code.name}`} items={menuItems} />
      </span>
    </li>
  );
}

export function CodeCard({
  code,
  folderName,
  selectable,
  selected,
  onSelectedChange,
  menuItems,
  trash,
}: CodeItemProps) {
  return (
    <li
      className={cn(
        'relative flex flex-col gap-3 rounded-card border bg-surface p-4',
        selected ? 'border-accent' : 'border-line',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="-my-2 flex min-h-11 items-center">
          {selectable && (
            <Checkbox
              label={`Select ${code.name}`}
              labelHidden
              checked={selected}
              onCheckedChange={onSelectedChange}
            />
          )}
        </span>
        <StatusBadge status={code.status} mode={code.mode} />
        <Menu label={`Actions for ${code.name}`} items={menuItems} className="-my-1 -mr-2" />
      </div>
      <Link
        to={paths.code(code.id)}
        className="mx-auto rounded-[10px] no-underline"
        aria-label={`Open ${code.name}`}
        tabIndex={-1}
      >
        <CodeThumb code={code} size={132} />
      </Link>
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          to={paths.code(code.id)}
          className="truncate text-[15px] font-semibold text-ink no-underline hover:text-accent-ink hover:underline"
        >
          {code.name}
        </Link>
        <span className="truncate text-[13px] text-muted">{metaLine(code, folderName, trash)}</span>
        <span className="flex items-center justify-between gap-2 text-[13px]">
          <TypeTag type={code.type} />
          {code.mode === 'dynamic' && (
            <span className="tabular font-semibold text-ink">
              {formatNumber(code.scanCount)} <span className="font-normal text-muted">scans</span>
            </span>
          )}
        </span>
        <ShortLink code={code} compact />
      </div>
    </li>
  );
}

/** Loading placeholders for the list / grid. */
export function CodeListSkeleton({ view, rows = 6 }: { view: 'list' | 'grid'; rows?: number }) {
  if (view === 'grid') {
    return (
      <ul
        aria-hidden="true"
        className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
      >
        {Array.from({ length: rows }, (_, i) => (
          <li key={i} className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
            <Skeleton height={140} width={140} className="mx-auto" />
            <Skeleton height={14} width="70%" />
            <Skeleton height={12} width="45%" />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <ul aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-4 border-b border-[#EFECE4] px-5 py-4 last:border-b-0">
          <Skeleton height={52} width={52} />
          <span className="flex flex-1 flex-col gap-2">
            <Skeleton height={14} width="40%" />
            <Skeleton height={12} width="25%" />
          </span>
          <Skeleton height={22} width={60} rounded="full" />
        </li>
      ))}
    </ul>
  );
}

/** Row menu for a code (list, grid). */
export function buildCodeMenu(
  code: CodeSummary,
  opts: {
    trash: boolean;
    canEdit: boolean;
    onDownload: () => void;
    onDuplicate: () => void;
    onToggleStatus: () => void;
    onMove: () => void;
    onTrash: () => void;
    onRestore: () => void;
    onDeleteForever: () => void;
  },
): MenuItem[] {
  if (opts.trash) {
    return opts.canEdit
      ? [
          { label: 'Restore', icon: 'restore', onSelect: opts.onRestore },
          {
            label: 'Delete forever',
            icon: 'trash',
            danger: true,
            separatorBefore: true,
            onSelect: opts.onDeleteForever,
          },
        ]
      : [{ label: 'Only editors can restore codes', icon: 'lock', disabled: true }];
  }
  const items: MenuItem[] = [
    { label: opts.canEdit ? 'Edit' : 'View', icon: opts.canEdit ? 'edit' : 'eye', to: paths.code(code.id) },
  ];
  if (code.mode === 'dynamic') items.push({ label: 'Stats', icon: 'chart', to: paths.analytics(code.id) });
  items.push({ label: 'Download', icon: 'download', onSelect: opts.onDownload });
  if (!opts.canEdit) return items;
  // A static code of a link type can't be copied as static any more; its page offers "Make a dynamic copy".
  if (!isLegacyStatic(code)) items.push({ label: 'Duplicate', icon: 'copy', onSelect: opts.onDuplicate });
  if (code.mode === 'dynamic' && code.status !== 'blocked') {
    items.push(
      code.status === 'paused'
        ? { label: 'Activate', icon: 'play', onSelect: opts.onToggleStatus }
        : { label: 'Pause', icon: 'pause', onSelect: opts.onToggleStatus },
    );
  }
  items.push({ label: 'Move to folder', icon: 'folder', onSelect: opts.onMove });
  items.push({ label: 'Delete', icon: 'trash', danger: true, separatorBefore: true, onSelect: opts.onTrash });
  return items;
}
