import type { Domain, DomainsResponse } from '@qrforge/shared/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { expireUnverifiedDomains, PENDING_DOMAIN_TTL_DAYS } from '../src/cron';
import { mapCustomHostnameStatus, verificationRecords, type CfCustomHostname } from '../src/lib/cloudflare';
import type { DomainRow } from '../src/lib/db';
import { DAY } from '../src/lib/time';
import * as cache from '../src/scan/cache';
import { call, createTestEnv, insertCode, loginAs, resetDb, type TestEnv } from './helpers';

// Wrap the edge-cache helpers so we can assert invalidations (the real implementation still runs).
vi.mock('../src/scan/cache', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/scan/cache')>();
  return {
    ...mod,
    invalidateCodeCache: vi.fn(mod.invalidateCodeCache),
    invalidateOrgPlanCache: vi.fn(mod.invalidateOrgPlanCache),
  };
});

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});

// ───────────────────────── fetch mock (Cloudflare API + DNS-over-HTTPS only) ─────────────────────────

interface Captured {
  method: string;
  url: string;
  body: unknown;
  headers: Headers;
}
let captured: Captured[] = [];
let handler: (req: Captured) => Response | Promise<Response>;
const realFetch = globalThis.fetch;

function cfOk(result: unknown, status = 200): Response {
  return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
function cfFail(status: number, code: number, message: string): Response {
  return new Response(
    JSON.stringify({ success: false, errors: [{ code, message }], messages: [], result: null }),
    {
      status,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

function cfHostname(over: Partial<CfCustomHostname> = {}): CfCustomHostname {
  return {
    id: 'cfh_123',
    hostname: 'qr.acme.com',
    status: 'pending',
    ssl: {
      status: 'pending_validation',
      method: 'http',
      type: 'dv',
      validation_records: [{ txt_name: '_acme-challenge.qr.acme.com', txt_value: 'ssl-token' }],
    },
    ownership_verification: { type: 'txt', name: '_cf-custom-hostname.qr.acme.com', value: 'own-token' },
    ...over,
  };
}

beforeEach(async () => {
  await resetDb(env);
  captured = [];
  handler = () => {
    throw new Error('unexpected external call');
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://api.cloudflare.com/') || url.startsWith('https://cloudflare-dns.com/')) {
      const req: Captured = {
        method: init?.method ?? 'GET',
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        headers: new Headers(init?.headers),
      };
      captured.push(req);
      return handler(req);
    }
    return realFetch(input, init);
  });
  vi.mocked(cache.invalidateCodeCache).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete env.CF_API_TOKEN;
  delete env.CF_ZONE_ID;
});

function withCloudflare() {
  env.CF_API_TOKEN = 'cf-test-token';
  env.CF_ZONE_ID = 'zone123';
}

async function pro(email = 'pro@example.com', role: 'owner' | 'admin' | 'editor' | 'viewer' = 'owner') {
  return loginAs(env, email, { plan: 'professional', role });
}

async function getDomainRow(id: string) {
  return env.DB.prepare('SELECT * FROM domains WHERE id = ?').bind(id).first<DomainRow>();
}

/** DNS-over-HTTPS JSON answer. */
function doh(type: 'CNAME' | 'TXT', data: string[]): Response {
  const code = type === 'CNAME' ? 5 : 16;
  return Response.json({ Status: 0, Answer: data.map((d) => ({ type: code, data: d })) });
}

/** The ownership TXT value our API asked the customer to publish for this domain. */
async function ownershipValue(id: string): Promise<string> {
  return `qrforge-verify=${(await getDomainRow(id))!.verify_token}`;
}

const isTxtQuery = (req: { url: string }) => req.url.startsWith('https://cloudflare-dns.com/') && req.url.includes('type=TXT');

// ───────────────────────── pure helpers ─────────────────────────

describe('status mapping', () => {
  it('active only when hostname and certificate are active', () => {
    expect(mapCustomHostnameStatus('active', 'active')).toBe('active');
    expect(mapCustomHostnameStatus('active', 'pending_validation')).toBe('pending');
    expect(mapCustomHostnameStatus('pending', 'active')).toBe('pending');
    expect(mapCustomHostnameStatus('pending', 'initializing')).toBe('pending');
    expect(mapCustomHostnameStatus(undefined, undefined)).toBe('pending');
  });

  it('failed for blocked/moved hostnames and timed-out certificates', () => {
    expect(mapCustomHostnameStatus('blocked', 'active')).toBe('failed');
    expect(mapCustomHostnameStatus('moved', 'pending_validation')).toBe('failed');
    expect(mapCustomHostnameStatus('pending', 'validation_timed_out')).toBe('failed');
    expect(mapCustomHostnameStatus('active', 'expired')).toBe('failed');
  });

  it('verification records: routing CNAME + ownership TXT + certificate TXT (deduplicated)', () => {
    const recs = verificationRecords(env, 'qr.acme.com', cfHostname());
    expect(recs).toEqual([
      { type: 'CNAME', name: 'qr.acme.com', value: 'domains.qrforge.example', purpose: 'Routing' },
      {
        type: 'TXT',
        name: '_cf-custom-hostname.qr.acme.com',
        value: 'own-token',
        purpose: 'Ownership check',
      },
      {
        type: 'TXT',
        name: '_acme-challenge.qr.acme.com',
        value: 'ssl-token',
        purpose: 'Certificate validation',
      },
    ]);
    // Once the certificate is active, its validation record is no longer needed.
    const active = verificationRecords(
      env,
      'qr.acme.com',
      cfHostname({ status: 'active', ssl: { status: 'active', validation_records: [] } }),
    );
    expect(active.map((r) => r.purpose)).toEqual(['Routing', 'Ownership check']);
  });
});

// ───────────────────────── GET ─────────────────────────

describe('GET /api/domains', () => {
  it('lists the workspace domains with the CNAME target and plan limit (viewer+)', async () => {
    const owner = await pro();
    const viewer = await loginAs(env, 'view@example.com', { orgId: owner.orgId, role: 'viewer' });
    await call(env, 'POST', '/api/domains', {
      cookie: owner.cookie,
      orgId: owner.orgId,
      json: { hostname: 'qr.acme.com' },
    });
    const res = await call(env, 'GET', '/api/domains', { cookie: viewer.cookie, orgId: owner.orgId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as DomainsResponse;
    expect(body.total).toBe(1);
    expect(body.items[0].hostname).toBe('qr.acme.com');
    expect(body.cnameTarget).toBe('domains.qrforge.example');
    expect(body.limit).toBe(1);
  });

  it('401 without a session', async () => {
    expect((await call(env, 'GET', '/api/domains')).status).toBe(401);
  });

  it('does not leak other workspaces’ domains', async () => {
    const a = await pro('a@example.com');
    const b = await pro('b@example.com');
    await call(env, 'POST', '/api/domains', {
      cookie: a.cookie,
      orgId: a.orgId,
      json: { hostname: 'qr.a.com' },
    });
    const res = await call(env, 'GET', '/api/domains', { cookie: b.cookie, orgId: b.orgId });
    expect(((await res.json()) as DomainsResponse).items).toEqual([]);
  });
});

// ───────────────────────── POST: validation + limits ─────────────────────────

describe('POST /api/domains — validation & limits', () => {
  it('normalises pasted URLs and stores a pending domain with manual instructions (no Cloudflare API)', async () => {
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', {
      cookie,
      orgId,
      json: { hostname: '  HTTPS://QR.Acme.com/menu?x=1 ' },
    });
    expect(res.status).toBe(201);
    const d = (await res.json()) as Domain;
    expect(d.hostname).toBe('qr.acme.com');
    expect(d.status).toBe('pending');
    expect(d.verification).toEqual([
      { type: 'CNAME', name: 'qr.acme.com', value: 'domains.qrforge.example', purpose: 'Routing' },
      {
        type: 'TXT',
        name: '_qrforge-verify.qr.acme.com',
        value: expect.stringMatching(/^qrforge-verify=[A-Za-z0-9_-]{20,}$/),
        purpose: 'Ownership check',
      },
    ]);
    expect(d.ownershipVerified).toBe(false);
    expect(captured).toHaveLength(0);
    const row = await getDomainRow(d.id);
    expect(row).toMatchObject({ org_id: orgId, cf_custom_hostname_id: null, status: 'pending' });
  });

  it.each([
    ['1.2.3.4', 'IP address'],
    ['localhost', 'single label'],
    ['bad_host.com', 'underscore'],
    ['-bad.com', 'leading hyphen'],
    ['qrforge.example', 'our apex'],
    ['q.qrforge.example', 'our short host'],
    ['domains.qrforge.example', 'our CNAME target'],
    ['foo.workers.dev', 'workers.dev'],
    ['my.site.test', 'reserved TLD'],
    ['', 'empty'],
  ])('rejects %s (%s)', async (hostname) => {
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; fields?: Record<string, string> } };
    expect(body.error.code).toBe('validation');
    expect(body.error.fields?.hostname).toBeTruthy();
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM domains').first('n')).toBe(0);
  });

  it('rejects domains on the abuse block list', async () => {
    await env.DB.prepare('INSERT INTO blocked_domains (hostname, reason, created_at) VALUES (?, ?, ?)')
      .bind('evil.com', 'phishing', Date.now())
      .run();
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.evil.com' } });
    expect(res.status).toBe(400);
  });

  it('only Professional can add a custom domain', async () => {
    for (const plan of ['trial', 'starter', 'advanced'] as const) {
      const { cookie, orgId } = await loginAs(env, `${plan}@example.com`, { plan });
      const res = await call(env, 'POST', '/api/domains', {
        cookie,
        orgId,
        json: { hostname: 'qr.acme.com' },
      });
      expect(res.status).toBe(402);
      expect(await res.json()).toMatchObject({ error: { code: 'plan_limit', limit: 'customDomain' } });
    }
    const expired = await loginAs(env, 'gone@example.com', { plan: 'expired' });
    const res = await call(env, 'POST', '/api/domains', {
      cookie: expired.cookie,
      orgId: expired.orgId,
      json: { hostname: 'qr.acme.com' },
    });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: { code: 'plan_expired' } });
  });

  it('Professional gets exactly one domain', async () => {
    const { cookie, orgId } = await pro();
    const first = await call(env, 'POST', '/api/domains', {
      cookie,
      orgId,
      json: { hostname: 'qr.acme.com' },
    });
    expect(first.status).toBe(201);
    const second = await call(env, 'POST', '/api/domains', {
      cookie,
      orgId,
      json: { hostname: 'go.acme.com' },
    });
    expect(second.status).toBe(402);
    expect(await second.json()).toMatchObject({ error: { code: 'plan_limit', limit: 'customDomains' } });
  });

  it('needs the admin role', async () => {
    const owner = await pro();
    const editor = await loginAs(env, 'ed@example.com', { orgId: owner.orgId, role: 'editor' });
    const res = await call(env, 'POST', '/api/domains', {
      cookie: editor.cookie,
      orgId: owner.orgId,
      json: { hostname: 'qr.acme.com' },
    });
    expect(res.status).toBe(403);
    const admin = await loginAs(env, 'adm@example.com', { orgId: owner.orgId, role: 'admin' });
    const ok = await call(env, 'POST', '/api/domains', {
      cookie: admin.cookie,
      orgId: owner.orgId,
      json: { hostname: 'qr.acme.com' },
    });
    expect(ok.status).toBe(201);
  });

  it('409 when another workspace already uses the hostname', async () => {
    const a = await pro('a@example.com');
    const b = await pro('b@example.com');
    await call(env, 'POST', '/api/domains', {
      cookie: a.cookie,
      orgId: a.orgId,
      json: { hostname: 'qr.acme.com' },
    });
    const res = await call(env, 'POST', '/api/domains', {
      cookie: b.cookie,
      orgId: b.orgId,
      json: { hostname: 'QR.ACME.COM' },
    });
    expect(res.status).toBe(409);
  });
});

