/**
 * Custom short-link domains (owner: W-OPS) — mounted at `/api/domains`. Contract: packages/shared/src/api/domains.ts.
 *
 *   GET    /             viewer+  → DomainsResponse
 *   POST   /             admin+   AddDomainInput → Domain (201)   needs the customDomain feature + a free domain slot
 *   POST   /:id/verify   admin+   → Domain   (polls Cloudflare; manual mode: DNS CNAME check)
 *   DELETE /:id          admin+   → OkResponse (removes the Cloudflare hostname, detaches codes, clears their caches)
 *
 * With CF_API_TOKEN + CF_ZONE_ID a Cloudflare for SaaS custom hostname is created and its status polled on verify.
 * Without them the domain is stored as pending with the routing CNAME as manual instructions; verify then checks the
 * CNAME over DNS-over-HTTPS and marks the domain active once it points at CUSTOM_DOMAIN_TARGET (staff must add the
 * hostname in the Cloudflare dashboard themselves in that mode).
 *
 * Proof of ownership (both modes): each claim gets a random token that must be published as
 * TXT `_qrforge-verify.<hostname>` = `qrforge-verify=<token>`. Until that record has been seen (`verified_at`), a
 * domain never becomes active — a CNAME that points at us, e.g. one a former customer left dangling, is not enough for
 * another workspace to serve pages on that hostname. Claims never verified are released by the cron after 7 days.
 * The plan limit is re-checked inside the INSERT, so parallel adds can't exceed customDomains.
 */
import { BRAND } from '@qrforge/shared';
import {
  AddDomainInputSchema,
  DOMAIN_VERIFY_TXT_PREFIX,
  domainVerifyTxtName,
  type DnsRecord,
  type DomainStatus,
  type DomainsResponse,
  type OkResponse,
} from '@qrforge/shared/api';
import { Hono, type Context } from 'hono';
import type { AppEnv, Env } from '../env';
import {
  CloudflareApiError,
  cloudflareConfigured,
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
  lookupCname,
  lookupTxt,
  routingRecord,
  type CustomHostnameResult,
} from '../lib/cloudflare';
import { getOrgContext, requireOrg } from '../lib/context';
import { all, batch, changes, first, run, stmt, toDomain, type DomainRow } from '../lib/db';
import { HttpError, badRequest, conflict, notFound, planLimit, readJson } from '../lib/http';
import { newId, randomToken } from '../lib/ids';
import { assertCanAddDomain } from '../lib/limits';
import { enforceRateLimit } from '../lib/ratelimit';
import { findBlockedHosts } from '../lib/safety';
import { invalidateCodeCache } from '../scan/cache';

export const domainsRoutes = new Hono<AppEnv>();

/**
 * Cache invalidation per request is capped: every Cache API call is a subrequest (50 per request on the free plan).
 * Codes beyond the cap converge within the 60 s edge-cache TTL.
 */
const MAX_CACHE_INVALIDATIONS = 20;

/** Top-level suffixes that can never be a customer's public domain (reserved TLDs, our infrastructure's hosts). */
const RESERVED_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'invalid',
  'test',
  'example',
  'arpa',
  'onion',
  'workers.dev',
  'pages.dev',
  'cloudflare.com',
  'cloudflare.net',
  'trycloudflare.com',
];

