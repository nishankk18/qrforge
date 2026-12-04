import { DEFAULT_DESIGN, type Code, type CreateCodeInput, type Folder } from '@qrforge/shared';
import { describe, expect, it, vi } from 'vitest';
import { autoMapColumns, buildBulkRows, parseCsv } from '../src/app/lib/csv';
import { submitBulk, type BulkSubmitDeps } from '../src/app/pages/bulk/submit';

function rows(csv: string) {
  const parsed = parseCsv(csv);
  return buildBulkRows(parsed.rows, autoMapColumns(parsed.headers), {
    type: 'url',
    mode: 'auto',
    design: DEFAULT_DESIGN,
  });
}

const fakeCode = (input: CreateCodeInput, i: number): Code =>
  ({ id: `c${i}`, name: input.name, type: input.type, mode: input.mode, qrPayload: 'x' }) as unknown as Code;

function deps(overrides: Partial<BulkSubmitDeps> = {}) {
  let n = 0;
  const bulkCalls: CreateCodeInput[][] = [];
  const created: string[] = [];
  const d: BulkSubmitDeps = {
    listFolders: vi.fn(async () => [{ id: 'f-menus', name: 'Menus', codeCount: 0, createdAt: 0 } as Folder]),
    createFolder: vi.fn(async (name: string) => {
      created.push(name);
      return { id: `f-${name.toLowerCase()}`, name, codeCount: 0, createdAt: 0 } as Folder;
    }),
    bulkCreate: vi.fn(async (body: CreateCodeInput[]) => {
      bulkCalls.push(body);
      return { created: body.map((b) => fakeCode(b, n++)), errors: [] };
    }),
    ...overrides,
  };
  return { d, bulkCalls, created };
}

const CSV =
  'name,url,folder\n' +
  'A,https://a.example,menus\n' + // existing folder, different case
  'B,https://b.example,Flyers\n' +
  'C,javascript:alert(1),\n' + // invalid: skipped
  'D,https://d.example,flyers\n' +
  'E,https://e.example,\n';

describe('submitBulk', () => {
  it('creates missing folders once, sends valid rows in plan-sized chunks and maps folder ids', async () => {
    const { d, bulkCalls, created } = deps();
    const progress: [number, number][] = [];
    const res = await submitBulk(rows(CSV), d, { chunkSize: 2, onProgress: (a, b) => progress.push([a, b]) });

    expect(created).toEqual(['Flyers']);
    expect(bulkCalls.map((c) => c.length)).toEqual([2, 2]);
    expect(bulkCalls.flat().map((r) => [r.name, r.folderId ?? null])).toEqual([
      ['A', 'f-menus'],
      ['B', 'f-flyers'],
      ['D', 'f-flyers'],
      ['E', null],
    ]);
    expect(res.created).toHaveLength(4);
    expect(res.failed).toEqual([]);
    expect(res.stopped).toBeNull();
    expect(progress).toEqual([
      [0, 4],
      [2, 4],
      [4, 4],
    ]);
  });

  it('maps per-row server errors back to spreadsheet rows', async () => {
    const { d } = deps({
      bulkCreate: vi.fn(async (body: CreateCodeInput[]) => ({
        created: body.slice(1).map(fakeCode),
        errors: [{ row: 0, message: 'This link looks unsafe and cannot be used.' }],
      })),
    });
    const res = await submitBulk(rows('name,url\nA,https://a.example\nB,https://b.example\n'), d, {
      chunkSize: 100,
    });
    expect(res.created).toHaveLength(1);
    expect(res.failed).toEqual([
      { line: 2, name: 'A', message: 'This link looks unsafe and cannot be used.' },
    ]);
  });

  it('stops on a failed request and marks the remaining rows', async () => {
    let calls = 0;
    const { d } = deps({
      bulkCreate: vi.fn(async (body: CreateCodeInput[]) => {
        calls++;
        if (calls === 2) throw new Error('plan limit');
        return { created: body.map(fakeCode), errors: [] };
      }),
    });
    const csv = 'name,url\n' + ['A', 'B', 'C', 'D', 'E'].map((n) => `${n},https://${n}.example`).join('\n');
    const res = await submitBulk(rows(csv), d, {
      chunkSize: 2,
      describeError: () => ({ message: 'Not created: your plan limit was reached.', stop: true }),
    });
    expect(res.created.map((c) => c.name)).toEqual(['A', 'B']);
    expect(res.failed.map((f) => [f.line, f.message])).toEqual([
      [4, 'Not created: your plan limit was reached.'],
      [5, 'Not created: your plan limit was reached.'],
      [6, 'Not created: the upload stopped early.'],
    ]);
    expect(res.stopped).toBe('Not created: your plan limit was reached.');
  });

  it('honours cancellation between batches', async () => {
    const ctrl = new AbortController();
    const { d } = deps({
      bulkCreate: vi.fn(async (body: CreateCodeInput[]) => {
        ctrl.abort();
        return { created: body.map(fakeCode), errors: [] };
      }),
    });
    const csv = 'name,url\n' + ['A', 'B', 'C'].map((n) => `${n},https://${n}.example`).join('\n');
    const res = await submitBulk(rows(csv), d, { chunkSize: 1, signal: ctrl.signal });
    expect(res.created).toHaveLength(1);
    expect(res.failed).toHaveLength(2);
    expect(res.stopped).toBe('You stopped the upload.');
  });

  it('reports folder failures without creating codes', async () => {
    const { d } = deps({ createFolder: vi.fn(async () => Promise.reject(new Error('nope'))) });
    const res = await submitBulk(rows('name,url,folder\nA,https://a.example,New\n'), d, { chunkSize: 10 });
    expect(d.bulkCreate).not.toHaveBeenCalled();
    expect(res.failed[0].message).toBe('Folders could not be created: nope');
  });
});
