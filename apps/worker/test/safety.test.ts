import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../src/lib/http';
import {
  SAFE_BROWSING_ENDPOINT,
  assertSafeUrls,
  findUnsafeUrls,
  hostnameCandidates,
  safeBrowsingLookup,
  type FetchLike,
} from '../src/lib/safety';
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
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const withKey = () => ({ ...env, SAFE_BROWSING_API_KEY: 'test-key' });

/** The parts of a Safe Browsing `threatMatches:find` request body that the tests read. */
interface SafeBrowsingRequestBody {
  client: { clientId: string; clientVersion: string };
  threatInfo: {
    threatTypes: string[];
    platformTypes: string[];
    threatEntryTypes: string[];
    threatEntries: { url: string }[];
  };
}

/** Fake Safe Browsing API: flags every URL containing "malware". Records request bodies. */
function fakeSafeBrowsing() {
  const requests: { url: string; body: SafeBrowsingRequestBody }[] = [];
  const fetchFn = vi.fn<FetchLike>(async (input, init) => {
    const body = JSON.parse(String(init?.body)) as SafeBrowsingRequestBody;
    requests.push({ url: String(input), body });
    const matches = body.threatInfo.threatEntries
      .filter((e) => e.url.includes('malware'))
      .map((e) => ({ threatType: 'MALWARE', platformType: 'ANY_PLATFORM', threat: { url: e.url } }));
    return new Response(JSON.stringify(matches.length ? { matches } : {}), {
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return { fetchFn, requests };
}

async function block(hostname: string) {
  await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
    .bind(hostname, 'test', Date.now())
    .run();
}

describe('scheme and format', () => {
  it('only accepts absolute http(s) URLs where a web address is expected', async () => {
    const issues = await findUnsafeUrls(env, [
      'https://ok.example/path',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://files.example',
      '/relative/path',
      'https://user:pass@bank.example',
      'mailto:hi@example.com',
      'tel:+15550100',
    ]);
    expect(issues.map((i) => [i.url, i.reason])).toEqual([
      ['javascript:alert(1)', 'scheme'],
      ['data:text/html,<script>alert(1)</script>', 'scheme'],
      ['ftp://files.example', 'scheme'],
      ['/relative/path', 'scheme'],
      ['https://user:pass@bank.example', 'invalid'],
      ['mailto:hi@example.com', 'scheme'],
      ['tel:+15550100', 'scheme'],
    ]);
  });

  it('accepts mailto:/tel: only when asked to (link lists)', async () => {
    const issues = await findUnsafeUrls(
      env,
      ['mailto:hi@example.com', 'tel:+1 555 0100', 'mailto:<bad>', 'javascript:x'],
      {
        allowContactLinks: true,
      },
    );
    expect(issues.map((i) => i.url)).toEqual(['mailto:<bad>', 'javascript:x']);
  });
});

describe('blocklist', () => {
  it('matches exact hosts and parent domains, case-insensitively', async () => {
    await block('evil.example');
    await block('localhost');
    expect(hostnameCandidates('a.b.evil.example')).toEqual([
      'a.b.evil.example',
      'b.evil.example',
      'evil.example',
    ]);
    const issues = await findUnsafeUrls(env, [
      'https://evil.example',
      'https://Login.EVIL.example/x',
      'https://notevil.example',
      'http://localhost:8080/admin',
    ]);
    expect(issues.map((i) => [i.url, i.reason])).toEqual([
      ['https://evil.example', 'blocked'],
      ['https://Login.EVIL.example/x', 'blocked'],
      ['http://localhost:8080/admin', 'blocked'],
    ]);
    expect(issues[0].message).toBe('Links to evil.example are not allowed.');
  });

  it('assertSafeUrls throws 400 unsafe_url pointing at the field', async () => {
    await block('evil.example');
    const err = await assertSafeUrls(env, ['https://good.example', 'https://evil.example/x'], {
      fieldOf: (u) => (u.includes('evil') ? 'content.links.1.url' : 'content.links.0.url'),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({
      code: 'unsafe_url',
      status: 400,
      fields: { 'content.links.1.url': expect.any(String) },
    });
    await expect(assertSafeUrls(env, ['https://good.example'])).resolves.toBeUndefined();
    await expect(assertSafeUrls(env, [])).resolves.toBeUndefined();
  });
});

describe('Google Safe Browsing v4', () => {
  it('is skipped without an API key', async () => {
    const { fetchFn } = fakeSafeBrowsing();
    expect((await safeBrowsingLookup(env, ['https://malware.example'], { fetch: fetchFn })).size).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sends a threatMatches:find request and maps matches back to URLs', async () => {
    const { fetchFn, requests } = fakeSafeBrowsing();
    const matches = await safeBrowsingLookup(
      withKey(),
      ['https://ok.example', 'https://malware.example/x', 'https://ok.example'],
      {
        fetch: fetchFn,
      },
    );
    expect([...matches]).toEqual([['https://malware.example/x', 'MALWARE']]);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`${SAFE_BROWSING_ENDPOINT}?key=test-key`);
    expect(requests[0].body).toMatchObject({
      client: { clientId: expect.any(String), clientVersion: expect.any(String) },
      threatInfo: {
        threatTypes: expect.arrayContaining(['MALWARE', 'SOCIAL_ENGINEERING']),
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: [{ url: 'https://ok.example' }, { url: 'https://malware.example/x' }],
      },
    });
    expect(fetchFn.mock.calls[0][1]?.method).toBe('POST');
  });

  it('batches up to 500 URLs per request', async () => {
    const { fetchFn, requests } = fakeSafeBrowsing();
    const urls = Array.from(
      { length: 1201 },
      (_, i) => `https://site${i}.example/${i === 1200 ? 'malware' : ''}`,
    );
    const matches = await safeBrowsingLookup(withKey(), urls, { fetch: fetchFn });
    expect(requests.map((r) => r.body.threatInfo.threatEntries.length)).toEqual([500, 500, 201]);
    expect([...matches.keys()]).toEqual(['https://site1200.example/malware']);
  });

  it('fails open on timeouts and HTTP errors (with a warning)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const hanging: FetchLike = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const started = Date.now();
    let matches = await safeBrowsingLookup(withKey(), ['https://malware.example'], {
      fetch: hanging,
      timeoutMs: 50,
    });
    expect(matches.size).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('timed out'));

    const failing: FetchLike = async () => new Response('quota', { status: 429 });
    matches = await safeBrowsingLookup(withKey(), ['https://malware.example'], { fetch: failing });
    expect(matches.size).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 429'));

    const garbage: FetchLike = async () => new Response('not json');
    matches = await safeBrowsingLookup(withKey(), ['https://malware.example'], { fetch: garbage });
    expect(matches.size).toBe(0);
  });

  it('only asks about URLs that passed the cheaper checks', async () => {
    await block('blocked.example');
    const { fetchFn, requests } = fakeSafeBrowsing();
    const issues = await findUnsafeUrls(
      withKey(),
      ['https://blocked.example', 'javascript:x', 'https://malware.example', 'https://fine.example'],
      { fetch: fetchFn },
    );
    expect(issues.map((i) => i.reason)).toEqual(['scheme', 'blocked', 'safe_browsing']);
    expect(requests[0].body.threatInfo.threatEntries).toEqual([
      { url: 'https://malware.example' },
      { url: 'https://fine.example' },
    ]);
  });

  it('blocks flagged destinations when creating and updating codes', async () => {
    const { fetchFn } = fakeSafeBrowsing();
    // Only Safe Browsing calls are faked; anything else (e.g. Miniflare internals) goes to the real fetch.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).startsWith(SAFE_BROWSING_ENDPOINT)
        ? fetchFn(input, init)
        : realFetch(input, init),
    );
    const envWithKey = withKey();
    const auth = await loginAs(env, 'ann@example.com');
    const create = (url: string) =>
      call(envWithKey, 'POST', '/api/codes', {
        cookie: auth.cookie,
        json: { name: 'x', type: 'url', mode: 'dynamic', content: { url } },
      });
    let res = await create('https://malware.example/download');
    expect(res.status).toBe(400);
    const err = ((await res.json()) as { error: { code: string; fields: Record<string, string> } }).error;
    expect(err.code).toBe('unsafe_url');
    expect(err.fields).toHaveProperty(['content.url']);

    res = await create('https://fine.example');
    expect(res.status).toBe(201);
    const code = (await res.json()) as { id: string };
    res = await call(envWithKey, 'PATCH', `/api/codes/${code.id}`, {
      cookie: auth.cookie,
      json: { content: { url: 'https://malware.example' } },
    });
    expect(res.status).toBe(400);
    expect(fetchFn).toHaveBeenCalled();
  });
});
