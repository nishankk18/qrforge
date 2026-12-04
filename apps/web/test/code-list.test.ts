import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LIST_STATE,
  activeFilterCount,
  bulkMessage,
  clearFilters,
  displayShortUrl,
  isFiltered,
  listStateToQuery,
  listStateToSearch,
  parseListState,
  runBatchAction,
  runBulk,
  syncSearchInput,
  toggleAll,
  updateListState,
  usageShare,
  usageValue,
} from '../src/app/components/codes/codeList';
import { fieldsUnder, sameValue, stableStringify } from '../src/app/components/codes/values';

describe('list state', () => {
  it('parses the URL and ignores unknown values', () => {
    const s = parseListState(
      new URLSearchParams(
        'q=menu&folder=f1&type=url&mode=dynamic&status=paused&tag=print&sort=scans&page=3&trash=1',
      ),
    );
    expect(s).toEqual({
      q: 'menu',
      folderId: 'f1',
      type: 'url',
      mode: 'dynamic',
      status: 'paused',
      tag: 'print',
      sort: 'scans',
      page: 3,
      trash: true,
    });
    expect(parseListState(new URLSearchParams('type=nope&mode=x&status=y&sort=z&page=-2'))).toEqual(
      DEFAULT_LIST_STATE,
    );
  });

  it('round-trips through the URL and omits defaults', () => {
    expect(listStateToSearch(DEFAULT_LIST_STATE).toString()).toBe('');
    const s = { ...DEFAULT_LIST_STATE, q: ' menu ', folderId: 'none', type: 'vcard' as const, page: 2 };
    const sp = listStateToSearch(s);
    expect(sp.toString()).toBe('q=menu&folder=none&type=vcard&page=2');
    expect(parseListState(sp)).toEqual({ ...s, q: 'menu' });
  });

  it('keeps the space the user just typed when the trimmed q comes back from the URL', () => {
    // typing "spring " → debounced into the URL as q=spring → state.q "spring" must not reset the box
    const urlQ = parseListState(listStateToSearch({ ...DEFAULT_LIST_STATE, q: 'spring ' })).q;
    expect(urlQ).toBe('spring');
    expect(syncSearchInput('spring ', urlQ)).toBe('spring '); // so the next word isn't glued on: "springmenu"
    expect(syncSearchInput('  spring', 'spring')).toBe('  spring');
    expect(syncSearchInput('spring menu ', 'spring menu')).toBe('spring menu ');
    // a real change from the URL (Back/Forward, cleared filters) still wins
    expect(syncSearchInput('spring ', '')).toBe('');
    expect(syncSearchInput('spring', 'summer')).toBe('summer');
    expect(syncSearchInput('', 'menu')).toBe('menu');
  });

  it('resets to page 1 on filter changes but not on page changes', () => {
    const s = { ...DEFAULT_LIST_STATE, page: 4 };
    expect(updateListState(s, { q: 'x' }).page).toBe(1);
    expect(updateListState(s, { page: 5 }).page).toBe(5);
    expect(updateListState(s, { sort: 'name' }).page).toBe(1);
  });

  it('builds the API query', () => {
    expect(listStateToQuery({ ...DEFAULT_LIST_STATE, q: '  ', folderId: 'none', trash: true })).toEqual({
      q: undefined,
      folderId: 'none',
      type: undefined,
      mode: undefined,
      status: undefined,
      tag: undefined,
      trash: '1',
      sort: 'updated',
      page: 1,
      pageSize: 25,
    });
  });

  it('counts and clears filters', () => {
    const s = {
      ...DEFAULT_LIST_STATE,
      type: 'url' as const,
      tag: 'x',
      q: 'menu',
      sort: 'name' as const,
      trash: true,
    };
    expect(activeFilterCount(s)).toBe(2);
    expect(isFiltered(s)).toBe(true);
    expect(isFiltered(DEFAULT_LIST_STATE)).toBe(false);
    expect(clearFilters(s)).toEqual({ ...DEFAULT_LIST_STATE, sort: 'name', trash: true });
  });
});

