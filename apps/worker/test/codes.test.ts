import type { Code, CodeSummary, FeedbackListResponse, ListCodesResponse } from '@qrforge/shared/api';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeRow } from '../src/lib/db';
import { newId } from '../src/lib/ids';
import { call, createTestEnv, insertCode, loginAs, resetDb, type LoginResult, type TestEnv } from './helpers';

// Record edge-cache invalidations (the real implementation belongs to W-SCAN).
const cache = vi.hoisted(() => ({
  invalidations: [] as { slug: string | null; domainHostname?: string | null }[],
}));
vi.mock('../src/scan/cache', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/scan/cache')>();
  return {
    ...mod,
    invalidateCodeCache: vi.fn(
      async (_env: unknown, code: { slug: string | null; domainHostname?: string | null }) => {
        cache.invalidations.push(code);
      },
    ),
  };
});

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
  cache.invalidations.length = 0;
});

type Auth = LoginResult;

function api(
  auth: Auth,
  method: string,
  path: string,
  json?: unknown,
  query?: Record<string, string | number>,
) {
  return call(env, method, `/api/codes${path}`, { cookie: auth.cookie, orgId: auth.orgId, json, query });
}

async function create(auth: Auth, body: Record<string, unknown>): Promise<Code> {
  const res = await api(auth, 'POST', '', body);
  if (res.status !== 201) throw new Error(`create failed ${res.status}: ${await res.text()}`);
  return (await res.json()) as Code;
}

async function errorOf(res: Response) {
  return (
    (await res.json()) as {
      error: { code: string; message: string; limit?: string; fields?: Record<string, string> };
    }
  ).error;
}

async function dbRow(id: string): Promise<CodeRow | null> {
  return env.DB.prepare('SELECT * FROM qr_codes WHERE id = ?').bind(id).first<CodeRow>();
}

const URL_CODE = { name: 'Spring menu', type: 'url', mode: 'dynamic', content: { url: 'example.com/menu' } };

