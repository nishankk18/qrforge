/**
 * Trust & safety / storage hardening (review findings SEC-1, SEC-6, COST-7, COST-10, LANDING-07, BUNDLE-05):
 * canonical destination hosts and the widened blocked-domain sweep, quarantine of a blocked code's uploads,
 * the per-org reference check, attachment downloads and edge caching on /f/, and the bundle-size guards.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { findReferencedKeys, PER_KEY_CHECK_MAX } from '../src/lib/storage';
import { quarantineKeyOf } from '../src/lib/quarantine';
import { attachmentDisposition } from '../src/routes/files';
import { call, createTestEnv, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

// ───────────────────────── SEC-1 ─────────────────────────

describe('destination hosts (SEC-1)', () => {
  it('codes are stored with the canonical host, so obfuscated hosts are caught by the blocklist on save', async () => {
    const { cookie } = await loginAs(env, 'phisher@example.com', { plan: 'professional' });
    const res = await call(env, 'POST', '/api/codes', {
      cookie,
      json: { name: 'x', type: 'url', mode: 'dynamic', content: { url: 'https://%65vil.com/Login?x=%41' } },
    });
    expect(res.status).toBe(201);
    const code = (await res.json()) as { content: { url: string } };
    expect(code.content.url).toBe('https://evil.com/Login?x=%41'); // host decoded, the rest untouched

    await env.DB.prepare('INSERT INTO blocked_domains (hostname, created_at) VALUES (?, ?)').bind('evil.com', 1).run();
    const blocked = await call(env, 'POST', '/api/codes', {
      cookie,
      json: { name: 'y', type: 'url', mode: 'dynamic', content: { url: 'https://ＥＶＩＬ.com/x' } },
    });
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toMatchObject({ error: { code: 'unsafe_url' } });
  });

  it('the retroactive sweep also blocks rows whose host is percent-encoded or non-ASCII', async () => {
    const admin = await loginAs(env, 'admin@example.com');
    const { orgId } = await loginAs(env, 'old@example.com', { plan: 'advanced' });
    const legacy = [
      'https://%65vil.com/login',
      'https://evil%2Ecom/x',
      'https://ｅｖｉｌ.com/login',
      'https://evil。com/x',
      'https://EVIL.com/plain',
    ];
    for (const url of legacy) await insertCode(env, { orgId, content: { url } });
    await insertCode(env, { orgId, content: { url: 'https://example.com/%65' } });
    // a rule URL written the same way
    await insertCode(env, { orgId, rules: { geo: [{ countries: ['DE'], url: 'https://%65vil.com/de' }] } });
    const res = await call(env, 'POST', '/api/admin/blocked-domains', {
      cookie: admin.cookie,
      json: { hostname: 'evil.com', reason: 'phishing' },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ blockedCodes: legacy.length + 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM qr_codes WHERE status = 'active'").first('n')).toBe(1);
  });
});

// ───────────────────────── SEC-6 ─────────────────────────

describe('uploads of blocked codes (SEC-6)', () => {
  it('blocking quarantines files only that code uses; /f/ stops serving them; unblocking restores them', async () => {
    const admin = await loginAs(env, 'admin@example.com');
    const { orgId } = await loginAs(env, 'abuser@example.com', { plan: 'advanced' });
    const pdf = `o/${orgId}/malware1.pdf`;
    const logo = `o/${orgId}/logo0001.png`;
    await env.FILES.put(pdf, PNG, { httpMetadata: { contentType: 'application/pdf' } });
    await env.FILES.put(logo, PNG, { httpMetadata: { contentType: 'image/png' } });
    const bad = await insertCode(env, {
      orgId,
      type: 'pdf',
      content: { fileKey: pdf, fileName: 'invoice.pdf' },
      design: { logo: { key: logo, size: 0.2, excavate: true } },
    });
    // The logo is also used by a legitimate code of the same workspace.
    await insertCode(env, { orgId, design: { logo: { key: logo, size: 0.2, excavate: true } } });
    expect((await call(env, 'GET', `/f/${pdf}`)).status).toBe(200);

    const block = await call(env, 'POST', `/api/admin/codes/${bad.id}/block`, {
      cookie: admin.cookie,
      json: { reason: 'malware' },
    });
    expect(block.status).toBe(200);
    expect(await env.FILES.head(pdf)).toBeNull();
    expect(await env.FILES.head(quarantineKeyOf(pdf)!)).not.toBeNull();
    expect(await env.FILES.head(logo)).not.toBeNull(); // still used by a live code
    expect((await call(env, 'GET', `/f/${pdf}`)).status).toBe(404);
    expect((await call(env, 'GET', `/f/${quarantineKeyOf(pdf)}`)).status).toBe(404);

    const unblock = await call(env, 'POST', `/api/admin/codes/${bad.id}/unblock`, { cookie: admin.cookie });
    expect(unblock.status).toBe(200);
    expect(await env.FILES.head(pdf)).not.toBeNull();
    expect((await call(env, 'GET', `/f/${pdf}`)).status).toBe(200);
  });

  it('staff can take any single upload offline by link and restore it', async () => {
    const admin = await loginAs(env, 'admin@example.com');
    const key = 'o/org123/abcdef12.mp4';
    await env.FILES.put(key, PNG);
    const res = await call(env, 'POST', '/api/admin/files/quarantine', {
      cookie: admin.cookie,
      json: { key: `https://api.qrforge.example/f/${key}?dl=x.mp4` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ key, moved: true });
    expect(await env.FILES.head(key)).toBeNull();
    const again = await call(env, 'POST', '/api/admin/files/quarantine', { cookie: admin.cookie, json: { key } });
    expect(await again.json()).toEqual({ key, moved: false });
    const restore = await call(env, 'POST', '/api/admin/files/restore', { cookie: admin.cookie, json: { key } });
    expect(await restore.json()).toEqual({ key, moved: true });
    expect(await env.FILES.head(key)).not.toBeNull();
    const bad = await call(env, 'POST', '/api/admin/files/quarantine', { cookie: admin.cookie, json: { key: '../etc' } });
    expect(bad.status).toBe(400);
    const { cookie } = await loginAs(env, 'user@example.com');
    expect((await call(env, 'POST', '/api/admin/files/quarantine', { cookie, json: { key } })).status).toBe(403);
  });
});

// ───────────────────────── COST-7 ─────────────────────────

describe('reference check (COST-7)', () => {
  it('many candidate keys of one org are checked in one pass, with the same answers as per-key checks', async () => {
    const { orgId } = await loginAs(env, 'refs@example.com', { plan: 'professional' });
    const k = (n: string) => `o/${orgId}/${n}`;
    await insertCode(env, { orgId, type: 'pdf', content: { fileKey: k('doc.pdf'), fileName: 'd.pdf' } });
    await insertCode(env, { orgId, design: { logo: { key: k('logo.png'), size: 0.2, excavate: true } } });
    await insertCode(env, {
      orgId,
      type: 'links',
      content: { title: 't', links: [{ label: 'x', url: `https://api.qrforge.example/f/${k('linked.png')}` }] },
    });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO design_templates (id, org_id, name, design, created_at) VALUES ('t1', ?, 'T', ?, 0)`).bind(
        orgId,
        JSON.stringify({ logo: { key: k('template.png') } }),
      ),
      env.DB.prepare('UPDATE orgs SET brand_design = ? WHERE id = ?').bind(JSON.stringify({ logo: { key: k('brand.png') } }), orgId),
      // avatar_url is never one of our keys: it must not count
      env.DB.prepare("UPDATE users SET avatar_url = ? WHERE email = 'refs@example.com'").bind(`https://x/f/${k('avatar.png')}`),
    ]);
    const used = ['doc.pdf', 'logo.png', 'linked.png', 'template.png', 'brand.png'].map(k);
    const unused = Array.from({ length: PER_KEY_CHECK_MAX + 5 }, (_, i) => k(`orphan${i}.png`)).concat(k('avatar.png'));
    const entries = [...used, ...unused].map((key) => ({ orgId, key }));
    const pass = await findReferencedKeys(env.DB, entries);
    expect([...pass].sort()).toEqual([...used].sort());
    // same result through the per-key path (few keys)
    const few = await findReferencedKeys(env.DB, [...used.slice(0, 3), ...unused.slice(0, 3)].map((key) => ({ orgId, key })));
    expect([...few].sort()).toEqual(used.slice(0, 3).sort());
  });
});

// ───────────────────────── /f/ downloads and caching (LANDING-07, COST-10) ─────────────────────────

describe('/f/ downloads', () => {
  it('?dl=<name> answers as an attachment with a safe file name', async () => {
    await loginAs(env, 'files@example.com', { orgId: 'org123' }); // files are served for workspaces with a plan
    const key = 'o/org123/brochure.pdf';
    await env.FILES.put(key, PNG, { httpMetadata: { contentType: 'application/pdf', contentDisposition: 'inline' } });
    const res = await call(env, 'GET', `/f/${key}`, { query: { dl: 'Menü "Spring"/2026.pdf' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toBe(
      `attachment; filename="Men_ _Spring_2026.pdf"; filename*=UTF-8''Men%C3%BC%20_Spring_2026.pdf`,
    );
    const inline = await call(env, 'GET', `/f/${key}`);
    expect(inline.headers.get('Content-Disposition')).toBe('inline');
    expect(attachmentDisposition('')).toBeNull();
    expect(attachmentDisposition("it's (1).pdf")).toBe(`attachment; filename="it's (1).pdf"; filename*=UTF-8''it%27s%20%281%29.pdf`);
  });

  it('plain GETs are kept in the colo cache (no second R2 read)', async () => {
    await loginAs(env, 'files@example.com', { orgId: 'org123' });
    const key = 'o/org123/cached01.png';
    await env.FILES.put(key, PNG, { httpMetadata: { contentType: 'image/png' } });
    // Count R2 reads through a wrapper (the Miniflare bucket is a remote proxy: vi.spyOn on it sees nothing).
    const reads: string[] = [];
    const real = env.FILES;
    const counted = {
      get: (k: string, o?: R2GetOptions) => (reads.push(k), real.get(k, o)),
      head: (k: string) => (reads.push(k), real.head(k)),
    } as unknown as R2Bucket;
    const countedEnv = { ...env, FILES: counted };
    const first = await call(countedEnv, 'GET', `/f/${key}`);
    expect(first.status).toBe(200);
    await first.arrayBuffer();
    await first.flush();
    expect(reads).toEqual([key]);
    const second = await call(countedEnv, 'GET', `/f/${key}`);
    expect(second.status).toBe(200);
    expect(second.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(PNG);
    expect(reads).toEqual([key]); // served from the colo cache (after the workspace's plan check)
  });
});

// ───────────────────────── BUNDLE-05 ─────────────────────────

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('bundle size guards (BUNDLE-05)', () => {
  const roots = [join(__dirname, '../src'), join(__dirname, '../../../packages/shared/src')];

  it("zod is imported as a namespace (\"import * as z\"), so esbuild can drop its locales and JSON-schema code", () => {
    const offenders = roots.flatMap(sources).filter((f) => /import\s*\{[^}]*\bz\b[^}]*\}\s*from\s*['"]zod['"]/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('Sentry is only loaded lazily (never a static import on the request path)', () => {
    const offenders = sources(roots[0]).filter((f) =>
      /^import\s[^;]*from\s*['"]@sentry\/cloudflare['"]/m.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
