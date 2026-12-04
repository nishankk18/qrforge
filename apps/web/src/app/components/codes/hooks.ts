/**
 * Data hooks for codes & folders (TanStack Query) and the shared code actions used by the list, the grid and the
 * detail page. Every mutation invalidates the list, the code, `me` (usage counters) and folders (code counts).
 * Actions on several selected codes go through POST /codes/batch (one request per 200 codes); a single code uses
 * its own endpoint.
 * Plan-limit errors (402) are handled globally by the upgrade dialog, so they never produce an extra toast here.
 */
import type {
  BatchAction,
  BatchCodesResponse,
  Code,
  CodeStatus,
  Folder,
  FolderInput,
  ListCodesResponse,
  ListResponse,
  OkResponse,
  UpdateCodeInput,
} from '@qrforge/shared/api';
import type { QrMode } from '@qrforge/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { api, errorMessage, isApiError, queryKeys, type ApiError } from '../../api/client';
import { deleteForeverMessage, modeMix, trashedDescription } from '../../lib/codeModes';
import { paths } from '../../router';
import { useConfirm, useToast } from '../../ui';
import {
  TRASH_RETENTION_DAYS,
  bulkMessage,
  pluralCodes,
  runBatchAction,
  runBulk,
  type BulkOutcome,
  type CodesQueryParams,
} from './codeList';

/** True for 402 errors — the global upgrade dialog already explains those. */
export function isPlanError(err: unknown): boolean {
  return isApiError(err) && err.isPlanError;
}

export function useCodesList(query: CodesQueryParams) {
  return useQuery<ListCodesResponse, ApiError>({
    queryKey: queryKeys.codes(query),
    queryFn: ({ signal }) => api.get<ListCodesResponse>('/codes', query, { signal }),
    placeholderData: keepPreviousData,
  });
}

export function useFolders(enabled = true) {
  return useQuery<ListResponse<Folder>, ApiError>({
    queryKey: queryKeys.folders,
    queryFn: ({ signal }) => api.get<ListResponse<Folder>>('/folders', undefined, { signal }),
    staleTime: 60_000,
    enabled,
  });
}

export function useCode(id: string | undefined) {
  return useQuery<Code, ApiError>({
    queryKey: queryKeys.code(id ?? ''),
    queryFn: ({ signal }) => api.get<Code>(`/codes/${encodeURIComponent(id ?? '')}`, undefined, { signal }),
    enabled: !!id,
  });
}

const codePath = (id: string) => `/codes/${encodeURIComponent(id)}`;

/** Several codes → POST /codes/batch; one code → `single` (its own endpoint, which returns the updated code). */
function runAction<T>(
  codes: readonly { id: string }[],
  action: BatchAction,
  single: (id: string) => Promise<T>,
  extra: { folderId?: string | null } = {},
): Promise<BulkOutcome> {
  const ids = codes.map((c) => c.id);
  if (ids.length <= 1) return runBulk(ids, single);
  return runBatchAction(ids, (chunk) =>
    api.post<BatchCodesResponse>('/codes/batch', { ids: chunk, action, ...extra }),
  );
}

/** Minimal info actions need about a code. */
export interface CodeRef {
  id: string;
  name: string;
  /** Lets the copy be honest: deleting a static code doesn't stop printed copies (missing = treated as dynamic). */
  mode?: QrMode;
}

export interface CodeActions {
  /** Re-fetches everything that depends on codes. */
  invalidate: (ids?: string[]) => void;
  update: (id: string, patch: UpdateCodeInput) => Promise<Code>;
  duplicate: (code: CodeRef, opts?: { open?: boolean }) => Promise<Code | null>;
  setStatus: (codes: CodeRef[], status: Extract<CodeStatus, 'active' | 'paused'>) => Promise<string[]>;
  trash: (codes: CodeRef[]) => Promise<string[]>;
  restore: (codes: CodeRef[]) => Promise<string[]>;
  /** Asks for confirmation first; resolves to the deleted ids ([] when cancelled). */
  deleteForever: (codes: CodeRef[]) => Promise<string[]>;
  move: (codes: CodeRef[], folderId: string | null, folderName?: string) => Promise<string[]>;
  createFolder: (input: FolderInput) => Promise<Folder>;
  renameFolder: (id: string, input: FolderInput) => Promise<Folder>;
  deleteFolder: (folder: Folder) => Promise<boolean>;
}

