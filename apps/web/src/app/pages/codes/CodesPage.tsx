/**
 * Dashboard home = codes list (docs/design/Dashboard.dc.html): search + "New QR code", usage tiles, onboarding
 * checklist, folder chips, filters/sort/layout, list or grid of codes with row actions, multi-select bulk actions,
 * trash view, empty states and pagination. List state lives in the URL so views are linkable and survive reloads.
 */
import type { PlanInfo } from '@qrforge/shared';
import type { CodeSummary, Folder, Me } from '@qrforge/shared/api';
import { useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  CODES_PAGE_SIZE,
  TRASH_RETENTION_DAYS,
  clearFilters,
  isFiltered,
  listStateToQuery,
  listStateToSearch,
  parseListState,
  syncSearchInput,
  toggleAll,
  updateListState,
  usageShare,
  usageValue,
  type CodeListState,
} from '../../components/codes/codeList';
import {
  CodeCard,
  CodeListHeader,
  CodeListSkeleton,
  CodeRow,
  buildCodeMenu,
} from '../../components/codes/CodeItems';
import { FolderNameDialog, MoveToFolderDialog } from '../../components/codes/FolderDialogs';
import { useCodeActions, useCodesList, useFolders, type CodeRef } from '../../components/codes/hooks';
import {
  BulkBar,
  FilterPanel,
  FilterToggle,
  FolderBar,
  SortSelect,
  ViewToggle,
} from '../../components/codes/ListControls';
import { DownloadDialog } from '../../components/download/DownloadDialog';
import { paths } from '../../router';
import { ErrorState, useHasRole, useMeData } from '../../shell';
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  LinkButton,
  PageHeader,
  Pagination,
  ProgressBar,
  SearchInput,
  StatTile,
  TabPanel,
  Tabs,
  useDebouncedValue,
} from '../../ui';
import { OnboardingChecklist } from '../onboarding/OnboardingChecklist';

const VIEW_KEY = 'qf.codes.view';

