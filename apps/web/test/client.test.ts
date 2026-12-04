import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_URL, ApiError, api, apiUrl, fileUrl, onApiError } from '../src/app/api/client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client', () => {
  it('builds API and file URLs', () => {
    expect(API_URL).toBe('http://localhost:8787');
    expect(apiUrl('/codes', { page: 2, q: 'menu', empty: '', none: undefined })).toBe(
      'http://localhost:8787/api/codes?page=2&q=menu',
    );
    expect(fileUrl('o/org 1/logo.png')).toBe('http://localhost:8787/f/o/org%201/logo.png');
    expect(fileUrl('https://cdn.example/x.png')).toBe('https://cdn.example/x.png');
  });

  it('sends credentials + JSON and parses the response', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(api.post('/folders', { name: 'Menus' })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/api/folders');
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('{"name":"Menus"}');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });

  it('throws ApiError with code/limit and notifies listeners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'plan_limit', message: 'Limit reached', limit: 'dynamicCodes' },
            }),
            {
              status: 402,
              headers: { 'Content-Type': 'application/json' },
            },
          ),
      ),
    );
    const seen: ApiError[] = [];
    const off = onApiError((e) => seen.push(e));
    const err = await api.post('/codes', {}).catch((e: unknown) => e);
    off();
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 402,
      code: 'plan_limit',
      limit: 'dynamicCodes',
      message: 'Limit reached',
    });
    expect((err as ApiError).isPlanError).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it('maps network failures to code "network"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(api.get('/me', undefined, { silent: true })).rejects.toMatchObject({
      status: 0,
      code: 'network',
    });
  });
});