export function useCodeActions(): CodeActions {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();

  const invalidate = useCallback(
    (ids?: string[]) => {
      void qc.invalidateQueries({ queryKey: queryKeys.codes() });
      for (const id of ids ?? []) void qc.invalidateQueries({ queryKey: queryKeys.code(id) });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void qc.invalidateQueries({ queryKey: queryKeys.folders });
    },
    [qc],
  );

  return useMemo<CodeActions>(() => {
    /** Toast for a bulk run; single-code failures show the server message. */
    const report = (verb: string, codes: CodeRef[], outcome: Awaited<ReturnType<typeof runBulk>>) => {
      const planFailure = outcome.failed.some((f) => isPlanError(f.error));
      if (outcome.failed.length && planFailure && outcome.succeeded.length === 0) return; // upgrade dialog shows
      if (codes.length === 1 && outcome.failed.length === 1) {
        toast.error(`Could not update “${codes[0].name}”`, errorMessage(outcome.failed[0].error));
        return;
      }
      const msg = bulkMessage(verb, outcome);
      toast.show({
        title: msg.title,
        tone: msg.tone,
        description: msg.tone !== 'success' ? errorMessage(outcome.failed[0]?.error) : undefined,
      });
    };

    const update = async (id: string, patch: UpdateCodeInput) => {
      const code = await api.patch<Code>(codePath(id), patch);
      qc.setQueryData(queryKeys.code(id), code);
      invalidate();
      return code;
    };

    const restore = async (codes: CodeRef[]) => {
      const outcome = await runAction(codes, 'restore', (id) => api.post<Code>(`${codePath(id)}/restore`));
      invalidate(outcome.succeeded);
      report('Restored', codes, outcome);
      return outcome.succeeded;
    };

    return {
      invalidate,
      update,

      duplicate: async (code, opts) => {
        try {
          const copy = await api.post<Code>(`${codePath(code.id)}/duplicate`, {});
          invalidate();
          if (opts?.open) {
            navigate(paths.code(copy.id));
            toast.success('Copy created', `You're now editing “${copy.name}”.`);
          } else {
            toast.show({
              title: 'Copy created',
              description: `“${copy.name}” was added to your codes.`,
              tone: 'success',
              action: { label: 'Open copy', onClick: () => navigate(paths.code(copy.id)) },
            });
          }
          return copy;
        } catch (err) {
          if (!isPlanError(err)) toast.error('Could not duplicate the code', errorMessage(err));
          return null;
        }
      },

      setStatus: async (codes, status) => {
        const outcome = await runAction(codes, status === 'paused' ? 'pause' : 'activate', (id) =>
          api
            .patch<Code>(codePath(id), { status })
            .then((c) => (qc.setQueryData(queryKeys.code(id), c), c)),
        );
        invalidate(codes.length > 1 ? outcome.succeeded : undefined);
        if (codes.length === 1 && outcome.succeeded.length === 1) {
          toast.success(
            status === 'paused' ? 'Code paused' : 'Code is active',
            status === 'paused'
              ? 'People who scan it now see a paused page.'
              : 'Scans go to your content again.',
          );
        } else report(status === 'paused' ? 'Paused' : 'Activated', codes, outcome);
        return outcome.succeeded;
      },

      trash: async (codes) => {
        const outcome = await runAction(codes, 'trash', (id) => api.del<OkResponse>(codePath(id)));
        invalidate(outcome.succeeded);
        const moved = codes.filter((c) => outcome.succeeded.includes(c.id));
        if (moved.length && !outcome.failed.length) {
          toast.show({
            title: moved.length === 1 ? 'Moved to trash' : `Moved ${pluralCodes(moved.length)} to trash`,
            description: trashedDescription(modeMix(moved), TRASH_RETENTION_DAYS),
            tone: 'success',
            action: { label: 'Undo', onClick: () => void restore(moved) },
          });
        } else report('Moved to trash:', codes, outcome);
        return outcome.succeeded;
      },

      restore,

      deleteForever: async (codes) => {
        const ok = await confirm({
          title:
            codes.length === 1
              ? `Delete “${codes[0].name}” forever?`
              : `Delete ${pluralCodes(codes.length)} forever?`,
          message: deleteForeverMessage(modeMix(codes)),
          confirmLabel: 'Delete forever',
          tone: 'danger',
        });
        if (!ok) return [];
        const outcome = await runBulk(
          codes.map((c) => c.id),
          (id) => api.del<OkResponse>(codePath(id), { permanent: 1 }),
        );
        for (const id of outcome.succeeded) qc.removeQueries({ queryKey: queryKeys.code(id) });
        invalidate();
        report('Deleted', codes, outcome);
        return outcome.succeeded;
      },

      move: async (codes, folderId, folderName) => {
        const outcome = await runAction(
          codes,
          'move',
          (id) =>
            api
              .patch<Code>(codePath(id), { folderId })
              .then((c) => (qc.setQueryData(queryKeys.code(id), c), c)),
          { folderId },
        );
        invalidate(codes.length > 1 ? outcome.succeeded : undefined);
        if (!outcome.failed.length) {
          const where = folderId
            ? `to ${folderName ? `“${folderName}”` : 'the folder'}`
            : 'out of its folder';
          toast.success(
            codes.length === 1 ? `Moved ${where}` : `Moved ${pluralCodes(codes.length)} ${where}`,
          );
        } else report('Moved', codes, outcome);
        return outcome.succeeded;
      },

      createFolder: async (input) => {
        const folder = await api.post<Folder>('/folders', input);
        void qc.invalidateQueries({ queryKey: queryKeys.folders });
        return folder;
      },

      renameFolder: async (id, input) => {
        const folder = await api.patch<Folder>(`/folders/${encodeURIComponent(id)}`, input);
        void qc.invalidateQueries({ queryKey: queryKeys.folders });
        return folder;
      },

      deleteFolder: async (folder) => {
        const ok = await confirm({
          title: `Delete the folder “${folder.name}”?`,
          message:
            folder.codeCount > 0
              ? `The ${pluralCodes(folder.codeCount)} inside are kept and move to “No folder”.`
              : 'The folder is empty.',
          confirmLabel: 'Delete folder',
          tone: 'danger',
        });
        if (!ok) return false;
        try {
          await api.del<OkResponse>(`/folders/${encodeURIComponent(folder.id)}`);
          invalidate();
          toast.success('Folder deleted');
          return true;
        } catch (err) {
          if (!isPlanError(err)) toast.error('Could not delete the folder', errorMessage(err));
          return false;
        }
      },
    };
  }, [qc, toast, confirm, navigate, invalidate]);
}