function isSameOrSubdomain(hostname: string, base: string): boolean {
  return hostname === base || hostname.endsWith(`.${base}`);
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Our own hostnames (and their subdomains) can't be claimed as a customer domain. */
export function ownHostnames(
  env: Pick<Env, 'APP_URL' | 'API_URL' | 'SHORT_URL' | 'CUSTOM_DOMAIN_TARGET'>,
): string[] {
  const hosts = [
    BRAND.domain,
    hostOf(BRAND.siteUrl),
    hostOf(env.APP_URL),
    hostOf(env.API_URL),
    hostOf(env.SHORT_URL),
    env.CUSTOM_DOMAIN_TARGET?.trim().toLowerCase().replace(/\.$/, ''),
  ]
    .filter((h): h is string => !!h && h.includes('.'))
    .map((h) => h.replace(/^www\./, ''));
  return [...new Set(hosts)];
}

/**
 * Extra hostname checks on top of AddDomainInputSchema (which already lower-cases, strips schemes/paths and enforces
 * FQDN syntax, so IP addresses and single-label names never get here). Throws 400 with a `hostname` field error.
 */
export function assertCustomHostnameAllowed(env: Env, hostname: string): void {
  const fail = (message: string) => badRequest(message, { hostname: message });
  if (/^[\d.]+$/.test(hostname) || hostname.includes(':'))
    throw fail('Enter a domain name, not an IP address.');
  if (ownHostnames(env).some((own) => isSameOrSubdomain(hostname, own))) {
    throw fail(`This domain belongs to ${BRAND.name}. Use a domain you own, like qr.yourbrand.com.`);
  }
  if (RESERVED_SUFFIXES.some((s) => isSameOrSubdomain(hostname, s))) {
    throw fail('Use a public domain you own, like qr.yourbrand.com.');
  }
}

/** Friendly error for a failed Cloudflare call (details go to the log only). */
function providerError(err: unknown, action: string): HttpError {
  console.error(`custom domain: ${action} failed`, err);
  return new HttpError('internal', 'We could not reach our domain provider. Please try again in a minute.', {
    status: 502,
  });
}

async function loadDomain(c: Context<AppEnv>, id: string): Promise<DomainRow> {
  const { org } = getOrgContext(c);
  const row = await first<DomainRow>(
    c.env.DB,
    'SELECT * FROM domains WHERE id = ? AND org_id = ?',
    id,
    org.id,
  );
  if (!row) throw notFound('Domain not found.');
  return row;
}

/** Clears the edge cache of (up to MAX_CACHE_INVALIDATIONS) codes served on this domain. */
async function invalidateDomainCodes(
  env: Env,
  codes: { slug: string | null }[],
  hostname: string,
): Promise<void> {
  const withSlug = codes.filter((c) => !!c.slug).slice(0, MAX_CACHE_INVALIDATIONS);
  await Promise.all(
    withSlug.map((c) =>
      invalidateCodeCache(env, { slug: c.slug, domainHostname: hostname }).catch((err) =>
        console.warn('cache invalidation failed', err),
      ),
    ),
  );
}

// ───────────────────────── ownership ─────────────────────────

/** The TXT record proving ownership of `hostname` for this claim. */
export function ownershipRecord(hostname: string, token: string): DnsRecord {
  return {
    type: 'TXT',
    name: domainVerifyTxtName(hostname),
    value: `${DOMAIN_VERIFY_TXT_PREFIX}${token}`,
    purpose: 'Ownership check',
  };
}

/** Records to show: routing CNAME first, our ownership TXT second, then whatever Cloudflare asks for. */
function withOwnership(records: DnsRecord[], hostname: string, token: string): DnsRecord[] {
  const own = ownershipRecord(hostname, token);
  const rest = records.filter((r) => !(r.type === own.type && r.name === own.name));
  const routing = rest.filter((r) => r.purpose === 'Routing');
  return [...routing, own, ...rest.filter((r) => r.purpose !== 'Routing')];
}

/** Without proof of ownership a domain is never active (Cloudflare may already say "active" for a dangling CNAME). */
function gateOnOwnership(status: DomainStatus, verified: boolean): DomainStatus {
  return status === 'active' && !verified ? 'pending' : status;
}

// ───────────────────────── GET / ─────────────────────────

domainsRoutes.get('/', requireOrg(), async (c) => {
  const { org, plan } = getOrgContext(c);
  const rows = await all<DomainRow>(
    c.env.DB,
    'SELECT * FROM domains WHERE org_id = ? ORDER BY created_at ASC',
    org.id,
  );
  const body: DomainsResponse = {
    items: rows.map(toDomain),
    total: rows.length,
    cnameTarget: c.env.CUSTOM_DOMAIN_TARGET,
    limit: plan.limits.customDomains,
  };
  return c.json(body);
});

// ───────────────────────── POST / ─────────────────────────

domainsRoutes.post('/', requireOrg('admin'), async (c) => {
  const { org, plan } = getOrgContext(c);
  const { hostname } = await readJson(c, AddDomainInputSchema);

  await assertCanAddDomain(c.env.DB, org.id, plan);
  assertCustomHostnameAllowed(c.env, hostname);
  if ((await findBlockedHosts(c.env.DB, [`https://${hostname}/`])).length) {
    throw badRequest('This domain cannot be used.', { hostname: 'This domain cannot be used.' });
  }
  const existing = await first<{ org_id: string }>(
    c.env.DB,
    'SELECT org_id FROM domains WHERE hostname = ?',
    hostname,
  );
  if (existing) {
    throw conflict(
      existing.org_id === org.id
        ? 'This domain is already connected to your workspace.'
        : 'This domain is already connected to another workspace.',
    );
  }

  let cf: CustomHostnameResult | null = null;
  if (cloudflareConfigured(c.env)) {
    try {
      cf = await createCustomHostname(c.env, hostname);
    } catch (err) {
      if (err instanceof CloudflareApiError && err.isDuplicate) {
        throw conflict('This domain is already in use. Remove it from the other account first.');
      }
      // 400/422 = Cloudflare refused this hostname; 401/403/429 are our own config/quota problems (→ 502 below).
      if (err instanceof CloudflareApiError && (err.status === 400 || err.status === 422)) {
        console.warn('custom domain rejected by Cloudflare', err.message);
        throw badRequest('This domain cannot be connected. Check the spelling and try again.', {
          hostname: 'This domain cannot be connected.',
        });
      }
      throw providerError(err, 'create');
    }
  }

  const id = newId();
  const ts = Date.now();
  const token = randomToken(18);
  const verification = withOwnership(cf ? cf.verification : [routingRecord(c.env, hostname)], hostname, token);
  let inserted: number;
  try {
    // The domain limit is re-checked in the same statement: two parallel adds can't both take the last slot.
    inserted = changes(
      await run(
        c.env.DB,
        `INSERT INTO domains (id, org_id, hostname, cf_custom_hostname_id, status, verification, verify_token,
                              created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8
          WHERE ?9 IS NULL OR (SELECT COUNT(*) FROM domains WHERE org_id = ?2) < ?9`,
        id,
        org.id,
        hostname,
        cf?.id ?? null,
        gateOnOwnership(cf?.status ?? 'pending', false),
        JSON.stringify(verification),
        token,
        ts,
        plan.limits.customDomains ?? null,
      ),
    );
  } catch (err) {
    // Lost a race on the UNIQUE hostname: undo the Cloudflare hostname we just created.
    if (cf) await deleteCustomHostname(c.env, cf.id).catch((e) => console.error('cleanup failed', e));
    if (/UNIQUE/i.test(String((err as Error)?.message))) throw conflict('This domain is already connected.');
    throw err;
  }
  if (inserted === 0) {
    if (cf) await deleteCustomHostname(c.env, cf.id).catch((e) => console.error('cleanup failed', e));
    throw planLimit('customDomains', 'Your plan includes one custom domain. Remove the other domain first.');
  }
  const row = await first<DomainRow>(c.env.DB, 'SELECT * FROM domains WHERE id = ?', id);
  return c.json(toDomain(row!), 201);
});

// ───────────────────────── POST /:id/verify ─────────────────────────

domainsRoutes.post('/:id/verify', requireOrg('admin'), async (c) => {
  const { org } = getOrgContext(c);
  const domain = await loadDomain(c, c.req.param('id'));
  // Each verify hits an external API: keep it to a sane rate per workspace.
  await enforceRateLimit(c, 'public', `domain-verify:${org.id}`);

  let status = domain.status;
  let verification = toDomain(domain).verification ?? [routingRecord(c.env, domain.hostname)];
  let cfId = domain.cf_custom_hostname_id;
  // Claims from before ownership tokens existed get one now.
  const token = domain.verify_token ?? randomToken(18);

  if (cloudflareConfigured(c.env)) {
    try {
      // Domains added before the API was configured get their Cloudflare hostname now.
      const cf = cfId
        ? await getCustomHostname(c.env, cfId)
        : await createCustomHostname(c.env, domain.hostname);
      cfId = cf.id;
      status = cf.status;
      verification = cf.verification;
    } catch (err) {
      if (err instanceof CloudflareApiError && err.isNotFound) {
        // The hostname was removed on Cloudflare's side: the customer must re-add the domain.
        status = 'failed';
      } else if (err instanceof CloudflareApiError && err.isDuplicate) {
        throw conflict('This domain is already in use. Remove it from the other account first.');
      } else {
        throw providerError(err, 'verify');
      }
    }
  } else {
    const ok = await lookupCname(domain.hostname, c.env.CUSTOM_DOMAIN_TARGET);
    if (ok === true) status = 'active';
    else if (ok === false && domain.status === 'active') status = 'pending';
    verification = [routingRecord(c.env, domain.hostname)];
  }

  // Proof of ownership: once seen, it stays proven (the customer may remove the TXT record afterwards).
  const ts = Date.now();
  let verifiedAt = domain.verified_at;
  if (verifiedAt === null || verifiedAt === undefined) {
    const expected = ownershipRecord(domain.hostname, token).value;
    const txt = await lookupTxt(domainVerifyTxtName(domain.hostname));
    if (txt?.some((v) => v === expected)) verifiedAt = ts;
  }
  status = gateOnOwnership(status, verifiedAt !== null && verifiedAt !== undefined);
  verification = withOwnership(verification, domain.hostname, token);

  await run(
    c.env.DB,
    `UPDATE domains SET status = ?, verification = ?, cf_custom_hostname_id = ?, verify_token = ?, verified_at = ?,
                        updated_at = ?
      WHERE id = ? AND org_id = ?`,
    status,
    JSON.stringify(verification),
    cfId,
    token,
    verifiedAt ?? null,
    ts,
    domain.id,
    org.id,
  );
  if (status !== domain.status) {
    // The scan path may have cached lookups on this host; make the change visible right away.
    const codes = await all<{ slug: string | null }>(
      c.env.DB,
      'SELECT slug FROM qr_codes WHERE domain_id = ? AND org_id = ?',
      domain.id,
      org.id,
    );
    await invalidateDomainCodes(c.env, codes, domain.hostname);
  }
  const row = await first<DomainRow>(c.env.DB, 'SELECT * FROM domains WHERE id = ?', domain.id);
  return c.json(toDomain(row!));
});

// ───────────────────────── DELETE /:id ─────────────────────────

domainsRoutes.delete('/:id', requireOrg('admin'), async (c) => {
  const { org } = getOrgContext(c);
  const domain = await loadDomain(c, c.req.param('id'));

  if (domain.cf_custom_hostname_id && cloudflareConfigured(c.env)) {
    try {
      await deleteCustomHostname(c.env, domain.cf_custom_hostname_id);
    } catch (err) {
      // Keep our row so the user can retry; otherwise the hostname would stay claimed on Cloudflare.
      throw providerError(err, 'delete');
    }
  }

  const codes = await all<{ slug: string | null }>(
    c.env.DB,
    'SELECT slug FROM qr_codes WHERE domain_id = ? AND org_id = ?',
    domain.id,
    org.id,
  );
  const ts = Date.now();
  await batch(c.env.DB, [
    // Codes fall back to the default short host (their QR images must be re-downloaded — the UI warns about it).
    stmt(
      c.env.DB,
      'UPDATE qr_codes SET domain_id = NULL, updated_at = ? WHERE domain_id = ? AND org_id = ?',
      ts,
      domain.id,
      org.id,
    ),
    stmt(c.env.DB, 'DELETE FROM domains WHERE id = ? AND org_id = ?', domain.id, org.id),
  ]);
  await invalidateDomainCodes(c.env, codes, domain.hostname);
  return c.json({ ok: true } satisfies OkResponse);
});