describe('POST /api/codes', () => {
  it('creates a dynamic URL code with a generated slug', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, URL_CODE);
    expect(code.slug).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(code.shortUrl).toBe(`http://localhost:8787/${code.slug}`);
    expect(code.qrPayload).toBe(code.shortUrl);
    expect(code.content).toEqual({ url: 'https://example.com/menu' });
    expect(code.design.ecc).toBe('M');
    expect(code.status).toBe('active');
    expect(code.rules).toEqual({ hasPassword: false });
    expect(code.tags).toEqual([]);
    const row = await dbRow(code.id);
    expect(row?.org_id).toBe(auth.orgId);
    expect(row?.created_by).toBe(auth.userId);
    expect(cache.invalidations).toContainEqual({ slug: code.slug, domainHostname: null });
  });

  it('creates a static WiFi code without a slug', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, {
      name: 'Guest WiFi',
      type: 'wifi',
      mode: 'static',
      content: { ssid: 'Cafe', password: 'secret12', encryption: 'WPA' },
      tags: ['wifi', 'wifi', 'lobby'],
    });
    expect(code.slug).toBeNull();
    expect(code.shortUrl).toBeNull();
    expect(code.qrPayload).toBe('WIFI:T:WPA;S:Cafe;P:secret12;;');
    expect(code.tags).toEqual(['wifi', 'lobby']);
  });

  it('validates mode per type and content per type', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    let res = await api(auth, 'POST', '', {
      name: 'x',
      type: 'wifi',
      mode: 'dynamic',
      content: { ssid: 'a', encryption: 'nopass' },
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty('mode');

    res = await api(auth, 'POST', '', { ...URL_CODE, content: { url: 'javascript:alert(1)' } });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty(['content.url']);

    res = await api(auth, 'POST', '', { ...URL_CODE, name: '' });
    expect(res.status).toBe(400);
    expect(await dbCount()).toBe(0);
  });

  it('rejects dynamic-only settings on static codes', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const TEXT_CODE = { name: 'Note', type: 'text', mode: 'static', content: { text: 'Hello' } };
    const res = await api(auth, 'POST', '', {
      ...TEXT_CODE,
      utm: { source: 'flyer' },
      rules: { expiresAt: Date.now() + 1000 },
    });
    expect(res.status).toBe(400);
    const err = await errorOf(res);
    expect(err.code).toBe('validation');
    expect(err.fields).toMatchObject({ rules: expect.any(String), utm: expect.any(String) });
    // empty values are fine
    const ok = await api(auth, 'POST', '', {
      ...TEXT_CODE,
      utm: null,
      pixels: null,
      rules: {},
    });
    expect(ok.status).toBe(201);
  });

  it('gates rules, UTM and pixels by plan features', async () => {
    const starter = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    let res = await api(starter, 'POST', '', { ...URL_CODE, rules: { password: 'hunter22' } });
    expect(res.status).toBe(402);
    expect(await errorOf(res)).toMatchObject({ code: 'plan_limit', limit: 'passwordExpiry' });
    res = await api(starter, 'POST', '', { ...URL_CODE, utm: { source: 'flyer' } });
    expect((await errorOf(res)).limit).toBe('utmPixels');

    const trial = await loginAs(env, 'trial@example.com');
    res = await api(trial, 'POST', '', {
      ...URL_CODE,
      rules: { geo: [{ countries: ['de'], url: 'https://de.example.com' }] },
    });
    expect(res.status).toBe(402);
    expect((await errorOf(res)).limit).toBe('smartRedirects');
    res = await api(trial, 'POST', '', { ...URL_CODE, rules: { scanLimit: 100 }, utm: { source: 'flyer' } });
    expect(res.status).toBe(201);
  });

  it('only allows smart redirects on Website URL codes', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const res = await api(pro, 'POST', '', {
      name: 'Card',
      type: 'text',
      mode: 'dynamic',
      content: { text: 'Hello' },
      rules: { device: { ios: 'https://apple.example.com' } },
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty('rules');
  });

  it('refuses when the trial is over', async () => {
    const auth = await loginAs(env, 'late@example.com', { plan: 'expired' });
    const res = await api(auth, 'POST', '', URL_CODE);
    expect(res.status).toBe(402);
    expect((await errorOf(res)).code).toBe('plan_expired');
  });

  it('viewers cannot create; anonymous users get 401', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    expect((await api(viewer, 'POST', '', URL_CODE)).status).toBe(403);
    expect((await call(env, 'POST', '/api/codes', { json: URL_CODE })).status).toBe(401);
  });

  it('never returns or leaks the password hash', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, { ...URL_CODE, rules: { password: 'open sesame', scanLimit: 10 } });
    expect(code.rules).toEqual({ hasPassword: true, scanLimit: 10, passwordHash: undefined });
    expect(JSON.stringify(code)).not.toMatch(/pbkdf2|open sesame|passwordHash|"password"/);

    const stored = JSON.parse((await dbRow(code.id))!.rules) as Record<string, unknown>;
    expect(stored.passwordHash).toMatch(/^pbkdf2\$10000\$/);
    expect(stored).not.toHaveProperty('password');

    const get = await api(auth, 'GET', `/${code.id}`);
    const getText = await get.text();
    expect(getText).not.toMatch(/pbkdf2|passwordHash|open sesame/);
    expect(JSON.parse(getText).rules.hasPassword).toBe(true);

    const list = await api(auth, 'GET', '');
    const listText = await list.text();
    expect(listText).not.toMatch(/pbkdf2|passwordHash/);
    expect((JSON.parse(listText) as ListCodesResponse).items[0].hasPassword).toBe(true);

    const patched = await api(auth, 'PATCH', `/${code.id}`, { name: 'Renamed' });
    expect(await patched.text()).not.toMatch(/pbkdf2|passwordHash/);
    const dup = await api(auth, 'POST', `/${code.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(await dup.text()).not.toMatch(/pbkdf2|passwordHash/);
  });

  it('enforces custom slug rules', async () => {
    const trial = await loginAs(env, 'trial@example.com');
    let res = await api(trial, 'POST', '', { ...URL_CODE, slug: 'spring-menu' });
    expect(res.status).toBe(402);
    expect((await errorOf(res)).limit).toBe('customSlug');

    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const code = await create(pro, { ...URL_CODE, slug: 'spring-menu' });
    expect(code.slug).toBe('spring-menu');
    expect(code.shortUrl).toBe('http://localhost:8787/spring-menu');
    expect(cache.invalidations).toContainEqual({ slug: 'spring-menu', domainHostname: null });

    res = await api(pro, 'POST', '', { ...URL_CODE, slug: 'spring-menu' });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).fields).toHaveProperty('slug');

    for (const reserved of ['api', 'Admin', 'health', 'login']) {
      res = await api(pro, 'POST', '', { ...URL_CODE, slug: reserved });
      expect(res.status, reserved).toBe(400);
    }
    for (const bad of ['ab', 'has space', 'a/b', 'x'.repeat(33)]) {
      res = await api(pro, 'POST', '', { ...URL_CODE, slug: bad });
      expect(res.status, bad).toBe(400);
    }
    // slugs are case-sensitive: a different case is a different link
    expect((await api(pro, 'POST', '', { ...URL_CODE, slug: 'Spring-Menu' })).status).toBe(201);
    // static codes have no slug
    res = await api(pro, 'POST', '', {
      name: 'Note',
      type: 'text',
      mode: 'static',
      content: { text: 'Hello' },
      slug: 'static-one',
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty('slug');
  });

  it('only uses connected custom domains of the same org', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const other = await loginAs(env, 'other@example.com', { plan: 'professional' });
    const now = Date.now();
    const insertDomain = (id: string, orgId: string, hostname: string, status: string) =>
      env.DB.prepare(
        'INSERT INTO domains (id, org_id, hostname, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
        .bind(id, orgId, hostname, status, now, now)
        .run();
    await insertDomain('dom_active', pro.orgId, 'qr.cafe.example', 'active');
    await insertDomain('dom_pending', pro.orgId, 'go.cafe.example', 'pending');
    await insertDomain('dom_other', other.orgId, 'qr.other.example', 'active');

    expect((await api(pro, 'POST', '', { ...URL_CODE, domainId: 'dom_other' })).status).toBe(400);
    expect((await api(pro, 'POST', '', { ...URL_CODE, domainId: 'dom_pending' })).status).toBe(400);
    const code = await create(pro, { ...URL_CODE, domainId: 'dom_active' });
    expect(code.domainId).toBe('dom_active');
    expect(code.shortUrl).toBe(`https://qr.cafe.example/${code.slug}`);
    expect(cache.invalidations).toContainEqual({ slug: code.slug, domainHostname: 'qr.cafe.example' });

    const trial = await loginAs(env, 'trial@example.com');
    const res = await api(trial, 'POST', '', { ...URL_CODE, domainId: 'dom_active' });
    expect((await errorOf(res)).limit).toBe('customDomain');
  });

  it('rejects folders and files of another org', async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    await env.DB.prepare('INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, ?, ?)')
      .bind('folder_b', b.orgId, 'B', Date.now())
      .run();
    let res = await api(a, 'POST', '', { ...URL_CODE, folderId: 'folder_b' });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty('folderId');

    res = await api(a, 'POST', '', {
      name: 'Brochure',
      type: 'pdf',
      mode: 'dynamic',
      content: { fileKey: `o/${b.orgId}/abc.pdf`, fileName: 'b.pdf' },
    });
    expect(res.status).toBe(400);
    const own = await api(a, 'POST', '', {
      name: 'Brochure',
      type: 'pdf',
      mode: 'dynamic',
      content: { fileKey: `o/${a.orgId}/abc.pdf`, fileName: 'a.pdf' },
    });
    expect(own.status).toBe(201);

    res = await api(a, 'POST', '', { ...URL_CODE, design: { logo: { key: `o/${b.orgId}/logo.png` } } });
    expect(res.status).toBe(400);
    res = await api(a, 'POST', '', { ...URL_CODE, design: { logo: { url: 'blob:http://localhost/123' } } });
    expect(res.status).toBe(400);
    const logo = await create(a, { ...URL_CODE, design: { logo: { key: `o/${a.orgId}/logo.png` } } });
    expect(logo.design.ecc).toBe('H');
  });

  it('checks every destination URL against the blocklist', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('evil.example', 'phishing', Date.now())
      .run();
    let res = await api(pro, 'POST', '', { ...URL_CODE, content: { url: 'https://login.evil.example/x' } });
    expect(res.status).toBe(400);
    let err = await errorOf(res);
    expect(err.code).toBe('unsafe_url');
    expect(err.fields).toHaveProperty(['content.url']);

    res = await api(pro, 'POST', '', {
      name: 'Links',
      type: 'links',
      mode: 'dynamic',
      content: {
        title: 'Us',
        links: [
          { label: 'Mail', url: 'mailto:hi@example.com' },
          { label: 'Bad', url: 'https://evil.example' },
        ],
      },
    });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty(['content.links.1.url']);

    res = await api(pro, 'POST', '', {
      name: 'Social',
      type: 'social',
      mode: 'dynamic',
      content: { title: 'Us', profiles: [{ network: 'website', url: 'https://www.evil.example' }] },
    });
    expect((await errorOf(res)).fields).toHaveProperty(['content.profiles.0.url']);

    res = await api(pro, 'POST', '', {
      ...URL_CODE,
      rules: { geo: [{ countries: ['FR'], url: 'https://evil.example/fr' }] },
    });
    err = await errorOf(res);
    expect(err.code).toBe('unsafe_url');
    expect(err.fields).toHaveProperty(['rules.geo.0.url']);

    res = await api(pro, 'POST', '', {
      name: 'Coupon',
      type: 'coupon',
      mode: 'dynamic',
      content: { businessName: 'Cafe', headline: '10% off', buttonUrl: 'evil.example/deal' },
    });
    expect((await errorOf(res)).fields).toHaveProperty(['content.buttonUrl']);
    expect(await dbCount()).toBe(0);

    // link lists may use mailto:/tel:
    const links = await create(pro, {
      name: 'Links',
      type: 'links',
      mode: 'dynamic',
      content: {
        title: 'Us',
        links: [
          { label: 'Call', url: 'tel:+15550100' },
          { label: 'Web', url: 'https://good.example' },
        ],
      },
    });
    expect(links.type).toBe('links');
  });
});

