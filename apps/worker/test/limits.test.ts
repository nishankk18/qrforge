import { getEffectivePlan, type PlanId, type PlanInfo, type QrMode } from '@qrforge/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadPlanInfo } from '../src/lib/context';
import type { OrgRow } from '../src/lib/db';
import { HttpError } from '../src/lib/http';
import { newId, newSlug } from '../src/lib/ids';
import {
  assertBulkRows,
  assertCanAddDomain,
  assertCanAddSeats,
  assertCanCreateCodeMix,
  assertCanCreateCodes,
  assertCodeFeatures,
  codeLimitGuard,
} from '../src/lib/limits';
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

const planOf = (id: PlanId | 'none'): PlanInfo =>
  id === 'none' ? getEffectivePlan({}, []) : getEffectivePlan({ planOverride: id }, []);

async function orgPlan(orgId: string): Promise<PlanInfo> {
  const org = await env.DB.prepare('SELECT * FROM orgs WHERE id = ?').bind(orgId).first<OrgRow>();
  return loadPlanInfo(env.DB, org!);
}

async function seed(orgId: string, mode: QrMode, n: number, opts: { trashed?: boolean } = {}) {
  const now = Date.now();
  const stmts = Array.from({ length: n }, () =>
    env.DB.prepare(
      `INSERT INTO qr_codes (id, org_id, name, type, mode, slug, content, design, created_at, updated_at, deleted_at)
       VALUES (?, ?, 'seed', ?, ?, ?, ?, '{}', ?, ?, ?)`,
    ).bind(
      newId(),
      orgId,
      mode === 'dynamic' ? 'url' : 'text',
      mode,
      mode === 'dynamic' ? newSlug(10) : null,
      mode === 'dynamic' ? '{"url":"https://example.com"}' : '{"text":"hi"}',
      now,
      now,
      opts.trashed ? now : null,
    ),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

async function expectHttpError(p: Promise<unknown> | (() => unknown), code: string, limit?: string) {
  let err: unknown;
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(HttpError);
  expect((err as HttpError).code).toBe(code);
  if (limit) expect((err as HttpError).limit).toBe(limit);
  expect((err as HttpError).status).toBe(402);
}

describe('code limits', () => {
  it('Starter: 2 dynamic codes', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const plan = await orgPlan(auth.orgId);
    expect(plan.plan).toBe('starter');
    await seed(auth.orgId, 'dynamic', 1);
    await assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic');
    await expectHttpError(
      assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic', 2),
      'plan_limit',
      'dynamicCodes',
    );
    await seed(auth.orgId, 'dynamic', 1);
    await expectHttpError(
      assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic'),
      'plan_limit',
      'dynamicCodes',
    );
    // over the API: same answer, with a friendly message
    const res = await call(env, 'POST', '/api/codes', {
      cookie: auth.cookie,
      json: { name: 'x', type: 'url', mode: 'dynamic', content: { url: 'https://example.com' } },
    });
    expect(res.status).toBe(402);
    const body = (await res.json()) as { error: { code: string; limit: string; message: string } };
    expect(body.error).toMatchObject({ code: 'plan_limit', limit: 'dynamicCodes' });
    expect(body.error.message).toBe('Your plan allows 2 dynamic QR codes. Upgrade to add more.');
  });

  it('Starter: 100 static codes (checked separately from dynamic)', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const plan = await orgPlan(auth.orgId);
    await seed(auth.orgId, 'dynamic', 2);
    await seed(auth.orgId, 'static', 99);
    const staticBody = { name: 'Note', type: 'text', mode: 'static', content: { text: 'hello' } };
    let res = await call(env, 'POST', '/api/codes', { cookie: auth.cookie, json: staticBody });
    expect(res.status).toBe(201);
    res = await call(env, 'POST', '/api/codes', { cookie: auth.cookie, json: staticBody });
    expect(res.status).toBe(402);
    expect(((await res.json()) as { error: { limit: string } }).error.limit).toBe('staticCodes');
    await expectHttpError(
      assertCanCreateCodeMix(env.DB, auth.orgId, plan, { static: 1 }),
      'plan_limit',
      'staticCodes',
    );
  });

  it('trial = Advanced limits (50 dynamic, 1,000 static)', async () => {
    const auth = await loginAs(env, 'trial@example.com');
    const plan = await orgPlan(auth.orgId);
    expect(plan).toMatchObject({ plan: 'advanced', source: 'trial' });
    await seed(auth.orgId, 'dynamic', 49);
    await assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic');
    await seed(auth.orgId, 'dynamic', 1);
    await expectHttpError(
      assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic'),
      'plan_limit',
      'dynamicCodes',
    );
    await assertCanCreateCodes(env.DB, auth.orgId, plan, 'static', 1000);
    await expectHttpError(
      assertCanCreateCodes(env.DB, auth.orgId, plan, 'static', 1001),
      'plan_limit',
      'staticCodes',
    );
  });

  it('trashed codes are not counted', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const plan = await orgPlan(auth.orgId);
    await seed(auth.orgId, 'dynamic', 1);
    await seed(auth.orgId, 'dynamic', 5, { trashed: true });
    await assertCanCreateCodes(env.DB, auth.orgId, plan, 'dynamic');
  });

  it('expired plans cannot create anything', async () => {
    const auth = await loginAs(env, 'late@example.com', { plan: 'expired' });
    const plan = await orgPlan(auth.orgId);
    expect(plan.plan).toBe('none');
    await expectHttpError(assertCanCreateCodes(env.DB, auth.orgId, plan, 'static'), 'plan_expired');
    await expectHttpError(assertCanAddSeats(env.DB, auth.orgId, plan), 'plan_expired');
    await expectHttpError(assertCanAddDomain(env.DB, auth.orgId, plan), 'plan_expired');
    await expectHttpError(() => assertBulkRows(plan, 1), 'plan_expired');
    await expectHttpError(() => assertCodeFeatures(plan, {}), 'plan_expired');
  });

  it('Professional has unlimited static codes', async () => {
    const plan = planOf('professional');
    await assertCanCreateCodes(env.DB, 'any-org', plan, 'static', 1_000_000);
    expect(codeLimitGuard('any-org', plan, 'static')).toEqual({ sql: '1 = 1', params: [] });
    await expectHttpError(
      assertCanCreateCodes(env.DB, 'any-org', plan, 'dynamic', 251),
      'plan_limit',
      'dynamicCodes',
    );
  });

  it('the SQL guard keeps concurrent inserts inside the limit', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const plan = await orgPlan(auth.orgId);
    await seed(auth.orgId, 'dynamic', 1);
    const guard = codeLimitGuard(auth.orgId, plan, 'dynamic');
    const insert = () =>
      env.DB.prepare(
        `INSERT INTO qr_codes (id, org_id, name, type, mode, slug, content, design, created_at, updated_at)
         SELECT ?, ?, 'race', 'url', 'dynamic', ?, '{}', '{}', 0, 0 WHERE ${guard.sql}`,
      ).bind(newId(), auth.orgId, newSlug(10), ...guard.params);
    const results = await env.DB.batch([insert(), insert(), insert()]);
    expect(results.map((r) => r.meta.changes)).toEqual([1, 0, 0]);
  });
});

