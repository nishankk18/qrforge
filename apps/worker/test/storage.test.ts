/**
 * Storage quota & orphan clean-up: the orgs.storage_bytes counter (uploads, deletions), the plan limit on
 * POST /api/uploads, usage.storageBytes in /api/me, clean-up of unreferenced files when a template / brand-kit logo /
 * code goes away, and the nightly orphan sweep (resumable, 24 h grace).
 */
import { DEFAULT_DESIGN, PLANS } from '@qrforge/shared';
import type { Me, UploadResult } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORPHAN_SWEEP_STATE_KEY, runCron, sweepOrphanFiles } from '../src/cron';
import { DAY } from '../src/lib/time';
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
  const all = await env.FILES.list();
  if (all.objects.length) await env.FILES.delete(all.objects.map((o) => o.key));
});

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
function png(size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(PNG_HEAD);
  return out;
}

async function upload(auth: LoginResult, size = 1000, purpose = 'logo') {
  const form = new FormData();
  form.append('purpose', purpose);
  form.append('file', new File([png(size)], 'logo.png', { type: 'image/png' }));
  return call(env, 'POST', '/api/uploads', { cookie: auth.cookie, orgId: auth.orgId, formData: form });
}

async function storageBytes(orgId: string): Promise<number> {
  return (await env.DB.prepare('SELECT storage_bytes FROM orgs WHERE id = ?').bind(orgId).first<number>('storage_bytes'))!;
}

async function exists(key: string): Promise<boolean> {
  return (await env.FILES.head(key)) !== null;
}

const logoDesign = (key: string) => ({ ...DEFAULT_DESIGN, logo: { key, size: 0.2, excavate: true } });

describe('storage quota', () => {
  it('uploads add to the counter, which /api/me reports', async () => {
    const auth = await loginAs(env, 'up@example.com', { plan: 'starter' });
    const a = await upload(auth, 1000);
    expect(a.status).toBe(201);
    expect(((await a.json()) as UploadResult).size).toBe(1000);
    expect((await upload(auth, 2500)).status).toBe(201);
    expect(await storageBytes(auth.orgId)).toBe(3500);

    const me = (await (await call(env, 'GET', '/api/me', { cookie: auth.cookie })).json()) as Me;
    expect(me.usage.storageBytes).toBe(3500);
    expect(me.plan.limits.storageBytes).toBe(100 * 1024 * 1024);
  });

  it('plan limits: Starter 100 MB, Advanced (and the trial) 1 GB, Professional 5 GB', () => {
    expect(PLANS.starter.limits.storageBytes).toBe(100 * 1024 ** 2);
    expect(PLANS.advanced.limits.storageBytes).toBe(1024 ** 3);
    expect(PLANS.professional.limits.storageBytes).toBe(5 * 1024 ** 3);
  });

  it('over the limit → 402 plan_limit storageBytes, and nothing is stored', async () => {
    const auth = await loginAs(env, 'full@example.com', { plan: 'starter' });
    const limit = PLANS.starter.limits.storageBytes;
    await env.DB.prepare('UPDATE orgs SET storage_bytes = ? WHERE id = ?').bind(limit - 500, auth.orgId).run();

    const res = await upload(auth, 1000);
    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: { code: string; limit: string; message: string } };
    expect(body.error).toMatchObject({ code: 'plan_limit', limit: 'storageBytes' });
    expect(body.error.message).toMatch(/100 MB of file storage/);
    expect(await storageBytes(auth.orgId)).toBe(limit - 500);
    expect((await env.FILES.list({ prefix: `o/${auth.orgId}/` })).objects).toHaveLength(0);

    // A file that still fits is fine; exactly at the limit is allowed.
    expect((await upload(auth, 500)).status).toBe(201);
    expect(await storageBytes(auth.orgId)).toBe(limit);
  });
});