async function dbCount(): Promise<number> {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM qr_codes').first<{ n: number }>())!.n;
}

describe('GET /api/codes (list) and org isolation', () => {
  it("never shows or touches another org's codes", async () => {
    const a = await loginAs(env, 'a@example.com');
    const b = await loginAs(env, 'b@example.com');
    const code = await create(a, URL_CODE);
    await env.DB.prepare(
      'INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES (?, ?, ?, 5, ?)',
    )
      .bind(newId(), code.id, a.orgId, Date.now())
      .run();

    expect((await api(b, 'GET', `/${code.id}`)).status).toBe(404);
    expect((await api(b, 'PATCH', `/${code.id}`, { name: 'Mine now' })).status).toBe(404);
    expect((await api(b, 'POST', `/${code.id}/duplicate`)).status).toBe(404);
    expect((await api(b, 'DELETE', `/${code.id}`)).status).toBe(404);
    expect((await api(b, 'POST', `/${code.id}/restore`)).status).toBe(404);
    expect((await api(b, 'GET', `/${code.id}/feedback`)).status).toBe(404);
    const list = (await (await api(b, 'GET', '')).json()) as ListCodesResponse;
    expect(list).toEqual({ items: [], total: 0 });
    expect((await dbRow(code.id))?.name).toBe('Spring menu');

    // a client-sent X-Org-Id without membership is refused
    const spoof = await call(env, 'GET', '/api/codes', { cookie: b.cookie, orgId: a.orgId });
    expect(spoof.status).toBe(403);
  });

  it('filters, searches, sorts and paginates', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const folder = newId();
    await env.DB.prepare('INSERT INTO folders (id, org_id, name, created_at) VALUES (?, ?, ?, ?)')
      .bind(folder, auth.orgId, 'Menus', Date.now())
      .run();
    const menu = await create(auth, { ...URL_CODE, name: 'Alpha menu', folderId: folder, tags: ['Summer'] });
    const wifi = await create(auth, {
      name: 'Bravo wifi',
      type: 'wifi',
      mode: 'static',
      content: { ssid: 'GuestNet', encryption: 'nopass' },
    });
    const phone = await create(auth, {
      name: 'Charlie phone',
      type: 'phone',
      mode: 'dynamic',
      content: { number: '+1 555 0100' },
    });
    await env.DB.prepare('UPDATE qr_codes SET scan_count = 42, status = ? WHERE id = ?')
      .bind('paused', phone.id)
      .run();
    const trashed = await create(auth, { ...URL_CODE, name: 'Delta old' });
    await api(auth, 'DELETE', `/${trashed.id}`);

    const list = async (query: Record<string, string | number>) => {
      const res = await api(auth, 'GET', '', undefined, query);
      expect(res.status).toBe(200);
      return (await res.json()) as ListCodesResponse;
    };
    const names = (r: ListCodesResponse) => r.items.map((i) => i.name);

    expect((await list({})).total).toBe(3);
    expect(names(await list({ sort: 'name' }))).toEqual(['Alpha menu', 'Bravo wifi', 'Charlie phone']);
    expect(names(await list({ sort: 'scans' }))[0]).toBe('Charlie phone');
    expect(names(await list({ q: 'bravo' }))).toEqual(['Bravo wifi']);
    expect(names(await list({ q: menu.slug! }))).toEqual(['Alpha menu']);
    expect(names(await list({ q: 'example.com/menu' }))).toEqual(['Alpha menu']);
    expect(names(await list({ q: 'guestnet' }))).toEqual(['Bravo wifi']);
    // JSON keys are not searchable ("url" is a key of every URL code's content)
    expect(names(await list({ q: 'url' }))).toEqual([]);
    expect(names(await list({ q: '100%' }))).toEqual([]);
    expect(names(await list({ type: 'wifi' }))).toEqual(['Bravo wifi']);
    expect(names(await list({ mode: 'static' }))).toEqual(['Bravo wifi']);
    expect(names(await list({ status: 'paused' }))).toEqual(['Charlie phone']);
    expect(names(await list({ folderId: folder }))).toEqual(['Alpha menu']);
    expect(names(await list({ folderId: 'none', sort: 'name' }))).toEqual(['Bravo wifi', 'Charlie phone']);
    expect(names(await list({ tag: 'summer' }))).toEqual(['Alpha menu']);
    expect(names(await list({ trash: 1 }))).toEqual(['Delta old']);

    const page = await list({ sort: 'name', page: 2, pageSize: 2 });
    expect(page.total).toBe(3);
    expect(names(page)).toEqual(['Charlie phone']);

    const summary = (await list({ q: 'Alpha' })).items[0] as CodeSummary & Record<string, unknown>;
    expect(summary.destination).toBe('https://example.com/menu');
    expect(summary).not.toHaveProperty('content');
    expect(summary).not.toHaveProperty('rules');
    expect(summary).not.toHaveProperty('pixels');
    expect(summary.design).toBeTruthy();
    expect(wifi.qrPayload).toContain('WIFI:');

    expect((await api(auth, 'GET', '', undefined, { sort: 'bogus' })).status).toBe(400);
    expect((await api(auth, 'GET', '', undefined, { pageSize: 1000 })).status).toBe(400);
  });

  it('viewers can read', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    const code = await create(owner, URL_CODE);
    expect((await api(viewer, 'GET', '')).status).toBe(200);
    expect((await api(viewer, 'GET', `/${code.id}`)).status).toBe(200);
    expect((await api(viewer, 'GET', `/${code.id}/feedback`)).status).toBe(200);
  });
});

