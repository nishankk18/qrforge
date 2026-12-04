/**
 * Bulk submission: creates missing folders, then POSTs valid rows to /codes/bulk in chunks no larger than the plan's
 * bulk limit. Dependencies are injected so the flow is unit-tested without a server (test/bulk-submit.test.ts).
 */
import type { BulkCreateResponse, Code, CreateCodeInput, Folder } from '@qrforge/shared';
import { chunk, type BulkRow } from '../../lib/csv';

export interface BulkSubmitDeps {
  listFolders: () => Promise<Folder[]>;
  createFolder: (name: string) => Promise<Folder>;
  bulkCreate: (rows: CreateCodeInput[]) => Promise<BulkCreateResponse>;
}

export interface BulkFailure {
  line: number;
  name: string;
  message: string;
}

export interface BulkSubmitResult {
  created: Code[];
  failed: BulkFailure[];
  /** Set when the run stopped early (plan limit, network, cancelled). */
  stopped: string | null;
}

export interface BulkSubmitOptions {
  chunkSize: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** Turns an error into a message; return `stop: true` to skip the remaining chunks. */
  describeError?: (err: unknown) => { message: string; stop: boolean };
}

const defaultDescribe = (err: unknown) => ({
  message: err instanceof Error && err.message ? err.message : 'Something went wrong.',
  stop: true,
});

/** Only rows that passed validation are sent; `rows` must all have an `input`. */
export async function submitBulk(
  rows: readonly BulkRow[],
  deps: BulkSubmitDeps,
  opts: BulkSubmitOptions,
): Promise<BulkSubmitResult> {
  const ready = rows.filter((r): r is BulkRow & { input: CreateCodeInput } => !!r.input);
  const describe = opts.describeError ?? defaultDescribe;
  const created: Code[] = [];
  const failed: BulkFailure[] = [];
  let done = 0;
  opts.onProgress?.(0, ready.length);

  const finish = (stopped: string | null): BulkSubmitResult => {
    failed.sort((a, b) => a.line - b.line);
    return { created, failed, stopped };
  };
  const failRest = (from: readonly BulkRow[], message: string) => {
    for (const r of from) failed.push({ line: r.line, name: r.name, message });
  };

  // 1. folders (case-insensitive match on existing names, create the rest once)
  const folderIds = new Map<string, string>();
  const wanted = [...new Set(ready.map((r) => r.folder).filter((f): f is string => !!f))];
  if (wanted.length) {
    try {
      for (const f of await deps.listFolders()) folderIds.set(f.name.trim().toLowerCase(), f.id);
      for (const name of wanted) {
        if (opts.signal?.aborted) break;
        if (!folderIds.has(name.toLowerCase())) {
          const folder = await deps.createFolder(name);
          folderIds.set(name.toLowerCase(), folder.id);
        }
      }
    } catch (err) {
      const { message } = describe(err);
      failRest(ready, `Folders could not be created: ${message}`);
      return finish(message);
    }
  }

  // 2. codes, chunk by chunk
  const batches = chunk(ready, Math.max(1, opts.chunkSize));
  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    if (opts.signal?.aborted) {
      failRest(batches.slice(b).flat(), 'Not created: you stopped the upload.');
      return finish('You stopped the upload.');
    }
    try {
      const body = batch.map((r) => ({
        ...r.input,
        ...(r.folder ? { folderId: folderIds.get(r.folder.toLowerCase()) ?? null } : {}),
      }));
      const res = await deps.bulkCreate(body);
      created.push(...res.created);
      for (const e of res.errors) {
        const row = batch[e.row];
        if (row) failed.push({ line: row.line, name: row.name, message: e.message });
      }
    } catch (err) {
      const { message, stop } = describe(err);
      failRest(batch, message);
      if (stop) {
        failRest(batches.slice(b + 1).flat(), 'Not created: the upload stopped early.');
        done += batch.length;
        opts.onProgress?.(done, ready.length);
        return finish(message);
      }
    }
    done += batch.length;
    opts.onProgress?.(done, ready.length);
  }

  return finish(null);
}