function readView(): 'list' | 'grid' {
  try {
    return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

// ───────────────────────── stat tiles ─────────────────────────

function UsageTile({
  label,
  used,
  limit,
  hint,
}: {
  label: string;
  used: number;
  limit: number | null;
  hint?: string;
}) {
  const share = usageShare(used, limit);
  return (
    <StatTile
      label={label}
      value={usageValue(used, limit)}
      hint={
        limit === null ? (
          (hint ?? 'No limit on your plan')
        ) : (
          <ProgressBar
            value={share}
            label={`${label}: ${usageValue(used, limit)}`}
            tone={share >= 1 ? 'danger' : share >= 0.8 ? 'amber' : 'accent'}
            className="mt-1"
          />
        )
      }
    />
  );
}

function StatTiles({ me }: { me: Me }) {
  const { usage, plan } = me;
  return (
    <section
      aria-label="Usage"
      className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 sm:gap-4 xl:grid-cols-4"
    >
      <UsageTile label="Dynamic codes" used={usage.dynamicCodes} limit={plan.limits.dynamicCodes} />
      <UsageTile label="Static codes" used={usage.staticCodes} limit={plan.limits.staticCodes} />
      <UsageTile
        label="Scans this month"
        used={usage.scansThisMonth}
        limit={plan.limits.scansPerMonth}
        hint="Unlimited scans"
      />
      <UsageTile label="Team seats" used={usage.seats} limit={plan.limits.seats} />
    </section>
  );
}

// ───────────────────────── page ─────────────────────────

export default function CodesPage() {
  const me = useMeData();
  const canEdit = useHasRole('editor');
  const actions = useCodeActions();
  const [searchParams, setSearchParams] = useSearchParams();
  const state = useMemo(() => parseListState(searchParams), [searchParams]);
  const [view, setView] = useState<'list' | 'grid'>(readView);
  const [filtersOpen, setFiltersOpen] = useState(
    () => !!(state.type || state.mode || state.status || state.tag),
  );
  const filterPanelId = `filters${useId().replace(/:/g, '')}`;

  // search box: local value, debounced into the URL
  const [search, setSearch] = useState(state.q);
  const debouncedSearch = useDebouncedValue(search, 300);
  // The URL keeps q trimmed: don't let that echo eat the space the user just typed between two words.
  useEffect(() => setSearch((typed) => syncSearchInput(typed, state.q)), [state.q]);

  const setState = (patch: Partial<CodeListState>) =>
    setSearchParams(listStateToSearch(updateListState(state, patch)), { replace: true });

  useEffect(() => {
    if (debouncedSearch.trim() !== state.q.trim()) setState({ q: debouncedSearch });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  const query = listStateToQuery(state);
  const list = useCodesList(query);
  const folders = useFolders();
  const folderItems = useMemo(() => folders.data?.items ?? [], [folders.data]);
  const folderNames = useMemo(() => new Map(folderItems.map((f) => [f.id, f.name])), [folderItems]);

  // selection (cleared whenever the visible list changes)
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const listKey = JSON.stringify(query);
  useEffect(() => setSelected(new Set()), [listKey]);

  // dialogs
  const [downloadCode, setDownloadCode] = useState<CodeSummary | null>(null);
  const [moveCodes, setMoveCodes] = useState<{ codes: CodeRef[]; folderId: string | null } | null>(null);
  const [folderDialog, setFolderDialog] = useState<{ folder: Folder | null } | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  // a folder in the URL that no longer exists → back to all folders
  useEffect(() => {
    if (folders.data && state.folderId && state.folderId !== 'none' && !folderNames.has(state.folderId)) {
      setState({ folderId: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folders.data, state.folderId]);

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;

  // drop selected ids that are no longer in the list (e.g. moved to trash from a row menu)
  useEffect(() => {
    if (!list.data) return;
    const visible = new Set(list.data.items.map((c) => c.id));
    setSelected((s) => {
      const next = new Set([...s].filter((id) => visible.has(id)));
      return next.size === s.size ? s : next;
    });
  }, [list.data]);
  const pageIds = items.map((c) => c.id);
  const selectedCodes = items.filter((c) => selected.has(c.id));
  const allOnPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPageSelected = pageIds.some((id) => selected.has(id));

  // if the current page became empty after deletions, step back a page
  useEffect(() => {
    if (list.data && list.data.items.length === 0 && state.page > 1 && list.data.total > 0) {
      setState({ page: Math.max(1, Math.ceil(list.data.total / CODES_PAGE_SIZE)) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data]);

  const changeView = (v: 'list' | 'grid') => {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* ignore */
    }
  };

  const clearSelection = () => setSelected(new Set());
  const refs = (codes: CodeSummary[]): CodeRef[] =>
    codes.map((c) => ({ id: c.id, name: c.name, mode: c.mode }));

  const runBulkAction = async (fn: () => Promise<unknown>) => {
    setBulkBusy(true);
    try {
      await fn();
      clearSelection();
    } finally {
      setBulkBusy(false);
    }
  };

  const menuFor = (code: CodeSummary) =>
    buildCodeMenu(code, {
      trash: state.trash,
      canEdit,
      onDownload: () => setDownloadCode(code),
      onDuplicate: () => void actions.duplicate(code),
      onToggleStatus: () => void actions.setStatus([code], code.status === 'paused' ? 'active' : 'paused'),
      onMove: () => setMoveCodes({ codes: refs([code]), folderId: code.folderId }),
      onTrash: () => void actions.trash([code]),
      onRestore: () => void actions.restore([code]),
      onDeleteForever: () => void actions.deleteForever([code]),
    });

  // any code works for the checklist's "Download" / "Show code" shortcuts
  const latestCode = !state.trash ? (items[0] ?? null) : null;

  const headerActions = (
    <>
      <div className="w-full sm:w-72">
        <SearchInput
          value={search}
          onValueChange={setSearch}
          label="Search codes"
          placeholder="Search codes"
        />
      </div>
      {canEdit && (
        <LinkButton to={paths.newCode()} leftIcon="plus" className="w-full sm:w-auto">
          New QR code
        </LinkButton>
      )}
    </>
  );

  return (
    <>
      <PageHeader title={state.trash ? 'Trash' : 'QR codes'} actions={headerActions} />

      {!state.trash && <StatTiles me={me} />}
      {!state.trash && <OnboardingChecklist me={me} latestCode={latestCode} />}

      <Tabs
        id="codes-view"
        label="Codes or trash"
        variant="pills"
        value={state.trash ? 'trash' : 'codes'}
        onChange={(v) => setSearchParams(listStateToSearch({ ...clearFilters(state), trash: v === 'trash' }))}
        items={[
          { id: 'codes', label: 'All codes' },
          { id: 'trash', label: 'Trash' },
        ]}
        className="w-fit"
      />

      <TabPanel
        tabsId="codes-view"
        id={state.trash ? 'trash' : 'codes'}
        className="-mt-2 flex flex-col gap-4"
      >
        {!state.trash && (
          <FolderBar
            folders={folderItems}
            loading={folders.isPending}
            selected={state.folderId}
            onSelect={(folderId) => setState({ folderId })}
            canEdit={canEdit}
            plan={me.plan}
            onCreate={() => setFolderDialog({ folder: null })}
            onRename={(folder) => setFolderDialog({ folder })}
            onDelete={async (folder) => {
              if (await actions.deleteFolder(folder)) setState({ folderId: null });
            }}
          />
        )}

        <div className="flex flex-wrap items-center gap-2">
          <FilterToggle
            state={state}
            open={filtersOpen}
            onToggle={() => setFiltersOpen((o) => !o)}
            panelId={filterPanelId}
          />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <SortSelect value={state.sort} onChange={(sort) => setState({ sort })} />
            <ViewToggle view={view} onChange={changeView} />
          </div>
        </div>
        {filtersOpen && (
          <FilterPanel
            key={state.tag}
            id={filterPanelId}
            state={state}
            onChange={setState}
            onClear={() => setState({ type: null, mode: null, status: null, tag: '' })}
          />
        )}

        {canEdit && selectedCodes.length > 0 && (
          <BulkBar count={selectedCodes.length} onClear={clearSelection}>
            {state.trash ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon="restore"
                  loading={bulkBusy}
                  onClick={() => runBulkAction(() => actions.restore(refs(selectedCodes)))}
                >
                  Restore
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  leftIcon="trash"
                  disabled={bulkBusy}
                  onClick={() => runBulkAction(() => actions.deleteForever(refs(selectedCodes)))}
                >
                  Delete forever
                </Button>
              </>
            ) : (
              <BulkActions
                codes={selectedCodes}
                busy={bulkBusy}
                onMove={() => setMoveCodes({ codes: refs(selectedCodes), folderId: null })}
                onStatus={(status) =>
                  runBulkAction(() =>
                    actions.setStatus(
                      refs(
                        selectedCodes.filter(
                          (c) => c.mode === 'dynamic' && c.status !== 'blocked' && c.status !== status,
                        ),
                      ),
                      status,
                    ),
                  )
                }
                onTrash={() => runBulkAction(() => actions.trash(refs(selectedCodes)))}
              />
            )}
          </BulkBar>
        )}

        {/* no overflow-hidden here: row menus drop down outside the card */}
        <Card padding="none" aria-busy={list.isFetching || undefined}>
          {list.isPending ? (
            <CodeListSkeleton view={view} />
          ) : list.isError ? (
            <ErrorState
              error={list.error}
              onRetry={() => void list.refetch()}
              title="Could not load your codes"
            />
          ) : items.length === 0 ? (
            <ListEmptyState
              state={state}
              plan={me.plan}
              canEdit={canEdit}
              hasAnyCodes={me.usage.dynamicCodes + me.usage.staticCodes > 0}
              onClear={() => setSearchParams(listStateToSearch(clearFilters(state)), { replace: true })}
            />
          ) : view === 'list' ? (
            <>
              <CodeListHeader
                selectAll={
                  canEdit ? (
                    <Checkbox
                      label="Select all codes on this page"
                      labelHidden
                      checked={allOnPageSelected}
                      indeterminate={someOnPageSelected && !allOnPageSelected}
                      onCheckedChange={() => setSelected((s) => toggleAll(s, pageIds))}
                    />
                  ) : undefined
                }
              />
              <ul aria-label={state.trash ? 'Codes in the trash' : 'Your QR codes'}>
                {items.map((code) => (
                  <CodeRow
                    key={code.id}
                    code={code}
                    folderName={code.folderId ? folderNames.get(code.folderId) : undefined}
                    selectable={canEdit}
                    selected={selected.has(code.id)}
                    onSelectedChange={(on) =>
                      setSelected((s) => {
                        const next = new Set(s);
                        if (on) next.add(code.id);
                        else next.delete(code.id);
                        return next;
                      })
                    }
                    menuItems={menuFor(code)}
                    trash={state.trash}
                  />
                ))}
              </ul>
            </>
          ) : (
            <div className="p-3 sm:p-4">
              {canEdit && (
                <Checkbox
                  label="Select all on this page"
                  checked={allOnPageSelected}
                  indeterminate={someOnPageSelected && !allOnPageSelected}
                  onCheckedChange={() => setSelected((s) => toggleAll(s, pageIds))}
                  className="mb-2 text-sm"
                />
              )}
              <ul
                aria-label={state.trash ? 'Codes in the trash' : 'Your QR codes'}
                className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
              >
                {items.map((code) => (
                  <CodeCard
                    key={code.id}
                    code={code}
                    folderName={code.folderId ? folderNames.get(code.folderId) : undefined}
                    selectable={canEdit}
                    selected={selected.has(code.id)}
                    onSelectedChange={(on) =>
                      setSelected((s) => {
                        const next = new Set(s);
                        if (on) next.add(code.id);
                        else next.delete(code.id);
                        return next;
                      })
                    }
                    menuItems={menuFor(code)}
                    trash={state.trash}
                  />
                ))}
              </ul>
            </div>
          )}
        </Card>

        {list.data && total > 0 && (
          <Pagination
            page={state.page}
            pageSize={CODES_PAGE_SIZE}
            total={total}
            noun={total === 1 ? 'code' : 'codes'}
            onPageChange={(page) => {
              setState({ page });
              window.scrollTo({ top: 0 });
            }}
          />
        )}
        {state.trash && total > 0 && (
          <p className="text-sm text-muted">
            Codes in the trash are deleted for good after {TRASH_RETENTION_DAYS} days.
          </p>
        )}
      </TabPanel>

      {downloadCode && (
        <DownloadDialog
          open
          onClose={() => setDownloadCode(null)}
          payload={downloadCode.qrPayload}
          design={downloadCode.design}
          name={downloadCode.name}
        />
      )}
      <MoveToFolderDialog
        open={!!moveCodes}
        onClose={() => setMoveCodes(null)}
        codes={moveCodes?.codes ?? []}
        currentFolderId={moveCodes?.folderId}
        onMoved={() => clearSelection()}
      />
      <FolderNameDialog
        open={!!folderDialog}
        onClose={() => setFolderDialog(null)}
        folder={folderDialog?.folder}
        onSaved={(folder) => {
          if (!folderDialog?.folder) setState({ folderId: folder.id });
        }}
      />
    </>
  );
}

function BulkActions({
  codes,
  busy,
  onMove,
  onStatus,
  onTrash,
}: {
  codes: CodeSummary[];
  busy: boolean;
  onMove: () => void;
  onStatus: (status: 'active' | 'paused') => void;
  onTrash: () => void;
}) {
  const dynamic = codes.filter((c) => c.mode === 'dynamic' && c.status !== 'blocked');
  const canPause = dynamic.some((c) => c.status === 'active');
  const canActivate = dynamic.some((c) => c.status === 'paused');
  return (
    <>
      <Button size="sm" variant="secondary" leftIcon="folder" disabled={busy} onClick={onMove}>
        Move
      </Button>
      {canPause && (
        <Button
          size="sm"
          variant="secondary"
          leftIcon="pause"
          loading={busy}
          onClick={() => onStatus('paused')}
        >
          Pause
        </Button>
      )}
      {canActivate && (
        <Button
          size="sm"
          variant="secondary"
          leftIcon="play"
          loading={busy}
          onClick={() => onStatus('active')}
        >
          Activate
        </Button>
      )}
      <Button size="sm" variant="danger" leftIcon="trash" disabled={busy} onClick={onTrash}>
        Delete
      </Button>
    </>
  );
}

function ListEmptyState({
  state,
  plan,
  canEdit,
  hasAnyCodes,
  onClear,
}: {
  state: CodeListState;
  plan: PlanInfo;
  canEdit: boolean;
  hasAnyCodes: boolean;
  onClear: () => void;
}) {
  if (isFiltered(state)) {
    return (
      <EmptyState
        icon="search"
        title={state.q ? `No codes match “${state.q}”` : 'No codes match these filters'}
        description="Try a different search or clear the filters."
        action={
          <Button variant="secondary" onClick={onClear}>
            Clear search and filters
          </Button>
        }
      />
    );
  }
  if (state.trash) {
    return (
      <EmptyState
        icon="trash"
        title="Trash is empty"
        description={`Deleted codes stay here for ${TRASH_RETENTION_DAYS} days, so you can restore them if you change your mind.`}
      />
    );
  }
  if (hasAnyCodes) {
    // e.g. a page beyond the end while the list refreshes
    return <EmptyState icon="qr" title="No codes here" compact />;
  }
  return (
    <EmptyState
      icon="qr"
      title="Create your first QR code"
      description={
        plan.plan === 'none'
          ? 'Choose a plan to start creating codes.'
          : 'Make a code for a website, menu, business card and more. It only takes a minute.'
      }
      action={
        canEdit ? (
          plan.plan === 'none' ? (
            <LinkButton to={paths.billing}>Choose a plan</LinkButton>
          ) : (
            <LinkButton to={paths.newCode()} leftIcon="plus">
              New QR code
            </LinkButton>
          )
        ) : undefined
      }
    />
  );
}