describe('clean-up of unreferenced files', () => {
  it('deleting a template deletes its logo unless something else uses it', async () => {
    const auth = await loginAs(env, 'tpl@example.com', { plan: 'advanced' });
    const a = ((await (await upload(auth, 700)).json()) as UploadResult).key;
    const b = ((await (await upload(auth, 300)).json()) as UploadResult).key;
    const save = async (name: string, key: string) =>
      (
        (await (
          await call(env, 'POST', '/api/templates', {
            cookie: auth.cookie,
            orgId: auth.orgId,
            json: { name, design: logoDesign(key) },
          })
        ).json()) as { id: string }
      ).id;
    const t1 = await save('Only here', a);
    const t2 = await save('Shared', b);
    await insertCode(env, { orgId: auth.orgId, design: logoDesign(b) });
    expect(await storageBytes(auth.orgId)).toBe(1000);

    expect((await call(env, 'DELETE', `/api/templates/${t1}`, { cookie: auth.cookie, orgId: auth.orgId })).status).toBe(200);
    expect(await exists(a)).toBe(false);
    expect(await storageBytes(auth.orgId)).toBe(300);

    expect((await call(env, 'DELETE', `/api/templates/${t2}`, { cookie: auth.cookie, orgId: auth.orgId })).status).toBe(200);
    expect(await exists(b)).toBe(true); // a code still uses it
    expect(await storageBytes(auth.orgId)).toBe(300);
  });

  it('replacing or removing the brand-kit logo deletes the old file', async () => {
    const auth = await loginAs(env, 'brand@example.com', { plan: 'advanced' });
    const first = ((await (await upload(auth, 400)).json()) as UploadResult).key;
    const second = ((await (await upload(auth, 600)).json()) as UploadResult).key;
    const patch = (brandDesign: unknown) =>
      call(env, 'PATCH', '/api/org', { cookie: auth.cookie, orgId: auth.orgId, json: { brandDesign } });

    expect((await patch(logoDesign(first))).status).toBe(200);
    expect((await patch({ ...logoDesign(first), fg: '#1F6F50' })).status).toBe(200);
    expect(await exists(first)).toBe(true); // same logo, other colour

    expect((await patch(logoDesign(second))).status).toBe(200);
    expect(await exists(first)).toBe(false);
    expect(await storageBytes(auth.orgId)).toBe(600);

    await insertCode(env, { orgId: auth.orgId, design: logoDesign(second) });
    expect((await patch(null)).status).toBe(200);
    expect(await exists(second)).toBe(true); // still on a code
  });

  it('deleting a code for good releases its files (shared files stay)', async () => {
    const auth = await loginAs(env, 'code@example.com', { plan: 'advanced' });
    const pdf = `o/${auth.orgId}/menu.pdf`;
    const logo = `o/${auth.orgId}/logo.png`;
    await env.FILES.put(pdf, new Uint8Array(900));
    await env.FILES.put(logo, new Uint8Array(100));
    await env.DB.prepare('UPDATE orgs SET storage_bytes = 1000 WHERE id = ?').bind(auth.orgId).run();
    const code = await insertCode(env, {
      orgId: auth.orgId,
      type: 'pdf',
      content: { fileKey: pdf, fileName: 'menu.pdf' },
      design: logoDesign(logo),
      deletedAt: Date.now(),
    });
    await insertCode(env, { orgId: auth.orgId, design: logoDesign(logo) });

    const res = await call(env, 'DELETE', `/api/codes/${code.id}`, {
      cookie: auth.cookie,
      orgId: auth.orgId,
      query: { permanent: 1 },
    });
    expect(res.status).toBe(200);
    expect(await exists(pdf)).toBe(false);
    expect(await exists(logo)).toBe(true);
    expect(await storageBytes(auth.orgId)).toBe(100);
  });

  it('the cron trash purge gives the bytes back too', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const auth = await loginAs(env, 'trash@example.com', { plan: 'advanced' });
    const pdf = `o/${auth.orgId}/old.pdf`;
    await env.FILES.put(pdf, new Uint8Array(1234));
    await env.DB.prepare('UPDATE orgs SET storage_bytes = 1234 WHERE id = ?').bind(auth.orgId).run();
    await insertCode(env, {
      orgId: auth.orgId,
      type: 'pdf',
      content: { fileKey: pdf, fileName: 'old.pdf' },
      deletedAt: Date.now() - 31 * DAY,
    });
    const r = await runCron(env, Date.now());
    expect(r.codesPurged).toBe(1);
    expect(r.filesDeleted).toBe(1);
    expect(await storageBytes(auth.orgId)).toBe(0);
  });
});

