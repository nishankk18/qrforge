/**
 * POST /api/codes/batch — one action on many codes with the single-endpoint rules (role, plan, org scoping,
 * blocked/trash states, restore limit guard, cache invalidation).
 */
import type { BatchCodesResponse } from '@qrforge/shared/api';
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

function batch(auth: LoginResult, body: unknown) {
  return call(env, 'POST', '/api/codes/batch', { cookie: auth.cookie, orgId: auth.orgId, json: body });
}

async function row(id: string) {
  return env.DB.prepare('SELECT status, folder_id, deleted_at, updated_at FROM qr_codes WHERE id = ?')
    .bind(id)
    .first<{ status: string; folder_id: string | null; deleted_at: number | null; updated_at: number }>();
}

describe('POST /api/codes/batch', () => {
  it('pauses and activates many codes; blocked, trashed and foreign codes are reported', async () => {
    const auth = await loginAs(env, 'ed@example.com', { plan: 'advanced' });
    const other = await loginAs(env, 'other@example.com', { plan: 'advanced' });
    const a = await insertCode(env, { orgId: auth.orgId, slug: 'batchA' });
    const b = await insertCode(env, { orgId: auth.orgId, status: 'paused' });
    const blocked = await insertCode(env, { orgId: auth.orgId, status: 'blocked' });
    const trashed = await insertCode(env, { orgId: auth.orgId, deletedAt: Date.now() });
    const foreign = await insertCode(env, { orgId: other.orgId });

    // Warm the scan cache for A: pausing must take effect at once.
    const warm = await call(env, 'GET', '/batchA');
    await warm.flush();
    expect(warm.status).toBe(302);

    const res = await batch(auth, {
      action: 'pause',
      ids: [a.id, b.id, blocked.id, trashed.id, foreign.id, 'nope', a.id],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as BatchCodesResponse;
    expect(body.updated).toBe(2); // A paused, B already paused
    expect(body.errors).toEqual([
      { id: blocked.id, message: expect.stringMatching(/blocked by our team/) },
      { id: trashed.id, message: expect.stringMatching(/Restore this code/) },
      { id: foreign.id, message: expect.stringMatching(/does not exist/) },
      { id: 'nope', message: expect.stringMatching(/does not exist/) },
    ]);
    expect((await row(a.id))!.status).toBe('paused');
    expect((await row(blocked.id))!.status).toBe('blocked');
    expect((await row(foreign.id))!.status).toBe('active');

    const scan = await call(env, 'GET', '/batchA');
    await scan.flush();
    expect(scan.status).not.toBe(302);

    const act = (await (await batch(auth, { action: 'activate', ids: [a.id, b.id] })).json()) as BatchCodesResponse;
    expect(act).toEqual({ updated: 2, errors: [] });
    expect((await row(b.id))!.status).toBe('active');
  });

  it('moves codes into a folder of the org, or out of every folder', async () => {
    const auth = await loginAs(env, 'mv@example.com', { plan: 'starter' });
    const other = await loginAs(env, 'mv2@example.com', { plan: 'starter' });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO folders (id, org_id, name, created_at) VALUES ('f1', ?, 'Flyers', 0)`).bind(auth.orgId),
      env.DB.prepare(`INSERT INTO folders (id, org_id, name, created_at) VALUES ('f2', ?, 'Theirs', 0)`).bind(other.orgId),
    ]);
    const a = await insertCode(env, { orgId: auth.orgId, mode: 'static', content: { url: 'https://a.example' } });
    const b = await insertCode(env, { orgId: auth.orgId });
    const trashed = await insertCode(env, { orgId: auth.orgId, deletedAt: Date.now() });

    const res = await batch(auth, { action: 'move', ids: [a.id, b.id, trashed.id], folderId: 'f1' });
    expect(((await res.json()) as BatchCodesResponse).updated).toBe(2);
    expect((await row(a.id))!.folder_id).toBe('f1');
    expect((await row(trashed.id))!.folder_id).toBeNull();

    // Another org's folder / missing folderId → 400 for the whole request.
    const foreignFolder = await batch(auth, { action: 'move', ids: [a.id], folderId: 'f2' });
    expect(foreignFolder.status).toBe(400);
    expect((await batch(auth, { action: 'move', ids: [a.id] })).status).toBe(400);

    const out = (await (await batch(auth, { action: 'move', ids: [a.id, b.id], folderId: null })).json()) as BatchCodesResponse;
    expect(out.updated).toBe(2);
    expect((await row(b.id))!.folder_id).toBeNull();
  });

  it('trash and restore, with the plan limit checked for the whole request', async () => {
    const auth = await loginAs(env, 'tr@example.com', { plan: 'starter' }); // 2 dynamic codes
    const a = await insertCode(env, { orgId: auth.orgId });
    const b = await insertCode(env, { orgId: auth.orgId });
    const res = await batch(auth, { action: 'trash', ids: [a.id, b.id] });
    expect(((await res.json()) as BatchCodesResponse).updated).toBe(2);
    expect((await row(a.id))!.deleted_at).not.toBeNull();

    // Two new dynamic codes take the free slots → restoring both no longer fits.
    const c = await insertCode(env, { orgId: auth.orgId });
    const full = await batch(auth, { action: 'restore', ids: [a.id, b.id] });
    expect(full.status).toBe(402);
    expect(((await full.json()) as { error: { limit: string } }).error.limit).toBe('dynamicCodes');
    expect((await row(a.id))!.deleted_at).not.toBeNull();

    const one = (await (await batch(auth, { action: 'restore', ids: [a.id, c.id] })).json()) as BatchCodesResponse;
    expect(one).toEqual({ updated: 2, errors: [] }); // c was never in the trash
    expect((await row(a.id))!.deleted_at).toBeNull();
    expect((await row(b.id))!.deleted_at).not.toBeNull();
  });

  it('needs the editor role, an active plan (except to trash) and valid input', async () => {
    const owner = await loginAs(env, 'own@example.com', { plan: 'advanced' });
    const viewer = await loginAs(env, 'view@example.com', { orgId: owner.orgId, role: 'viewer' });
    const code = await insertCode(env, { orgId: owner.orgId });
    expect((await batch(viewer, { action: 'pause', ids: [code.id] })).status).toBe(403);
    expect((await call(env, 'POST', '/api/codes/batch', { json: { action: 'pause', ids: [code.id] } })).status).toBe(401);

    expect((await batch(owner, { action: 'explode', ids: [code.id] })).status).toBe(400);
    expect((await batch(owner, { action: 'pause', ids: [] })).status).toBe(400);
    const tooMany = Array.from({ length: 201 }, () => newId());
    expect((await batch(owner, { action: 'pause', ids: tooMany })).status).toBe(400);

    const expired = await loginAs(env, 'exp@example.com', { plan: 'expired' });
    const old = await insertCode(env, { orgId: expired.orgId });
    const paused = await batch(expired, { action: 'pause', ids: [old.id] });
    expect(paused.status).toBe(402);
    expect(((await paused.json()) as { error: { code: string } }).error.code).toBe('plan_expired');
    // An expired workspace is locked as a whole (rules of 2026-09-27): trashing is locked too until it renews.
    const trash = await batch(expired, { action: 'trash', ids: [old.id] });
    expect(trash.status).toBe(402);
    expect(((await trash.json()) as { error: { code: string } }).error.code).toBe('plan_expired');
    const live = await loginAs(env, 'live@example.com', { plan: 'advanced' });
    const mine = await insertCode(env, { orgId: live.orgId });
    expect(((await (await batch(live, { action: 'trash', ids: [mine.id] })).json()) as BatchCodesResponse).updated).toBe(1);
  });

  it('handles 200 codes in one request', async () => {
    const auth = await loginAs(env, 'many@example.com', { plan: 'professional' });
    const now = Date.now();
    const ids = Array.from({ length: 200 }, () => newId());
    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare(
          `INSERT INTO qr_codes (id, org_id, name, type, mode, slug, content, design, created_at, updated_at)
           VALUES (?, ?, 'n', 'url', 'dynamic', ?, '{"url":"https://example.com"}', '{}', ?, ?)`,
        ).bind(id, auth.orgId, newSlug(10), now, now),
      ),
    );
    const res = (await (await batch(auth, { action: 'pause', ids })).json()) as BatchCodesResponse;
    expect(res).toEqual({ updated: 200, errors: [] });
    const paused = await env.DB.prepare("SELECT COUNT(*) AS n FROM qr_codes WHERE org_id = ? AND status = 'paused'")
      .bind(auth.orgId)
      .first<number>('n');
    expect(paused).toBe(200);
  });
});
