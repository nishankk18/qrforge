/**
 * Codes list state (URL ⇄ filters ⇄ API query), bulk-operation helpers and small value helpers.
 * Pure — unit-tested in apps/web/test/code-list.test.ts.
 */
import { QR_MODES, isQrTypeId, type QrMode, type QrTypeId } from '@qrforge/shared';
import {
  BATCH_MAX_IDS,
  CODE_SORTS,
  CODE_STATUSES,
  DEFAULT_PAGE_SIZE,
  TRASH_RETENTION_DAYS as SHARED_TRASH_RETENTION_DAYS,
  type BatchCodesResponse,
  type CodeSort,
  type CodeStatus,
  type ListCodesQuery,
} from '@qrforge/shared/api';

export interface CodeListState {
  q: string;
  /** Folder id, 'none' (codes without folder) or null (all). */
  folderId: string | null;
  type: QrTypeId | null;
  mode: QrMode | null;
  status: CodeStatus | null;
  tag: string;
  sort: CodeSort;
  page: number;
  trash: boolean;
}

export const DEFAULT_LIST_STATE: CodeListState = {
  q: '',
  folderId: null,
  type: null,
  mode: null,
  status: null,
  tag: '',
  sort: 'updated',
  page: 1,
  trash: false,
};

export const CODES_PAGE_SIZE = DEFAULT_PAGE_SIZE;

/** Trashed codes are purged by the daily cron after this many days (shared with the worker cron). */
export const TRASH_RETENTION_DAYS = SHARED_TRASH_RETENTION_DAYS;

const oneOf = <T extends string>(list: readonly T[], v: string | null): T | null =>
  v !== null && (list as readonly string[]).includes(v) ? (v as T) : null;

/** Reads list state from the page URL (unknown values fall back to defaults). */
export function parseListState(sp: URLSearchParams): CodeListState {
  const page = Number(sp.get('page'));
  const folder = sp.get('folder');
  const type = sp.get('type');
  return {
    q: (sp.get('q') ?? '').slice(0, 200),
    folderId: folder && folder.length <= 64 ? folder : null,
    type: type && isQrTypeId(type) ? type : null,
    mode: oneOf(QR_MODES, sp.get('mode')),
    status: oneOf(CODE_STATUSES, sp.get('status')),
    tag: (sp.get('tag') ?? '').slice(0, 32),
    sort: oneOf(CODE_SORTS, sp.get('sort')) ?? 'updated',
    page: Number.isInteger(page) && page > 0 ? page : 1,
    trash: sp.get('trash') === '1',
  };
}

/** List state → URL search params (defaults omitted to keep URLs short). */
export function listStateToSearch(state: CodeListState): URLSearchParams {
  const sp = new URLSearchParams();
  if (state.trash) sp.set('trash', '1');
  if (state.q.trim()) sp.set('q', state.q.trim());
  if (state.folderId) sp.set('folder', state.folderId);
  if (state.type) sp.set('type', state.type);
  if (state.mode) sp.set('mode', state.mode);
  if (state.status) sp.set('status', state.status);
  if (state.tag.trim()) sp.set('tag', state.tag.trim());
  if (state.sort !== 'updated') sp.set('sort', state.sort);
  if (state.page > 1) sp.set('page', String(state.page));
  return sp;
}

/**
 * Search box value after the URL's `q` changed. The URL stores `q` trimmed, so while the typed text only differs
 * from it by surrounding spaces ("spring " while about to type the next word) the typed text is kept; any real
 * difference (Back/Forward, cleared filters) takes the URL value.
 */
export function syncSearchInput(typed: string, urlQ: string): string {
  return typed.trim() === urlQ.trim() ? typed : urlQ;
}

/** Applies a change; any filter change (not a page change) resets to page 1. */
export function updateListState(state: CodeListState, patch: Partial<CodeListState>): CodeListState {
  const next = { ...state, ...patch };
  const onlyPage = Object.keys(patch).every((k) => k === 'page');
  if (!onlyPage) next.page = patch.page ?? 1;
  return next;
}

/** GET /codes query params (a plain type alias so it is assignable to the client's QueryParams). */
export type CodesQueryParams = {
  q?: string;
  folderId?: string;
  type?: QrTypeId;
  mode?: QrMode;
  status?: CodeStatus;
  tag?: string;
  trash: '0' | '1';
  sort: CodeSort;
  page: number;
  pageSize: number;
};

// Compile-time check that our params match the shared contract.
const _contractCheck = (p: CodesQueryParams): ListCodesQuery => p;
void _contractCheck;

