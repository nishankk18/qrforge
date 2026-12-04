import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSafeUrls } from '../src/lib/safety';
import { call, createTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});

describe('smoke', () => {
  it('GET /health', async () => {
    const res = await call(env, 'GET', '/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, environment: 'development' });
  });

  it('applies every migration table', async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{
      name: string;
    }>();
    const names = results.map((r) => r.name);
    for (const t of [
      'users',
      'sessions',
      'auth_tokens',
      'orgs',
      'memberships',
      'invites',
      'subscriptions',
      'webhook_events',
      'folders',
      'design_templates',
      'domains',
      'qr_codes',
      'scans',
      'usage_monthly',
      'feedback',
      'tickets',
      'ticket_messages',
      'article_vote_totals',
      'blocked_domains',
      'scan_daily',
      'rate_daily',
    ]) {
      expect(names).toContain(t);
    }
  });

  it('GET /api/me without a session → 401 JSON error', async () => {
    const res = await call(env, 'GET', '/api/me');
    expect(res.status).toBe(401);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: { code: 'unauthenticated', message: expect.any(String) } });
  });

  it('unknown /api path → JSON 404 (does not reach the scan router)', async () => {
    const res = await call(env, 'GET', '/api/nope/contact.vcf');
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('GET / on the short host redirects to the app', async () => {
    const res = await call(env, 'GET', '/');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('http://localhost:4321');
  });

  it('CORS allows APP_URL with credentials and X-Org-Id', async () => {
    const res = await call(env, 'OPTIONS', '/api/me', {
      headers: {
        Origin: 'http://localhost:4321',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'x-org-id',
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:4321');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(res.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toContain('x-org-id');
  });

  it('CORS does not allow foreign origins; foreign mutations are blocked', async () => {
    const pre = await call(env, 'OPTIONS', '/api/me', {
      headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
    });
    expect(pre.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const res = await call(env, 'POST', '/api/auth/logout', { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(403);
  });

  it('public files allow any origin', async () => {
    await env.FILES.put('o/test/logo.png', new Uint8Array([1, 2, 3]));
    const res = await call(env, 'OPTIONS', '/f/o/test/logo.png', {
      headers: { Origin: 'https://anything.example', 'Access-Control-Request-Method': 'GET' },
    });
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('public files are served with nosniff (uploads never render as HTML on the API origin)', async () => {
    const res = await call(env, 'GET', '/f/o/test/missing.png');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
  });

  it('assertSafeUrls handles more hosts than D1 allows bound parameters (100)', async () => {
    const urls = Array.from({ length: 60 }, (_, i) => `https://www.site${i}.example.com/page`);
    await expect(assertSafeUrls(env, urls)).resolves.toBeUndefined();
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('site59.example.com', 'test', Date.now())
      .run();
    await expect(assertSafeUrls(env, urls)).rejects.toMatchObject({ code: 'unsafe_url' });
    await env.DB.prepare('DELETE FROM blocked_domains').run();
  });
});