describe('seats, domains and bulk', () => {
  it('seats include pending invites', async () => {
    const auth = await loginAs(env, 'owner@example.com', { plan: 'advanced' }); // 2 seats
    const plan = await orgPlan(auth.orgId);
    await assertCanAddSeats(env.DB, auth.orgId, plan);
    await env.DB.prepare(
      `INSERT INTO invites (id, public_id, org_id, email, role, expires_at, created_at) VALUES (?, ?, ?, ?, 'editor', ?, ?)`,
    )
      .bind(newId(), newId(), auth.orgId, 'new@example.com', Date.now() + 86_400_000, Date.now())
      .run();
    await expectHttpError(assertCanAddSeats(env.DB, auth.orgId, plan), 'plan_limit', 'seats');
  });

  it('custom domains: Professional only, one domain', async () => {
    const adv = await loginAs(env, 'adv@example.com', { plan: 'advanced' });
    await expectHttpError(
      assertCanAddDomain(env.DB, adv.orgId, await orgPlan(adv.orgId)),
      'plan_limit',
      'customDomain',
    );
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const plan = await orgPlan(pro.orgId);
    await assertCanAddDomain(env.DB, pro.orgId, plan);
    await env.DB.prepare(
      `INSERT INTO domains (id, org_id, hostname, status, created_at, updated_at) VALUES (?, ?, 'qr.example.org', 'pending', 0, 0)`,
    )
      .bind(newId(), pro.orgId)
      .run();
    await expectHttpError(assertCanAddDomain(env.DB, pro.orgId, plan), 'plan_limit', 'customDomains');
  });

  it('bulk rows per plan', async () => {
    await expectHttpError(() => assertBulkRows(planOf('starter'), 1), 'plan_limit', 'bulk');
    assertBulkRows(planOf('advanced'), 100);
    await expectHttpError(() => assertBulkRows(planOf('advanced'), 101), 'plan_limit', 'bulkRows');
    assertBulkRows(planOf('professional'), 500);
  });
});

describe('assertCodeFeatures', () => {
  it('maps settings to plan features', async () => {
    const starter = planOf('starter');
    const advanced = planOf('advanced');
    const pro = planOf('professional');
    assertCodeFeatures(starter, { rules: {}, utm: {}, pixels: {} });
    await expectHttpError(
      () => assertCodeFeatures(starter, { rules: { expiresAt: 1 } }),
      'plan_limit',
      'passwordExpiry',
    );
    await expectHttpError(
      () => assertCodeFeatures(starter, { rules: { password: 'abcd' } }),
      'plan_limit',
      'passwordExpiry',
    );
    await expectHttpError(
      () => assertCodeFeatures(starter, { pixels: { metaPixelId: '12345' } }),
      'plan_limit',
      'utmPixels',
    );
    assertCodeFeatures(advanced, { rules: { scanLimit: 10, password: 'abcd' }, utm: { source: 'x' } });
    await expectHttpError(
      () =>
        assertCodeFeatures(advanced, {
          rules: {
            ab: {
              variants: [
                { url: 'https://a.example', weight: 1 },
                { url: 'https://b.example', weight: 1 },
              ],
            },
          },
        }),
      'plan_limit',
      'smartRedirects',
    );
    await expectHttpError(
      () => assertCodeFeatures(advanced, { slug: 'my-slug' }),
      'plan_limit',
      'customSlug',
    );
    await expectHttpError(
      () => assertCodeFeatures(advanced, { domainId: 'd1' }),
      'plan_limit',
      'customDomain',
    );
    assertCodeFeatures(pro, {
      rules: { device: { ios: 'https://apple.example' }, passwordHash: 'pbkdf2$…' },
      slug: 'my-slug',
      domainId: 'd1',
      pixels: { googleTagId: 'G-ABC1234' },
    });
  });
});