describe('PATCH /api/codes/:id', () => {
  it('updates fields, validates content against the stored type and keeps type/mode', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, URL_CODE);
    cache.invalidations.length = 0;

    let res = await api(auth, 'PATCH', `/${code.id}`, {
      name: 'Summer menu',
      content: { url: 'https://example.com/summer' },
      tags: ['summer'],
      design: { fg: '#112233' },
    });
    expect(res.status).toBe(200);
    const updated = (await res.json()) as Code;
    expect(updated).toMatchObject({
      name: 'Summer menu',
      content: { url: 'https://example.com/summer' },
      tags: ['summer'],
    });
    expect(updated.design.fg).toBe('#112233');
    expect(updated.slug).toBe(code.slug);
    expect(updated.updatedAt).toBeGreaterThanOrEqual(code.updatedAt);
    expect(cache.invalidations).toContainEqual({ slug: code.slug, domainHostname: null });

    res = await api(auth, 'PATCH', `/${code.id}`, { content: { ssid: 'Nope' } });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).fields).toHaveProperty(['content.url']);

    res = await api(auth, 'PATCH', `/${code.id}`, { type: 'text' });
    expect(res.status).toBe(400);
    res = await api(auth, 'PATCH', `/${code.id}`, { mode: 'static' });
    expect(res.status).toBe(400);
    // echoing the same type/mode is fine
    expect(
      (await api(auth, 'PATCH', `/${code.id}`, { type: 'url', mode: 'dynamic', name: 'Same' })).status,
    ).toBe(200);
  });

  it('merges rules, sets and clears the password', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, URL_CODE);
    let res = await api(auth, 'PATCH', `/${code.id}`, { rules: { password: 'letmein', scanLimit: 5 } });
    expect(((await res.json()) as Code).rules).toMatchObject({ hasPassword: true, scanLimit: 5 });
    const firstHash = JSON.parse((await dbRow(code.id))!.rules).passwordHash as string;

    res = await api(auth, 'PATCH', `/${code.id}`, { rules: { expiresAt: Date.now() + 86_400_000 } });
    const kept = (await res.json()) as Code;
    expect(kept.rules).toMatchObject({ hasPassword: true, scanLimit: 5 });
    expect(JSON.parse((await dbRow(code.id))!.rules).passwordHash).toBe(firstHash);

    res = await api(auth, 'PATCH', `/${code.id}`, { rules: { password: null, scanLimit: null } });
    const cleared = (await res.json()) as Code;
    expect(cleared.rules.hasPassword).toBe(false);
    expect(cleared.rules.scanLimit).toBeNull();
    expect(JSON.parse((await dbRow(code.id))!.rules).passwordHash).toBeNull();
  });

  it('lets a downgraded org resend unchanged rules but not add new ones', async () => {
    const auth = await loginAs(env, 'down@example.com', { plan: 'starter' });
    const expiresAt = Date.now() + 10 * 86_400_000;
    const row = await insertCode(env, { orgId: auth.orgId, rules: { expiresAt } });
    let res = await api(auth, 'PATCH', `/${row.id}`, { name: 'Still fine', rules: { expiresAt } });
    expect(res.status).toBe(200);
    res = await api(auth, 'PATCH', `/${row.id}`, { rules: { expiresAt: expiresAt + 1000 } });
    expect(res.status).toBe(402);
    expect((await errorOf(res)).limit).toBe('passwordExpiry');
    // removing a rule never needs a feature
    res = await api(auth, 'PATCH', `/${row.id}`, { rules: { expiresAt: null } });
    expect(res.status).toBe(200);
  });

  it('pauses and resumes; blocked codes cannot be resumed by users', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const editor = await loginAs(env, 'editor@example.com', { orgId: owner.orgId, role: 'editor' });
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    const code = await create(owner, URL_CODE);
    cache.invalidations.length = 0;

    let res = await api(editor, 'PATCH', `/${code.id}`, { status: 'paused' });
    expect(((await res.json()) as Code).status).toBe('paused');
    expect(cache.invalidations).toHaveLength(1);
    expect((await api(viewer, 'PATCH', `/${code.id}`, { status: 'active' })).status).toBe(403);

    await env.DB.prepare("UPDATE qr_codes SET status = 'blocked', blocked_reason = 'phishing' WHERE id = ?")
      .bind(code.id)
      .run();
    res = await api(owner, 'PATCH', `/${code.id}`, { status: 'active' });
    expect(res.status).toBe(403);
    expect((await dbRow(code.id))?.status).toBe('blocked');
    // other edits are still possible
    res = await api(owner, 'PATCH', `/${code.id}`, { name: 'Fixed' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Code).blockedReason).toBe('phishing');
    // the API never lets users set "blocked"
    expect((await api(owner, 'PATCH', `/${code.id}`, { status: 'blocked' })).status).toBe(400);
  });

  it('changes custom slugs on Professional and invalidates both links', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const a = await create(pro, { ...URL_CODE, slug: 'first-slug' });
    await create(pro, { ...URL_CODE, slug: 'taken-slug' });
    cache.invalidations.length = 0;

    expect((await api(pro, 'PATCH', `/${a.id}`, { slug: 'taken-slug' })).status).toBe(409);
    expect((await api(pro, 'PATCH', `/${a.id}`, { slug: 'admin' })).status).toBe(400);
    const res = await api(pro, 'PATCH', `/${a.id}`, { slug: 'new-slug' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Code).shortUrl).toBe('http://localhost:8787/new-slug');
    expect(cache.invalidations.map((i) => i.slug)).toEqual(['first-slug', 'first-slug', 'new-slug']);
    // setting the same slug again is a no-op
    expect((await api(pro, 'PATCH', `/${a.id}`, { slug: 'new-slug' })).status).toBe(200);

    const trial = await loginAs(env, 'trial@example.com');
    const t = await create(trial, URL_CODE);
    expect((await errorOf(await api(trial, 'PATCH', `/${t.id}`, { slug: 'my-link' }))).limit).toBe(
      'customSlug',
    );
  });

  it('refuses edits of trashed codes and unknown ids', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, URL_CODE);
    await api(auth, 'DELETE', `/${code.id}`);
    expect((await api(auth, 'PATCH', `/${code.id}`, { name: 'x' })).status).toBe(409);
    expect((await api(auth, 'PATCH', '/does-not-exist', { name: 'x' })).status).toBe(404);
  });

  it('re-checks destination safety on content changes', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, URL_CODE);
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('bad.example', 'malware', Date.now())
      .run();
    const res = await api(auth, 'PATCH', `/${code.id}`, { content: { url: 'https://bad.example' } });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('unsafe_url');
  });
});