// ───────────────────────── POST with the Cloudflare API ─────────────────────────

describe('Cloudflare for SaaS', () => {
  it('creates a custom hostname and stores its id + verification records', async () => {
    withCloudflare();
    handler = () => cfOk(cfHostname(), 201);
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } });
    expect(res.status).toBe(201);
    expect(captured).toHaveLength(1);
    expect(captured[0].method).toBe('POST');
    expect(captured[0].url).toBe('https://api.cloudflare.com/client/v4/zones/zone123/custom_hostnames');
    expect(captured[0].headers.get('Authorization')).toBe('Bearer cf-test-token');
    expect(captured[0].body).toEqual({ hostname: 'qr.acme.com', ssl: { method: 'http', type: 'dv' } });

    const d = (await res.json()) as Domain;
    expect(d.status).toBe('pending');
    expect(d.verification?.map((r) => [r.type, r.name])).toEqual([
      ['CNAME', 'qr.acme.com'],
      ['TXT', '_qrforge-verify.qr.acme.com'],
      ['TXT', '_cf-custom-hostname.qr.acme.com'],
      ['TXT', '_acme-challenge.qr.acme.com'],
    ]);
    expect((await getDomainRow(d.id))?.cf_custom_hostname_id).toBe('cfh_123');
  });

  it('Cloudflare outage → 502 and nothing stored', async () => {
    withCloudflare();
    handler = () => cfFail(500, 10000, 'internal');
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } });
    expect(res.status).toBe(502);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM domains').first('n')).toBe(0);
  });

  it('hostname refused by Cloudflare → 400; bad API token → 502 (our problem, not the customer’s)', async () => {
    withCloudflare();
    const { cookie, orgId } = await pro();
    handler = () => cfFail(400, 1409, 'Invalid custom hostname.');
    let res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: 'validation', fields: { hostname: expect.any(String) } },
    });
    handler = () => cfFail(403, 10000, 'Authentication error');
    res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } });
    expect(res.status).toBe(502);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM domains').first('n')).toBe(0);
  });

  it('duplicate hostname on Cloudflare (1406) → 409', async () => {
    withCloudflare();
    handler = () => cfFail(409, 1406, 'Duplicate custom hostname found.');
    const { cookie, orgId } = await pro();
    const res = await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } });
    expect(res.status).toBe(409);
  });

  it.each([
    ['active', 'active', 'active'],
    ['pending', 'pending_validation', 'pending'],
    ['active', 'pending_deployment', 'pending'],
    ['blocked', 'pending_validation', 'failed'],
    ['pending', 'validation_timed_out', 'failed'],
  ] as const)('verify: hostname %s + ssl %s → %s', async (hostnameStatus, sslStatus, expected) => {
    withCloudflare();
    let txt: string[] = [];
    handler = (req) =>
      isTxtQuery(req)
        ? doh('TXT', txt)
        : req.method === 'POST'
          ? cfOk(cfHostname(), 201)
          : cfOk(cfHostname({ status: hostnameStatus, ssl: { status: sslStatus, validation_records: [] } }));
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    txt = [`"${await ownershipValue(created.id)}"`];
    const res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(res.status).toBe(200);
    expect(captured[1]).toMatchObject({
      method: 'GET',
      url: 'https://api.cloudflare.com/client/v4/zones/zone123/custom_hostnames/cfh_123',
    });
    const d = (await res.json()) as Domain;
    expect(d.status).toBe(expected);
    expect((await getDomainRow(d.id))?.status).toBe(expected);
  });

  it('verify creates the Cloudflare hostname for domains added before the API was configured', async () => {
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    withCloudflare();
    handler = () => cfOk(cfHostname(), 201);
    const res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(res.status).toBe(200);
    expect(captured[0].method).toBe('POST');
    expect((await getDomainRow(created.id))?.cf_custom_hostname_id).toBe('cfh_123');
  });

  it('verify: hostname gone on Cloudflare → failed', async () => {
    withCloudflare();
    handler = (req) => (req.method === 'POST' ? cfOk(cfHostname(), 201) : cfFail(404, 1436, 'not found'));
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    const res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(((await res.json()) as Domain).status).toBe('failed');
  });

  it('delete removes the Cloudflare hostname, detaches codes and clears their caches', async () => {
    withCloudflare();
    handler = (req) => (req.method === 'POST' ? cfOk(cfHostname(), 201) : cfOk({ id: 'cfh_123' }));
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    const code = await insertCode(env, { orgId, domainId: created.id, slug: 'menu1' });

    const res = await call(env, 'DELETE', `/api/domains/${created.id}`, { cookie, orgId });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(captured[1]).toMatchObject({
      method: 'DELETE',
      url: 'https://api.cloudflare.com/client/v4/zones/zone123/custom_hostnames/cfh_123',
    });
    expect(await getDomainRow(created.id)).toBeNull();
    const after = await env.DB.prepare('SELECT domain_id FROM qr_codes WHERE id = ?').bind(code.id).first();
    expect(after).toEqual({ domain_id: null });
    expect(cache.invalidateCodeCache).toHaveBeenCalledWith(env, {
      slug: 'menu1',
      domainHostname: 'qr.acme.com',
    });
  });

  it('delete tolerates a hostname already gone on Cloudflare, but keeps the row on outages', async () => {
    withCloudflare();
    let deleteResponse = () => cfFail(500, 10000, 'boom');
    handler = (req) => (req.method === 'POST' ? cfOk(cfHostname(), 201) : deleteResponse());
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;

    const failed = await call(env, 'DELETE', `/api/domains/${created.id}`, { cookie, orgId });
    expect(failed.status).toBe(502);
    expect(await getDomainRow(created.id)).not.toBeNull();

    deleteResponse = () => cfFail(404, 1436, 'not found');
    const ok = await call(env, 'DELETE', `/api/domains/${created.id}`, { cookie, orgId });
    expect(ok.status).toBe(200);
    expect(await getDomainRow(created.id)).toBeNull();
  });
});

