/**
 * Cloudflare for SaaS custom hostnames (SPEC §9) + the DNS records customers must add.
 *
 *   POST   https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/custom_hostnames   {hostname, ssl:{method:'http',type:'dv'}}
 *   GET    …/custom_hostnames/:id
 *   DELETE …/custom_hostnames/:id
 *
 * Plain `fetch` (no SDK). Every call is bounded by a timeout so a slow API never hangs a request.
 * When CF_API_TOKEN / CF_ZONE_ID are not configured, domains are stored as pending with manual instructions and
 * `lookupCname` (DNS-over-HTTPS) is used to check the customer's CNAME instead.
 */
import type { DnsRecord, DomainStatus } from '@qrforge/shared/api';
import type { Env } from '../env';

export const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
/** Public DNS-over-HTTPS JSON endpoint used for the manual (no Cloudflare API) CNAME check. */
export const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const TIMEOUT_MS = 8_000;

export function cloudflareConfigured(env: Pick<Env, 'CF_API_TOKEN' | 'CF_ZONE_ID'>): boolean {
  return !!env.CF_API_TOKEN && !!env.CF_ZONE_ID;
}

export interface CustomHostnameResult {
  id: string;
  /** Our status: active only when the hostname AND its certificate are active. */
  status: DomainStatus;
  /** Records the customer must add (routing CNAME + any ownership / certificate TXT records). */
  verification: DnsRecord[];
  /** Raw Cloudflare statuses (diagnostics). */
  hostnameStatus: string;
  sslStatus: string | null;
  /** Human-readable problems reported by Cloudflare (verification / validation errors). */
  errors: string[];
}

/** Error from the Cloudflare API (non-2xx, `success:false`, network failure or timeout). */
export class CloudflareApiError extends Error {
  /** HTTP status (0 = network error / timeout). */
  readonly status: number;
  /** Cloudflare error codes from the response envelope. */
  readonly codes: number[];
  constructor(message: string, status: number, codes: number[] = []) {
    super(message);
    this.name = 'CloudflareApiError';
    this.status = status;
    this.codes = codes;
  }
  /** The hostname already exists on the zone (CF error 1406) or the API answered 409. */
  get isDuplicate(): boolean {
    return this.status === 409 || this.codes.includes(1406);
  }
  get isNotFound(): boolean {
    return this.status === 404 || this.codes.includes(1436);
  }
}

// ───────────────────────── Cloudflare response shapes (only the fields we read) ─────────────────────────

interface CfEnvelope<T> {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: T;
}

interface CfValidationRecord {
  txt_name?: string;
  txt_value?: string;
  cname?: string;
  cname_target?: string;
  http_url?: string;
  http_body?: string;
}

/** Subset of a Cloudflare custom hostname object. */
export interface CfCustomHostname {
  id: string;
  hostname: string;
  /** active | pending | moved | deleted | blocked | pending_blocked | test_pending | … */
  status?: string;
  ssl?: {
    /** initializing | pending_validation | pending_issuance | pending_deployment | active | *_timed_out | … */
    status?: string;
    method?: string;
    type?: string;
    validation_records?: CfValidationRecord[];
    validation_errors?: { message?: string }[];
    // older API versions put a single TXT record directly on `ssl`
    txt_name?: string;
    txt_value?: string;
  } | null;
  ownership_verification?: { type?: string; name?: string; value?: string } | null;
  verification_errors?: string[];
}

// ───────────────────────── status mapping ─────────────────────────

/** Hostname statuses that will not recover without the customer / staff acting. */
const FAILED_HOSTNAME_STATUSES = new Set([
  'moved',
  'deleted',
  'blocked',
  'pending_blocked',
  'test_blocked',
  'test_failed',
]);
/** Certificate statuses that will not recover on their own. */
const FAILED_SSL_STATUSES = new Set(['deleted', 'expired', 'inactive']);

/**
 * Maps Cloudflare's hostname + certificate status to ours:
 * active = hostname active AND certificate active · failed = blocked/moved/deleted hostname or a timed-out/expired
 * certificate · otherwise pending.
 */
