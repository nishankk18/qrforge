import type { Folder, ListResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

const api = (auth: LoginResult, method: string, path = '', json?: unknown) =>
  call(env, method, `/api/folders${path}`, { cookie: auth.cookie, orgId: auth.orgId, json });

describe('folders', () => {
  it('creates, lists (sorted, with code counts), renames and deletes', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    let res = await api(auth, 'POST', '', { name: '  Menus ' });
    expect(res.status).toBe(201);
    const menus = (await res.json()) as Folder;
    expect(menus).toMatchObject({ name: 'Menus', codeCount: 0 });
    const flyers = (await (await api(auth, 'POST', '', { name: 'flyers' })).json()) as Folder;

    await insertCode(env, { orgId: auth.orgId, folderId: menus.id });
    await insertCode(env, { orgId: auth.orgId, folderId: menus.id });
    await insertCode(env, { orgId: auth.orgId, folderId: menus.id, deletedAt: Date.now() });

    const list = (await (await api(auth, 'GET')).json()) as ListResponse<Folder>;
    expect(list.total).toBe(2);
    expect(list.items.map((f) => [f.name, f.codeCount])).toEqual([
      ['flyers', 0],
      ['Menus', 2],
    ]);

    res = await api(auth, 'POST', '', { name: 'MENUS' });
    expect(res.status).toBe(409);
    res = await api(auth, 'PATCH', `/${flyers.id}`, { name: 'menus' });
    expect(res.status).toBe(409);
    res = await api(auth, 'PATCH', `/${flyers.id}`, { name: 'Posters' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Folder).name).toBe('Posters');
    // renaming to its own name (different case) is fine
    expect((await api(auth, 'PATCH', `/${menus.id}`, { name: 'MENUS' })).status).toBe(200);
    expect((await api(auth, 'POST', '', { name: '' })).status).toBe(400);

    res = await api(auth, 'DELETE', `/${menus.id}`);
    expect(res.status).toBe(200);
    const left = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ? AND folder_id IS NULL',
    )
      .bind(auth.orgId)
      .first<{ n: number }>();
    expect(left!.n).toBe(3);
    expect((await api(auth, 'DELETE', `/${menus.id}`)).status).toBe(404);
  });

  it('is scoped to the org and role', async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: a.orgId, role: 'viewer' });
    const folder = (await (await api(a, 'POST', '', { name: 'Private' })).json()) as Folder;

    expect(((await (await api(b, 'GET')).json()) as ListResponse<Folder>).items).toEqual([]);
    expect((await api(b, 'PATCH', `/${folder.id}`, { name: 'Hacked' })).status).toBe(404);
    expect((await api(b, 'DELETE', `/${folder.id}`)).status).toBe(404);
    expect((await api(viewer, 'GET')).status).toBe(200);
    expect((await api(viewer, 'POST', '', { name: 'Nope' })).status).toBe(403);
    expect((await api(viewer, 'DELETE', `/${folder.id}`)).status).toBe(403);
  });

  it('needs an active plan to create', async () => {
    const auth = await loginAs(env, 'late@example.com', { plan: 'expired' });
    const res = await api(auth, 'POST', '', { name: 'x' });
    expect(res.status).toBe(402);
  });
});