// ───────────────────────── manual mode verify + scoping ─────────────────────────

describe('manual mode (no Cloudflare API)', () => {
  it('verify checks the CNAME and the ownership TXT record over DNS-over-HTTPS', async () => {
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    const proof = await ownershipValue(created.id);

    let cname = 'elsewhere.example.net.';
    let txt: string[] = [];
    handler = (req) => (isTxtQuery(req) ? doh('TXT', txt) : doh('CNAME', [cname]));
    let res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(((await res.json()) as Domain).status).toBe('pending');
    expect(captured[0].url).toContain('https://cloudflare-dns.com/dns-query?name=qr.acme.com&type=CNAME');
    expect(captured[1].url).toContain('name=_qrforge-verify.qr.acme.com&type=TXT');

    // CNAME points at us, but ownership is not proven yet → still pending.
    cname = 'Domains.QRForge.example.';
    res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(((await res.json()) as Domain).status).toBe('pending');

    // TXT published (split into two DNS strings, as long records are) → active and verified.
    txt = [`"${proof.slice(0, 20)}" "${proof.slice(20)}"`];
    res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    const d = (await res.json()) as Domain;
    expect(d.status).toBe('active');
    expect(d.ownershipVerified).toBe(true);

    // Once proven, the TXT record may go away.
    txt = [];
    res = await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie, orgId });
    expect(((await res.json()) as Domain).status).toBe('active');
  });

  it('a dangling CNAME cannot be taken over: another workspace never gets past pending without the TXT proof', async () => {
    const victim = await pro('brand@example.com');
    const attacker = await pro('mallory@example.com');
    // The brand once connected qr.brand.com, then removed it in the app but kept the CNAME.
    const old = (await (
      await call(env, 'POST', '/api/domains', { cookie: victim.cookie, orgId: victim.orgId, json: { hostname: 'qr.brand.com' } })
    ).json()) as Domain;
    const victimProof = await ownershipValue(old.id);
    expect((await call(env, 'DELETE', `/api/domains/${old.id}`, { cookie: victim.cookie, orgId: victim.orgId })).status).toBe(200);

    const claim = (await (
      await call(env, 'POST', '/api/domains', { cookie: attacker.cookie, orgId: attacker.orgId, json: { hostname: 'qr.brand.com' } })
    ).json()) as Domain;
    // Even the victim's old TXT record (if still there) does not match the attacker's new token.
    handler = (req) => (isTxtQuery(req) ? doh('TXT', [`"${victimProof}"`]) : doh('CNAME', ['domains.qrforge.example.']));
    const res = await call(env, 'POST', `/api/domains/${claim.id}/verify`, {
      cookie: attacker.cookie,
      orgId: attacker.orgId,
    });
    expect(((await res.json()) as Domain).status).toBe('pending');
    await insertCode(env, { orgId: attacker.orgId, slug: 'phish01', content: { url: 'https://evil.example.net/' } });
    const scan = await call(env, 'GET', 'https://qr.brand.com/phish01');
    expect(scan.status).toBe(404);
  });

  it('unverified claims are released after PENDING_DOMAIN_TTL_DAYS (no squatting)', async () => {
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    expect(await expireUnverifiedDomains(env, Date.now())).toBe(0);
    expect(await expireUnverifiedDomains(env, Date.now() + (PENDING_DOMAIN_TTL_DAYS + 1) * DAY)).toBe(1);
    expect(await getDomainRow(created.id)).toBeNull();
  });

  it('parallel adds cannot exceed the plan limit (the INSERT re-checks it)', async () => {
    const { cookie, orgId } = await pro();
    const results = await Promise.all(
      ['qr.one.com', 'qr.two.com', 'qr.three.com'].map((hostname) =>
        call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname } }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 402, 402]);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM domains WHERE org_id = ?').bind(orgId).first('n')).toBe(1);
  });

  it('other workspaces cannot verify or delete the domain (404)', async () => {
    const a = await pro('a@example.com');
    const b = await pro('b@example.com');
    const created = (await (
      await call(env, 'POST', '/api/domains', {
        cookie: a.cookie,
        orgId: a.orgId,
        json: { hostname: 'qr.a.com' },
      })
    ).json()) as Domain;
    expect(
      (await call(env, 'POST', `/api/domains/${created.id}/verify`, { cookie: b.cookie, orgId: b.orgId }))
        .status,
    ).toBe(404);
    expect(
      (await call(env, 'DELETE', `/api/domains/${created.id}`, { cookie: b.cookie, orgId: b.orgId })).status,
    ).toBe(404);
    expect(await getDomainRow(created.id)).not.toBeNull();
  });

  it('delete without Cloudflare detaches codes and removes the row', async () => {
    const { cookie, orgId } = await pro();
    const created = (await (
      await call(env, 'POST', '/api/domains', { cookie, orgId, json: { hostname: 'qr.acme.com' } })
    ).json()) as Domain;
    await insertCode(env, { orgId, domainId: created.id, slug: 'abc1234' });
    const res = await call(env, 'DELETE', `/api/domains/${created.id}`, { cookie, orgId });
    expect(res.status).toBe(200);
    expect(captured).toHaveLength(0);
    expect(
      await env.DB.prepare('SELECT COUNT(*) AS n FROM qr_codes WHERE domain_id IS NOT NULL').first('n'),
    ).toBe(0);
    expect(cache.invalidateCodeCache).toHaveBeenCalledWith(env, {
      slug: 'abc1234',
      domainHostname: 'qr.acme.com',
    });
  });
});