export function mapCustomHostnameStatus(
  hostnameStatus: string | undefined,
  sslStatus: string | undefined | null,
): DomainStatus {
  const h = (hostnameStatus ?? '').toLowerCase();
  const s = (sslStatus ?? '').toLowerCase();
  if (h === 'active' && s === 'active') return 'active';
  if (FAILED_HOSTNAME_STATUSES.has(h)) return 'failed';
  if (FAILED_SSL_STATUSES.has(s) || s.endsWith('_timed_out')) return 'failed';
  return 'pending';
}

/** The routing record every customer needs: `hostname CNAME CUSTOM_DOMAIN_TARGET`. */
export function routingRecord(env: Pick<Env, 'CUSTOM_DOMAIN_TARGET'>, hostname: string): DnsRecord {
  return { type: 'CNAME', name: hostname, value: env.CUSTOM_DOMAIN_TARGET, purpose: 'Routing' };
}

/**
 * DNS records the customer must add: the routing CNAME, plus Cloudflare's ownership TXT record and any certificate
 * validation TXT/CNAME records it returned. Duplicates are dropped.
 */
export function verificationRecords(
  env: Pick<Env, 'CUSTOM_DOMAIN_TARGET'>,
  hostname: string,
  cf?: CfCustomHostname | null,
): DnsRecord[] {
  const out: DnsRecord[] = [routingRecord(env, hostname)];
  const push = (r: DnsRecord) => {
    if (!r.name || !r.value) return;
    if (out.some((x) => x.type === r.type && x.name === r.name && x.value === r.value)) return;
    out.push(r);
  };
  const own = cf?.ownership_verification;
  if (own?.name && own.value && (own.type ?? 'txt').toLowerCase() === 'txt') {
    push({ type: 'TXT', name: own.name, value: own.value, purpose: 'Ownership check' });
  }
  const ssl = cf?.ssl;
  if (ssl) {
    // Certificate records are only needed until the certificate is issued.
    if (ssl.status !== 'active') {
      for (const r of ssl.validation_records ?? []) {
        if (r.txt_name && r.txt_value)
          push({ type: 'TXT', name: r.txt_name, value: r.txt_value, purpose: 'Certificate validation' });
        if (r.cname && r.cname_target)
          push({ type: 'CNAME', name: r.cname, value: r.cname_target, purpose: 'Certificate validation' });
      }
      if (ssl.txt_name && ssl.txt_value)
        push({ type: 'TXT', name: ssl.txt_name, value: ssl.txt_value, purpose: 'Certificate validation' });
    }
  }
  return out;
}

function errorsOf(cf: CfCustomHostname): string[] {
  const errs = [
    ...(cf.verification_errors ?? []),
    ...(cf.ssl?.validation_errors ?? []).map((e) => e.message ?? ''),
  ];
  return [...new Set(errs.map((e) => e.trim()).filter(Boolean))];
}

/** Converts a Cloudflare custom hostname object to our result shape. */
export function toCustomHostnameResult(
  env: Pick<Env, 'CUSTOM_DOMAIN_TARGET'>,
  cf: CfCustomHostname,
): CustomHostnameResult {
  return {
    id: cf.id,
    status: mapCustomHostnameStatus(cf.status, cf.ssl?.status),
    verification: verificationRecords(env, cf.hostname, cf),
    hostnameStatus: cf.status ?? 'pending',
    sslStatus: cf.ssl?.status ?? null,
    errors: errorsOf(cf),
  };
}

// ───────────────────────── API calls ─────────────────────────

