/**
 * Codes list controls: folder chips (+ folder menu), filter panel, sort + list/grid toggle and the bulk bar.
 */
import { QR_MODES, QR_TYPES, QR_TYPE_IDS, canUse, type PlanInfo } from '@qrforge/shared';
import { CODE_SORTS, CODE_STATUSES, type CodeSort, type Folder } from '@qrforge/shared/api';
import { useId, useState, type ReactNode } from 'react';
import { openUpgradeDialog } from '../../shell';
import { Button, Chip, Field, IconButton, Input, Menu, Select, Skeleton, cn, type MenuItem } from '../../ui';
import { activeFilterCount, pluralCodes, type CodeListState } from './codeList';

export const SORT_LABELS: Record<CodeSort, string> = {
  updated: 'Last edited',
  created: 'Newest first',
  name: 'Name (A–Z)',
  scans: 'Most scans',
};

const STATUS_LABELS = { active: 'Active', paused: 'Paused', blocked: 'Blocked' } as const;
const MODE_LABELS = { static: 'Static', dynamic: 'Dynamic' } as const;

// ───────────────────────── folders ─────────────────────────

export function FolderBar({
  folders,
  loading,
  selected,
  onSelect,
  canEdit,
  plan,
  onCreate,
  onRename,
  onDelete,
}: {
  folders: Folder[];
  loading: boolean;
  /** Folder id, 'none' or null (all). */
  selected: string | null;
  onSelect: (folderId: string | null) => void;
  canEdit: boolean;
  plan: PlanInfo;
  onCreate: () => void;
  onRename: (folder: Folder) => void;
  onDelete: (folder: Folder) => void;
}) {
  const current = folders.find((f) => f.id === selected) ?? null;
  const canUseFolders = canUse(plan, 'folders');
  const menuItems: MenuItem[] = [
    {
      label: 'New folder',
      icon: 'folder-plus',
      onSelect: () =>
        canUseFolders ? onCreate() : openUpgradeDialog({ reason: 'feature', limit: 'folders' }),
    },
  ];
  if (current) {
    menuItems.push(
      { label: `Rename “${current.name}”`, icon: 'edit', onSelect: () => onRename(current) },
      {
        label: `Delete “${current.name}”`,
        icon: 'trash',
        danger: true,
        separatorBefore: true,
        onSelect: () => onDelete(current),
      },
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div
        role="group"
        aria-label="Filter by folder"
        className="-mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 py-1 scrollbar-thin"
      >
        <Chip selected={selected === null} onClick={() => onSelect(null)}>
          All folders
        </Chip>
        {loading &&
          [72, 96, 64].map((w) => (
            <Skeleton key={w} width={w} height={36} rounded="full" className="shrink-0" />
          ))}
        {folders.map((f) => (
          <Chip key={f.id} selected={selected === f.id} count={f.codeCount} onClick={() => onSelect(f.id)}>
            {f.name}
          </Chip>
        ))}
        {folders.length > 0 && (
          <Chip selected={selected === 'none'} onClick={() => onSelect('none')}>
            No folder
          </Chip>
        )}
      </div>
      {canEdit && <Menu label="Folder options" icon="folder-plus" items={menuItems} />}
    </div>
  );
}

// ───────────────────────── filters ─────────────────────────

export function FilterToggle({
  state,
  open,
  onToggle,
  panelId,
}: {
  state: CodeListState;
  open: boolean;
  onToggle: () => void;
  panelId: string;
}) {
  const count = activeFilterCount(state);
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon="filter"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
    >
      Filters
      {count > 0 && (
        <span className="tabular rounded-full bg-ink px-1.5 py-0.5 text-[11px] leading-none text-white">
          <span className="sr-only">(</span>
          {count}
          <span className="sr-only"> active)</span>
        </span>
      )}
    </Button>
  );
}

export function FilterPanel({
  id,
  state,
  onChange,
  onClear,
}: {
  id: string;
  state: CodeListState;
  onChange: (patch: Partial<CodeListState>) => void;
  onClear: () => void;
}) {
  const [tag, setTag] = useState(state.tag);
  const commitTag = () => tag.trim() !== state.tag && onChange({ tag: tag.trim() });
  return (
    <section
      id={id}
      aria-label="Filters"
      className="grid grid-cols-1 gap-4 rounded-card border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] lg:items-end"
    >
      <Field label="Type">
        <Select
          value={state.type ?? ''}
          onChange={(e) => onChange({ type: (e.target.value || null) as CodeListState['type'] })}
        >
          <option value="">All types</option>
          {QR_TYPE_IDS.map((t) => (
            <option key={t} value={t}>
              {QR_TYPES[t].label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Mode">
        <Select
          value={state.mode ?? ''}
          onChange={(e) => onChange({ mode: (e.target.value || null) as CodeListState['mode'] })}
        >
          <option value="">Static and dynamic</option>
          {QR_MODES.map((m) => (
            <option key={m} value={m}>
              {MODE_LABELS[m]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Status">
        <Select
          value={state.status ?? ''}
          onChange={(e) => onChange({ status: (e.target.value || null) as CodeListState['status'] })}
        >
          <option value="">Any status</option>
          {CODE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Tag">
        <Input
          value={tag}
          maxLength={32}
          placeholder="e.g. print"
          onChange={(e) => setTag(e.target.value)}
          onBlur={commitTag}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitTag();
            }
          }}
        />
      </Field>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setTag('');
          onClear();
        }}
        disabled={activeFilterCount(state) === 0}
        className="justify-self-start"
      >
        Clear filters
      </Button>
    </section>
  );
}

export function SortSelect({ value, onChange }: { value: CodeSort; onChange: (sort: CodeSort) => void }) {
  const id = `sort${useId().replace(/:/g, '')}`;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="whitespace-nowrap text-sm text-muted">
        Sort by
      </label>
      <Select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as CodeSort)}
        className="h-11 sm:h-9"
      >
        {CODE_SORTS.map((s) => (
          <option key={s} value={s}>
            {SORT_LABELS[s]}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function ViewToggle({
  view,
  onChange,
}: {
  view: 'list' | 'grid';
  onChange: (v: 'list' | 'grid') => void;
}) {
  return (
    <div
      role="group"
      aria-label="Layout"
      className="flex rounded-control border border-line-2 bg-surface p-0.5"
    >
      <IconButton
        label="List view"
        icon="list"
        size="sm"
        aria-pressed={view === 'list'}
        onClick={() => onChange('list')}
        className={cn(view === 'list' && 'bg-sand')}
      />
      <IconButton
        label="Grid view"
        icon="qr"
        size="sm"
        aria-pressed={view === 'grid'}
        onClick={() => onChange('grid')}
        className={cn(view === 'grid' && 'bg-sand')}
      />
    </div>
  );
}

// ───────────────────────── bulk bar ─────────────────────────

export function BulkBar({
  count,
  onClear,
  children,
}: {
  count: number;
  onClear: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role="region"
      aria-label="Actions for selected codes"
      className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-card border border-accent/40 bg-accent-soft px-3 py-2 shadow-pop nav:top-4"
    >
      <span className="px-1 text-sm font-semibold text-accent-ink" aria-live="polite">
        {pluralCodes(count)} selected
      </span>
      <div className="flex flex-1 flex-wrap items-center gap-1.5">{children}</div>
      <Button variant="ghost" size="sm" onClick={onClear}>
        Clear selection
      </Button>
    </div>
  );
}