/** List state → GET /codes query. */
export function listStateToQuery(state: CodeListState, pageSize = CODES_PAGE_SIZE): CodesQueryParams {
  return {
    q: state.q.trim() || undefined,
    folderId: state.folderId ?? undefined,
    type: state.type ?? undefined,
    mode: state.mode ?? undefined,
    status: state.status ?? undefined,
    tag: state.tag.trim() || undefined,
    trash: state.trash ? '1' : '0',
    sort: state.sort,
    page: state.page,
    pageSize,
  };
}

/** Number of filters set in the filter panel (type, mode, status, tag). */
export function activeFilterCount(state: CodeListState): number {
  return [state.type, state.mode, state.status, state.tag.trim() || null].filter(Boolean).length;
}

/** Whether anything narrows the list (search, folder or filters). */
export function isFiltered(state: CodeListState): boolean {
  return !!state.q.trim() || !!state.folderId || activeFilterCount(state) > 0;
}

export function clearFilters(state: CodeListState): CodeListState {
  return { ...DEFAULT_LIST_STATE, trash: state.trash, sort: state.sort };
}

// ───────────────────────── bulk ─────────────────────────

export interface BulkOutcome<T = unknown> {
  succeeded: string[];
  failed: { id: string; error: unknown }[];
  results: T[];
}

/**
 * Runs `fn` for every id with limited parallelism (one request per code). Used for actions without a batch
 * endpoint (delete forever) and for single codes. Never rejects; failures are collected.
 */
export async function runBulk<T>(
  ids: readonly string[],
  fn: (id: string) => Promise<T>,
  concurrency = 4,
): Promise<BulkOutcome<T>> {
  const outcome: BulkOutcome<T> = { succeeded: [], failed: [], results: [] };
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        outcome.results.push(await fn(id));
        outcome.succeeded.push(id);
      } catch (error) {
        outcome.failed.push({ id, error });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, ids.length)) }, worker));
  return outcome;
}

/**
 * Multi-select actions through POST /codes/batch: ids are sent in chunks of ≤ 200 (one request each), per-code
 * errors come back as failures with the server's message, and a failed request (e.g. 402) fails its whole chunk
 * with that error. Never rejects.
 */
export async function runBatchAction(
  ids: readonly string[],
  post: (chunk: string[]) => Promise<BatchCodesResponse>,
  chunkSize = BATCH_MAX_IDS,
): Promise<BulkOutcome> {
  const outcome: BulkOutcome = { succeeded: [], failed: [], results: [] };
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    try {
      const res = await post(chunk);
      outcome.results.push(res);
      const errors = new Map(res.errors.map((e) => [e.id, e.message]));
      for (const id of chunk) {
        const message = errors.get(id);
        if (message === undefined) outcome.succeeded.push(id);
        else outcome.failed.push({ id, error: new Error(message) });
      }
    } catch (error) {
      for (const id of chunk) outcome.failed.push({ id, error });
    }
  }
  return outcome;
}

/** "3 codes" / "1 code". */
export function pluralCodes(n: number): string {
  return `${n.toLocaleString('en-US')} code${n === 1 ? '' : 's'}`;
}

/** Toast copy for a bulk outcome, e.g. "Moved 4 codes" / "Moved 3 codes. 1 could not be changed." */
export function bulkMessage(
  verb: string,
  outcome: Pick<BulkOutcome, 'succeeded' | 'failed'>,
): {
  tone: 'success' | 'warning' | 'error';
  title: string;
} {
  const ok = outcome.succeeded.length;
  const bad = outcome.failed.length;
  if (bad === 0) return { tone: 'success', title: `${verb} ${pluralCodes(ok)}` };
  if (ok === 0) return { tone: 'error', title: `Could not change ${pluralCodes(bad)}` };
  return { tone: 'warning', title: `${verb} ${pluralCodes(ok)}. ${bad} could not be changed.` };
}

/** Selection helper: toggles every id of the current page. */
export function toggleAll(selected: ReadonlySet<string>, pageIds: readonly string[]): Set<string> {
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const next = new Set(selected);
  for (const id of pageIds) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

// ───────────────────────── display ─────────────────────────

/** `https://q.example.com/abc` → `q.example.com/abc`. */
export function displayShortUrl(url: string | null | undefined): string {
  if (!url) return '';
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}

/** Usage tile value: "5 / 50", or "5" when unlimited. */
export function usageValue(used: number, limit: number | null): string {
  const u = used.toLocaleString('en-US');
  return limit === null ? u : `${u} / ${limit.toLocaleString('en-US')}`;
}

/** 0..1 share of a limit (0 when unlimited). */
export function usageShare(used: number, limit: number | null): number {
  if (limit === null) return 0;
  if (limit <= 0) return used > 0 ? 1 : 0;
  return Math.min(1, used / limit);
}