async function cfRequest<T>(env: Env, method: string, path: string, body?: unknown): Promise<T | undefined> {
  if (!cloudflareConfigured(env)) throw new CloudflareApiError('Cloudflare API is not configured', 0);
  const url = `${CF_API_BASE}/zones/${encodeURIComponent(env.CF_ZONE_ID!)}/custom_hostnames${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${env.CF_API_TOKEN}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new CloudflareApiError(`Cloudflare API unreachable: ${(err as Error)?.message ?? err}`, 0);
  }
  const data = (await res.json().catch(() => null)) as CfEnvelope<T> | null;
  if (!res.ok || !data || data.success === false) {
    const errors = data?.errors ?? [];
    const message =
      errors.map((e) => `${e.code ?? ''} ${e.message ?? ''}`.trim()).join('; ') || res.statusText;
    throw new CloudflareApiError(
      `Cloudflare API ${method} ${path || '/'} failed (${res.status}): ${message}`,
      res.status,
      errors.map((e) => Number(e.code)).filter((n) => Number.isFinite(n)),
    );
  }
  return data.result;
}

/** Creates the custom hostname (HTTP DV certificate). */
export async function createCustomHostname(env: Env, hostname: string): Promise<CustomHostnameResult> {
  const result = await cfRequest<CfCustomHostname>(env, 'POST', '', {
    hostname,
    ssl: { method: 'http', type: 'dv' },
  });
  if (!result?.id) throw new CloudflareApiError('Cloudflare API returned no custom hostname id', 502);
  return toCustomHostnameResult(env, { ...result, hostname: result.hostname ?? hostname });
}

/** Reads the current status of a custom hostname. */
export async function getCustomHostname(env: Env, id: string): Promise<CustomHostnameResult> {
  const result = await cfRequest<CfCustomHostname>(env, 'GET', `/${encodeURIComponent(id)}`);
  if (!result?.id) throw new CloudflareApiError('Cloudflare API returned no custom hostname', 502);
  return toCustomHostnameResult(env, result);
}

/** Deletes a custom hostname. A hostname that is already gone counts as deleted. */
export async function deleteCustomHostname(env: Env, id: string): Promise<void> {
  try {
    await cfRequest<unknown>(env, 'DELETE', `/${encodeURIComponent(id)}`);
  } catch (err) {
    if (err instanceof CloudflareApiError && err.isNotFound) return;
    throw err;
  }
}

// ───────────────────────── DNS checks (DNS-over-HTTPS) ─────────────────────────

/**
 * TXT strings published at `name` (DNS-over-HTTPS). Multi-string records ("a" "b") are joined. Returns null when the
 * lookup itself failed (network error / timeout / SERVFAIL), [] when there is no record.
 */
export async function lookupTxt(name: string): Promise<string[] | null> {
  try {
    const url = `${DOH_URL}?name=${encodeURIComponent(name)}&type=TXT`;
    const res = await fetch(url, {
      headers: { Accept: 'application/dns-json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] };
    if (data.Status !== 0 && data.Status !== 3) return null; // 3 = NXDOMAIN (a definite "no")
    return (data.Answer ?? [])
      .filter((a) => a.type === 16 && typeof a.data === 'string')
      .map((a) => {
        const parts = [...(a.data as string).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, '$1'));
        return (parts.length ? parts.join('') : (a.data as string)).trim();
      });
  } catch {
    return null;
  }
}

// ───────────────────────── manual mode: DNS check ─────────────────────────

/**
 * Checks (via DNS-over-HTTPS) whether `hostname` has a CNAME pointing at `target`.
 * Returns true/false, or null when the lookup itself failed (network error / timeout).
 */
export async function lookupCname(hostname: string, target: string): Promise<boolean | null> {
  const norm = (v: string) => v.trim().toLowerCase().replace(/\.$/, '');
  try {
    const url = `${DOH_URL}?name=${encodeURIComponent(hostname)}&type=CNAME`;
    const res = await fetch(url, {
      headers: { Accept: 'application/dns-json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] };
    if (data.Status !== 0 && data.Status !== 3) return null; // 3 = NXDOMAIN (a definite "no")
    return (data.Answer ?? []).some(
      (a) => a.type === 5 && typeof a.data === 'string' && norm(a.data) === norm(target),
    );
  } catch {
    return null;
  }
}
