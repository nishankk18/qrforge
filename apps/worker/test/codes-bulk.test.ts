import type { BulkCreateResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newId, newSlug } from '../src/lib/ids';
import { call, createTestEnv, insertCode, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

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

function bulk(auth: LoginResult, rows: unknown[]) {
  return call(env, 'POST', '/api/codes/bulk', { cookie: auth.cookie, orgId: auth.orgId, json: { rows } });
}

const urlRow = (n: number) => ({
  name: `Table ${n}`,
  type: 'url',
  mode: 'dynamic',
  content: { url: `example.com/t/${n}` },
});

async function seedDynamic(orgId: string, n: number) {
  const now = Date.now();
  const stmts = Array.from({ length: n }, () =>
    env.DB.prepare(
      `INSERT INTO qr_codes (id, org_id, name, type, mode, slug, content, design, created_at, updated_at)
       VALUES (?, ?, 'seed', 'url', 'dynamic', ?, '{"url":"https://example.com"}', '{}', ?, ?)`,
    ).bind(newId(), orgId, newSlug(10), now, now),
  );
  await env.DB.batch(stmts);
}

describe('POST /api/codes/bulk', () => {
  it('is not available on Starter and respects the row limit', async () => {
    const starter = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    let res = await bulk(starter, [urlRow(1)]);
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { limit: string } }).error.limit).toBe('bulk');

    const trial = await loginAs(env, 'trial@example.com');
    res = await bulk(
      trial,
      Array.from({ length: 101 }, (_, i) => urlRow(i)),
    );
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { limit: string } }).error.limit).toBe('bulkRows');

    const expired = await loginAs(env, 'expired@example.com', { plan: 'expired' });
    res = await bulk(expired, [urlRow(1)]);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('plan_expired');

    res = await bulk(trial, []);
    expect(res.status).toBe(400);
  });

  it('creates valid rows and reports per-row errors', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const other = await loginAs(env, 'other@example.com');
    await env.DB.prepare('INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, ?, ?)')
      .bind('f_other', other.orgId, 'Theirs', Date.now())
      .run();
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('evil.example', 'phishing', Date.now())
      .run();

    const res = await bulk(auth, [
      urlRow(0),
      { name: 'Broken', type: 'url', mode: 'dynamic', content: { url: 'not a url at all' } },
      {
        name: 'Guest WiFi',
        type: 'wifi',
        mode: 'static',
        content: { ssid: 'Guest', encryption: 'nopass' },
        tags: ['wifi'],
      },
      { name: 'Wrong mode', type: 'wifi', mode: 'dynamic', content: { ssid: 'x', encryption: 'nopass' } },
      { name: 'Evil', type: 'url', mode: 'dynamic', content: { url: 'https://evil.example/login' } },
      { ...urlRow(5), folderId: 'f_other' },
      'not even an object',
      { ...urlRow(7), rules: { geo: [{ countries: ['DE'], url: 'https://de.example' }] } },
      { ...urlRow(8), rules: { password: 'secret1' } },
    ]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as BulkCreateResponse;
    expect(body.created.map((c) => c.name)).toEqual(['Table 0', 'Guest WiFi', 'Table 8']);
    expect(body.created[0].slug).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(body.created[1].slug).toBeNull();
    expect(body.created[2].rules.hasPassword).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/pbkdf2|passwordHash|secret1/);

    const byRow = Object.fromEntries(body.errors.map((e) => [e.row, e]));
    expect(Object.keys(byRow).map(Number)).toEqual([1, 3, 4, 5, 6, 7]);
    expect(byRow[1].fields).toHaveProperty(['content.url']);
    expect(byRow[3].fields).toHaveProperty('mode');
    expect(byRow[4].fields).toHaveProperty(['content.url']);
    expect(byRow[4].message).toMatch(/not allowed/);
    expect(byRow[5].fields).toHaveProperty('folderId');
    expect(byRow[7].message).toMatch(/Professional/);

    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ?')
      .bind(auth.orgId)
      .first<{ n: number }>();
    expect(n!.n).toBe(3);
    const stored = await env.DB.prepare('SELECT rules, created_by FROM qr_codes WHERE id = ?')
      .bind(body.created[2].id)
      .first<{ rules: string; created_by: string }>();
    expect(JSON.parse(stored!.rules).passwordHash).toMatch(/^pbkdf2\$/);
    expect(stored!.created_by).toBe(auth.userId);
  });

  it('checks the total against the plan before creating anything', async () => {
    const auth = await loginAs(env, 'ann@example.com'); // trial = Advanced: 50 dynamic
    await seedDynamic(auth.orgId, 48);
    // a trashed code does not count
    await insertCode(env, { orgId: auth.orgId, deletedAt: Date.now() });
    const res = await bulk(auth, [urlRow(1), urlRow(2), urlRow(3)]);
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { limit: string } }).error.limit).toBe('dynamicCodes');
    const n = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ? AND deleted_at IS NULL',
    )
      .bind(auth.orgId)
      .first<{ n: number }>();
    expect(n!.n).toBe(48);

    // invalid rows don't count against the total; static rows count against the static limit
    const ok = await bulk(auth, [
      urlRow(1),
      urlRow(2),
      { name: 'bad', type: 'url', mode: 'dynamic', content: {} },
      { name: 'Text', type: 'text', mode: 'static', content: { text: 'hi' } },
    ]);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as BulkCreateResponse;
    expect(body.created).toHaveLength(3);
    expect(body.errors.map((e) => e.row)).toEqual([2]);
  });

  it('validates custom slugs within the upload and against existing codes', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    await insertCode(env, { orgId: pro.orgId, slug: 'taken' });
    const res = await bulk(pro, [
      { ...urlRow(0), slug: 'table-0' },
      { ...urlRow(1), slug: 'table-0' },
      { ...urlRow(2), slug: 'taken' },
      { ...urlRow(3), slug: 'api' },
      urlRow(4),
    ]);
    const body = (await res.json()) as BulkCreateResponse;
    expect(
      body.created.map((c) => (c.slug === 'table-0' ? c.slug : /^[0-9A-Za-z]{7}$/.test(c.slug ?? ''))),
    ).toEqual(['table-0', true]);
    expect(body.errors.map((e) => e.row)).toEqual([1, 2, 3]);
    for (const e of body.errors) expect(e.fields).toHaveProperty('slug');
  });

  it('viewers cannot bulk create', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    expect((await bulk(viewer, [urlRow(1)])).status).toBe(403);
  });
});