describe('trash, restore and permanent delete', () => {
  it('trashed codes are not counted; restoring over the limit is refused', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const one = await create(auth, URL_CODE);
    await create(auth, URL_CODE);
    let res = await api(auth, 'POST', '', URL_CODE);
    expect(res.status).toBe(402);
    expect(await errorOf(res)).toMatchObject({ code: 'plan_limit', limit: 'dynamicCodes' });

    cache.invalidations.length = 0;
    expect((await api(auth, 'DELETE', `/${one.id}`)).status).toBe(200);
    expect(cache.invalidations).toContainEqual({ slug: one.slug, domainHostname: null });
    const trashedRow = await dbRow(one.id);
    expect(trashedRow?.deleted_at).toBeTypeOf('number');
    // idempotent
    expect((await api(auth, 'DELETE', `/${one.id}`)).status).toBe(200);

    const third = await create(auth, URL_CODE);
    expect(third.id).toBeTruthy();
    res = await api(auth, 'POST', `/${one.id}/restore`);
    expect(res.status).toBe(402);
    expect((await errorOf(res)).limit).toBe('dynamicCodes');
    expect((await dbRow(one.id))?.deleted_at).not.toBeNull();

    await api(auth, 'DELETE', `/${third.id}`);
    res = await api(auth, 'POST', `/${one.id}/restore`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Code).deletedAt).toBeNull();
  });

  it('permanent delete requires the trash and cleans up rows and unused files', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const keep = `o/${auth.orgId}/shared.jpg`;
    const drop = `o/${auth.orgId}/only.jpg`;
    const logo = `o/${auth.orgId}/logo.png`;
    for (const k of [keep, drop, logo]) await env.FILES.put(k, new Uint8Array([1, 2, 3]));

    const gallery = await create(auth, {
      name: 'Gallery',
      type: 'images',
      mode: 'dynamic',
      content: { title: 'Photos', imageKeys: [keep, drop] },
      design: { logo: { key: logo } },
    });
    await create(auth, {
      name: 'Other',
      type: 'images',
      mode: 'dynamic',
      content: { title: 'x', imageKeys: [keep] },
    });
    await env.DB.prepare(
      'INSERT INTO feedback (id, code_id, org_id, rating, created_at) VALUES (?, ?, ?, 4, ?)',
    )
      .bind(newId(), gallery.id, auth.orgId, Date.now())
      .run();
    await env.DB.prepare('INSERT INTO scans (code_id, org_id, ts) VALUES (?, ?, ?)')
      .bind(gallery.id, auth.orgId, Date.now())
      .run();

    let res = await api(auth, 'DELETE', `/${gallery.id}`, undefined, { permanent: 1 });
    expect(res.status).toBe(409);

    await api(auth, 'DELETE', `/${gallery.id}`);
    res = await api(auth, 'DELETE', `/${gallery.id}`, undefined, { permanent: 1 });
    expect(res.status).toBe(200);
    expect(await dbRow(gallery.id)).toBeNull();
    const counts = await env.DB.prepare(
      'SELECT (SELECT COUNT(*) FROM feedback WHERE code_id = ?1) AS f, (SELECT COUNT(*) FROM scans WHERE code_id = ?1) AS s',
    )
      .bind(gallery.id)
      .first<{ f: number; s: number }>();
    expect(counts).toEqual({ f: 0, s: 0 });
    expect(await env.FILES.head(drop)).toBeNull();
    expect(await env.FILES.head(logo)).toBeNull();
    expect(await env.FILES.head(keep)).not.toBeNull();
    expect((await api(auth, 'GET', `/${gallery.id}`)).status).toBe(404);
  });

  it('viewers cannot trash or restore', async () => {
    const owner = await loginAs(env, 'owner@example.com');
    const viewer = await loginAs(env, 'viewer@example.com', { orgId: owner.orgId, role: 'viewer' });
    const code = await create(owner, URL_CODE);
    expect((await api(viewer, 'DELETE', `/${code.id}`)).status).toBe(403);
    await api(owner, 'DELETE', `/${code.id}`);
    expect((await api(viewer, 'POST', `/${code.id}/restore`)).status).toBe(403);
    expect((await api(viewer, 'DELETE', `/${code.id}`, undefined, { permanent: 1 })).status).toBe(403);
  });
});