describe('bulk helpers', () => {
  it('runs every id with limited concurrency and collects failures', async () => {
    let running = 0;
    let peak = 0;
    const outcome = await runBulk(
      ['a', 'b', 'c', 'd', 'e', 'f'],
      async (id) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (id === 'c') throw new Error('nope');
        return id.toUpperCase();
      },
      2,
    );
    expect(peak).toBeLessThanOrEqual(2);
    expect(outcome.succeeded.sort()).toEqual(['a', 'b', 'd', 'e', 'f']);
    expect(outcome.failed.map((f) => f.id)).toEqual(['c']);
    expect(outcome.results).toHaveLength(5);
  });

  it('handles an empty id list', async () => {
    expect(await runBulk([], async () => 1)).toEqual({ succeeded: [], failed: [], results: [] });
  });

  it('writes plain toast copy', () => {
    expect(bulkMessage('Moved', { succeeded: ['a'], failed: [] })).toEqual({
      tone: 'success',
      title: 'Moved 1 code',
    });
    expect(bulkMessage('Paused', { succeeded: ['a', 'b'], failed: [{ id: 'c', error: null }] })).toEqual({
      tone: 'warning',
      title: 'Paused 2 codes. 1 could not be changed.',
    });
    expect(bulkMessage('Paused', { succeeded: [], failed: [{ id: 'c', error: null }] }).tone).toBe('error');
  });

  it('toggles page selection', () => {
    expect([...toggleAll(new Set(), ['a', 'b'])]).toEqual(['a', 'b']);
    expect([...toggleAll(new Set(['a', 'b', 'x']), ['a', 'b'])]).toEqual(['x']);
    expect([...toggleAll(new Set(['a']), ['a', 'b'])].sort()).toEqual(['a', 'b']);
  });
});

describe('display helpers', () => {
  it('formats short links and usage', () => {
    expect(displayShortUrl('https://q.example.com/abc1234')).toBe('q.example.com/abc1234');
    expect(displayShortUrl(null)).toBe('');
    expect(usageValue(5, 50)).toBe('5 / 50');
    expect(usageValue(1200, null)).toBe('1,200');
    expect(usageShare(5, 50)).toBe(0.1);
    expect(usageShare(60, 50)).toBe(1);
    expect(usageShare(3, null)).toBe(0);
    expect(usageShare(1, 0)).toBe(1);
  });
});

describe('value helpers', () => {
  it('compares drafts ignoring key order and empty optionals', () => {
    expect(sameValue({ a: 1, b: { c: 'x', d: '' } }, { b: { c: 'x' }, a: 1 })).toBe(true);
    expect(sameValue({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameValue({ a: undefined }, {})).toBe(true);
    expect(stableStringify(undefined)).toBe('null');
  });

  it('extracts server field errors under a prefix', () => {
    expect(fieldsUnder({ 'content.url': 'Bad', name: 'Missing', content: 'Whole' }, 'content')).toEqual({
      url: 'Bad',
      _: 'Whole',
    });
    expect(fieldsUnder(undefined, 'rules')).toEqual({});
  });
});

describe('runBatchAction', () => {
  it('sends ≤ chunkSize ids per request and maps per-code errors to failures', async () => {
    const calls: string[][] = [];
    const ids = ['a', 'b', 'c', 'd', 'e', 'a'];
    const outcome = await runBatchAction(
      ids,
      async (chunk) => {
        calls.push(chunk);
        return {
          updated: chunk.length - (chunk.includes('b') ? 1 : 0),
          errors: chunk.includes('b') ? [{ id: 'b', message: 'This code was blocked by our team.' }] : [],
        };
      },
      2,
    );
    expect(calls).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
    expect(outcome.succeeded).toEqual(['a', 'c', 'd', 'e']);
    expect(outcome.failed.map((f) => [f.id, (f.error as Error).message])).toEqual([
      ['b', 'This code was blocked by our team.'],
    ]);
  });

  it('a failed request fails its whole chunk with that error and never rejects', async () => {
    const boom = new Error('Your plan limit has been reached.');
    const outcome = await runBatchAction(['a', 'b', 'c'], async (chunk) => {
      if (chunk.includes('c')) throw boom;
      return { updated: chunk.length, errors: [] };
    }, 2);
    expect(outcome.succeeded).toEqual(['a', 'b']);
    expect(outcome.failed).toEqual([{ id: 'c', error: boom }]);
  });
});
