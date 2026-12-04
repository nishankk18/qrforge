import type { UploadResult } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { isPublicFileKey, parseRange } from '../src/routes/files';
import { call, createTestEnv, loginAs, resetDb, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  // Files are only served for workspaces with a plan (an unknown workspace counts as expired): org123 is on trial.
  await loginAs(env, 'files-owner@example.com', { orgId: 'org123' });
});

const KEY = 'o/org123/abcDEF_-123.png';
const DATA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

async function putPng(key = KEY) {
  await env.FILES.put(key, DATA, { httpMetadata: { contentType: 'image/png' } });
}

describe('GET /f/:key', () => {
  it('streams public uploads with long-lived cache headers', async () => {
    await putPng();
    const res = await call(env, 'GET', `/f/${KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('ETag')).toMatch(/^"/);
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Content-Length')).toBe(String(DATA.length));
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(DATA);
  });

  it('answers If-None-Match with 304', async () => {
    await putPng();
    const first = await call(env, 'GET', `/f/${KEY}`);
    const etag = first.headers.get('ETag')!;
    await first.arrayBuffer();
    const res = await call(env, 'GET', `/f/${KEY}`, { headers: { 'If-None-Match': etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get('ETag')).toBe(etag);
    expect(await res.text()).toBe('');
    const weak = await call(env, 'GET', `/f/${KEY}`, { headers: { 'If-None-Match': `W/${etag}` } });
    expect(weak.status).toBe(304);
    const other = await call(env, 'GET', `/f/${KEY}`, { headers: { 'If-None-Match': '"nope"' } });
    expect(other.status).toBe(200);
    await other.arrayBuffer();
  });

  it('serves byte ranges (media playback)', async () => {
    await putPng();
    let res = await call(env, 'GET', `/f/${KEY}`, { headers: { Range: 'bytes=0-3' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe(`bytes 0-3/${DATA.length}`);
    expect(res.headers.get('Content-Length')).toBe('4');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(DATA.slice(0, 4));

    res = await call(env, 'GET', `/f/${KEY}`, { headers: { Range: 'bytes=-2' } });
    expect(res.status).toBe(206);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(DATA.slice(-2));

    res = await call(env, 'GET', `/f/${KEY}`, { headers: { Range: 'bytes=100-' } });
    expect(res.status).toBe(416);
    expect(res.headers.get('Content-Range')).toBe(`bytes */${DATA.length}`);

    // multi-range / garbage → the whole file
    res = await call(env, 'GET', `/f/${KEY}`, { headers: { Range: 'bytes=0-1,4-5' } });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
  });

  it('HEAD returns headers only', async () => {
    await putPng();
    const res = await call(env, 'HEAD', `/f/${KEY}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Content-Length')).toBe(String(DATA.length));
  });

  it('404s for missing files, ticket attachments and odd keys', async () => {
    await env.FILES.put('t/ticket1/screenshot.png', DATA, { httpMetadata: { contentType: 'image/png' } });
    await env.FILES.put('secret.txt', 'x');
    for (const path of [
      '/f/o/org123/missing.png',
      '/f/t/ticket1/screenshot.png',
      '/f/secret.txt',
      '/f/o/org123/../secret.txt',
      '/f/o/org123/sub/dir/file.png',
      '/f/',
    ]) {
      const res = await call(env, 'GET', path);
      expect(res.status, path).toBe(404);
      await res.arrayBuffer();
    }
  });

  it('SVG responses are sandboxed', async () => {
    const key = 'o/org123/logo.svg';
    await env.FILES.put(key, '<svg xmlns="http://www.w3.org/2000/svg"/>', {
      httpMetadata: { contentType: 'image/svg+xml' },
    });
    const res = await call(env, 'GET', `/f/${key}`);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(res.headers.get('Content-Security-Policy')).toContain('sandbox');
    await res.arrayBuffer();
  });

  it('round-trips an upload', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const form = new FormData();
    form.append('purpose', 'image');
    form.append('file', new File([DATA], 'photo.png', { type: 'image/png' }));
    const up = (await (
      await call(env, 'POST', '/api/uploads', { cookie: auth.cookie, formData: form })
    ).json()) as UploadResult;
    const res = await call(env, 'GET', new URL(up.url).pathname);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(DATA);
  });
});

describe('helpers', () => {
  it('isPublicFileKey', () => {
    expect(isPublicFileKey('o/abc/def.png')).toBe(true);
    expect(isPublicFileKey('t/abc/def.png')).toBe(false);
    expect(isPublicFileKey('o/abc/../def.png')).toBe(false);
    expect(isPublicFileKey('o/abc/def')).toBe(false);
  });

  it('parseRange', () => {
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange('bytes=2-5', 10)).toEqual({ offset: 2, length: 4 });
    expect(parseRange('bytes=2-', 10)).toEqual({ offset: 2, length: 8 });
    expect(parseRange('bytes=5-100', 10)).toEqual({ offset: 5, length: 5 });
    expect(parseRange('bytes=-3', 10)).toEqual({ offset: 7, length: 3 });
    expect(parseRange('bytes=-30', 10)).toEqual({ offset: 0, length: 10 });
    expect(parseRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=5-2', 10)).toBe('unsatisfiable');
    expect(parseRange('items=1-2', 10)).toBeNull();
  });
});