describe('POST /api/codes/:id/duplicate', () => {
  it('copies content, design and rules with a new slug and a fresh scan count', async () => {
    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const src = await create(pro, {
      ...URL_CODE,
      slug: 'custom-one',
      tags: ['a'],
      utm: { source: 'flyer' },
      rules: { password: 'pw1234' },
    });
    await env.DB.prepare('UPDATE qr_codes SET scan_count = 9 WHERE id = ?').bind(src.id).run();
    const res = await api(pro, 'POST', `/${src.id}/duplicate`);
    expect(res.status).toBe(201);
    const copy = (await res.json()) as Code;
    expect(copy.id).not.toBe(src.id);
    expect(copy.name).toBe('Copy of Spring menu');
    expect(copy.slug).not.toBe('custom-one');
    expect(copy.slug).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(copy.scanCount).toBe(0);
    expect(copy.content).toEqual(src.content);
    expect(copy.tags).toEqual(['a']);
    expect(copy.utm).toEqual({ source: 'flyer' });
    expect(copy.rules.hasPassword).toBe(true);
    expect((await dbRow(copy.id))?.created_by).toBe(pro.userId);

    const named = await api(pro, 'POST', `/${src.id}/duplicate`, { name: 'Table 2' });
    expect(((await named.json()) as Code).name).toBe('Table 2');
  });

  it('checks the plan limit and refuses blocked codes', async () => {
    const auth = await loginAs(env, 'starter@example.com', { plan: 'starter' });
    const a = await create(auth, URL_CODE);
    expect((await api(auth, 'POST', `/${a.id}/duplicate`)).status).toBe(201);
    const res = await api(auth, 'POST', `/${a.id}/duplicate`);
    expect(res.status).toBe(402);
    expect((await errorOf(res)).limit).toBe('dynamicCodes');

    const pro = await loginAs(env, 'pro@example.com', { plan: 'professional' });
    const blocked = await insertCode(env, { orgId: pro.orgId, status: 'blocked' });
    expect((await api(pro, 'POST', `/${blocked.id}/duplicate`)).status).toBe(403);
  });
});