describe('nightly orphan sweep', () => {
  it('deletes files older than 24 h that nothing references and keeps the rest', async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    const k = (org: string, name: string) => `o/${org}/${name}`;
    const files: [string, number][] = [
      [k(a.orgId, 'code.png'), 10],
      [k(a.orgId, 'trashed.pdf'), 20],
      [k(a.orgId, 'template.png'), 30],
      [k(a.orgId, 'brand.png'), 40],
      [k(a.orgId, 'avatar.png'), 50],
      [k(a.orgId, 'orphan-1.png'), 60],
      [k(a.orgId, 'orphan-2.mp4'), 70],
      [k(b.orgId, 'orphan-3.png'), 80],
      [k('gone-org', 'orphan-4.png'), 90],
      ['t/ticket/screenshot.png', 5],
      ['o/bad key.png', 5],
    ];
    for (const [key, size] of files) await env.FILES.put(key, new Uint8Array(size));
    await env.DB.batch([
      env.DB.prepare('UPDATE orgs SET storage_bytes = 400 WHERE id = ?').bind(a.orgId),
      env.DB.prepare('UPDATE orgs SET storage_bytes = 80 WHERE id = ?').bind(b.orgId),
      env.DB.prepare(`INSERT INTO design_templates (id, org_id, name, design, created_at) VALUES ('t1', ?, 'T', ?, 0)`).bind(
        a.orgId,
        JSON.stringify(logoDesign(k(a.orgId, 'template.png'))),
      ),
      env.DB.prepare('UPDATE orgs SET brand_design = ? WHERE id = ?').bind(
        JSON.stringify(logoDesign(k(a.orgId, 'brand.png'))),
        a.orgId,
      ),
      env.DB.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').bind(
        `http://localhost:8787/f/${k(a.orgId, 'avatar.png')}`,
        a.userId,
      ),
    ]);
    await insertCode(env, { orgId: a.orgId, design: logoDesign(k(a.orgId, 'code.png')) });
    await insertCode(env, {
      orgId: a.orgId,
      type: 'pdf',
      content: { fileKey: k(a.orgId, 'trashed.pdf'), fileName: 'x.pdf' },
      deletedAt: Date.now(),
    });

    // Everything was uploaded just now: inside the 24 h grace period nothing goes.
    const young = await sweepOrphanFiles(env, Date.now());
    expect(young).toMatchObject({ checked: 0, deleted: 0, finished: true });

    const r = await sweepOrphanFiles(env, Date.now() + DAY + 60_000);
    // users.avatar_url only ever holds Google profile pictures, so an R2 key there does not keep a file (COST-7).
    expect(r).toMatchObject({ checked: 9, deleted: 5, bytes: 50 + 60 + 70 + 80 + 90, finished: true });
    const left = (await env.FILES.list()).objects.map((o) => o.key).sort();
    expect(left).toEqual(
      [
        k(a.orgId, 'code.png'),
        k(a.orgId, 'trashed.pdf'),
        k(a.orgId, 'template.png'),
        k(a.orgId, 'brand.png'),
        't/ticket/screenshot.png',
        'o/bad key.png',
      ].sort(),
    );
    expect(await storageBytes(a.orgId)).toBe(400 - 180);
    expect(await storageBytes(b.orgId)).toBe(0);
  });

  it('resumes after the key the previous run stopped at, then starts over', async () => {
    const a = await loginAs(env, 'resume@example.com');
    const keys = ['1.png', '2.png', '3.png'].map((n) => `o/${a.orgId}/${n}`);
    for (const key of keys) await env.FILES.put(key, new Uint8Array(10));
    await env.DB.prepare(
      `INSERT INTO cron_state (key, value, updated_at) VALUES (?, ?, 0)`,
    ).bind(ORPHAN_SWEEP_STATE_KEY, keys[1]).run();

    const later = Date.now() + 2 * DAY;
    const first = await sweepOrphanFiles(env, later);
    expect(first).toMatchObject({ checked: 1, deleted: 1, finished: true });
    expect(await exists(keys[2])).toBe(false);
    expect(await exists(keys[0])).toBe(true);
    const state = await env.DB.prepare('SELECT value FROM cron_state WHERE key = ?')
      .bind(ORPHAN_SWEEP_STATE_KEY)
      .first<string>('value');
    expect(state).toBe('');

    const second = await sweepOrphanFiles(env, later);
    expect(second).toMatchObject({ checked: 2, deleted: 2 });
    expect((await env.FILES.list({ prefix: 'o/' })).objects).toHaveLength(0);
  });

  it('runs as part of the daily cron', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const a = await loginAs(env, 'cron@example.com');
    await env.FILES.put(`o/${a.orgId}/x.png`, new Uint8Array(10));
    const r = await runCron(env, Date.now() + 2 * DAY);
    expect(r.errors).toEqual([]);
    expect(r).toMatchObject({ orphansChecked: 1, orphansDeleted: 1, orphanBytesFreed: 10 });
  });
});