describe('GET /api/codes/:id/feedback', () => {
  it('lists feedback newest first with the average rating', async () => {
    const auth = await loginAs(env, 'ann@example.com');
    const code = await create(auth, {
      name: 'Visit',
      type: 'feedback',
      mode: 'dynamic',
      content: { businessName: 'Cafe', question: 'How was it?' },
    });
    let res = await api(auth, 'GET', `/${code.id}/feedback`);
    expect(await res.json()).toEqual({ items: [], total: 0, average: null });

    const base = Date.now();
    const ratings = [5, 4, 2];
    for (const [i, rating] of ratings.entries()) {
      await env.DB.prepare(
        'INSERT INTO feedback (id, code_id, org_id, rating, comment, email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
        .bind(
          `fb${i}`,
          code.id,
          auth.orgId,
          rating,
          `comment ${i}`,
          i === 0 ? 'guest@example.com' : null,
          base + i,
        )
        .run();
    }
    res = await api(auth, 'GET', `/${code.id}/feedback`, undefined, { pageSize: 2 });
    const body = (await res.json()) as FeedbackListResponse;
    expect(body.total).toBe(3);
    expect(body.average).toBe(3.67);
    expect(body.items.map((f) => f.rating)).toEqual([2, 4]);
    expect(body.items[0]).toEqual({
      id: 'fb2',
      rating: 2,
      comment: 'comment 2',
      email: null,
      createdAt: base + 2,
    });
    const page2 = (await (
      await api(auth, 'GET', `/${code.id}/feedback`, undefined, { pageSize: 2, page: 2 })
    ).json()) as FeedbackListResponse;
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].email).toBe('guest@example.com');
  });
});
