/**
 * Destination URL safety (owner: W-CODES), SPEC §7 "Safety":
 *   1. scheme check — only absolute http(s) URLs (optionally mailto:/tel: for link-list buttons); `javascript:`,
 *      `data:`, `file:`, relative URLs, embedded credentials … are rejected;
 *   2. admin blocklist (`blocked_domains`, exact host or any parent domain);
 *   3. Google Safe Browsing v4 `threatMatches:find` when `SAFE_BROWSING_API_KEY` is set (batched, 2.5 s timeout,
 *      fail-open: an outage or quota problem never blocks customers from saving codes — it is logged instead).
 *
 * Shared contract: `assertSafeUrls(env, urls)` → throws 400 `unsafe_url`. `findUnsafeUrls` returns every problem
 * instead of throwing (bulk creation reports per-row errors).
 */
import { BRAND, hostnameOf, isSafeHttpUrl, isSafeLinkUrl } from '@qrforge/shared';
import type { Env } from '../env';
import { all } from './db';
import { unsafeUrl } from './http';

// ───────────────────────── blocklist ─────────────────────────

/** `a.b.example.com` → [`a.b.example.com`, `b.example.com`, `example.com`]. */
export function hostnameCandidates(hostname: string): string[] {
  const labels = hostname.toLowerCase().replace(/\.$/, '').split('.');
  const out: string[] = [];
  for (let i = 0; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  // single-label hosts (e.g. "localhost") can still be blocked exactly
  if (out.length === 0 && labels[0]) out.push(labels[0]);
  return out;
}

/** Hostnames from `urls` that are on the admin blocklist (exact host or any parent domain). */
export async function findBlockedHosts(db: D1Database, urls: string[]): Promise<string[]> {
  const hosts = [...new Set(urls.map(hostnameOf).filter((h): h is string => !!h))];
  if (hosts.length === 0) return [];
  const candidates = [...new Set(hosts.flatMap(hostnameCandidates))];
  // D1 allows at most 100 bound parameters per statement → query in chunks (a link page can have 50 URLs).
  const blocked = new Set<string>();
  for (let i = 0; i < candidates.length; i += 90) {
    const chunk = candidates.slice(i, i + 90);
    const rows = await all<{ hostname: string }>(
      db,
      `SELECT hostname FROM blocked_domains WHERE hostname IN (${chunk.map(() => '?').join(',')})`,
      ...chunk,
    );
    for (const r of rows) blocked.add(r.hostname.toLowerCase());
  }
  return hosts.filter((h) => hostnameCandidates(h).some((c) => blocked.has(c)));
}

// ───────────────────────── Google Safe Browsing v4 ─────────────────────────

export const SAFE_BROWSING_ENDPOINT = 'https://safebrowsing.googleapis.com/v4/threatMatches:find';
/** API maximum of threatEntries per request. */
export const SAFE_BROWSING_BATCH_SIZE = 500;
export const SAFE_BROWSING_TIMEOUT_MS = 2500;
/**
 * Upper bound of lookups per API request (Workers free plan: 50 subrequests per invocation). Anything beyond is
 * still covered by the scheme check and the blocklist; a warning is logged.
 */
export const SAFE_BROWSING_MAX_BATCHES = 10;

const THREAT_TYPES = [
  'MALWARE',
  'SOCIAL_ENGINEERING',
  'UNWANTED_SOFTWARE',
  'POTENTIALLY_HARMFUL_APPLICATION',
];

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface SafeBrowsingResponse {
  matches?: { threatType?: string; threat?: { url?: string } }[];
}

export interface SafeBrowsingOptions {
  /** Defaults to the global fetch (tests stub it). */
  fetch?: FetchLike;
  timeoutMs?: number;
}

/**
 * Looks `urls` up in Google Safe Browsing. Returns url → threat type for every match.
 * Returns an empty map when no API key is configured. Never throws: timeouts, HTTP errors and malformed responses
 * are logged with console.warn and treated as "no match" (fail-open).
 */
export async function safeBrowsingLookup(
  env: Pick<Env, 'SAFE_BROWSING_API_KEY'>,
  urls: readonly string[],
  opts: SafeBrowsingOptions = {},
): Promise<Map<string, string>> {
  const matches = new Map<string, string>();
  const key = env.SAFE_BROWSING_API_KEY?.trim();
  const unique = [...new Set(urls)];
  if (!key || unique.length === 0) return matches;

  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? SAFE_BROWSING_TIMEOUT_MS;
  const batches: string[][] = [];
  for (let i = 0; i < unique.length; i += SAFE_BROWSING_BATCH_SIZE) {
    batches.push(unique.slice(i, i + SAFE_BROWSING_BATCH_SIZE));
  }
  if (batches.length > SAFE_BROWSING_MAX_BATCHES) {
    console.warn(
      `[safety] ${unique.length} URLs exceed the Safe Browsing budget; only the first ${
        SAFE_BROWSING_MAX_BATCHES * SAFE_BROWSING_BATCH_SIZE
      } were checked.`,
    );
    batches.length = SAFE_BROWSING_MAX_BATCHES;
  }

  await Promise.all(
    batches.map(async (batch) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await doFetch(`${SAFE_BROWSING_ENDPOINT}?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            client: {
              clientId: BRAND.name.toLowerCase().replace(/[^a-z0-9-]/g, '') || 'qr',
              clientVersion: '1.0',
            },
            threatInfo: {
              threatTypes: THREAT_TYPES,
              platformTypes: ['ANY_PLATFORM'],
              threatEntryTypes: ['URL'],
              threatEntries: batch.map((url) => ({ url })),
            },
          }),
        });
        if (!res.ok) {
          console.warn(`[safety] Safe Browsing lookup failed with HTTP ${res.status}; allowing the URLs.`);
          return;
        }
        const data = (await res.json()) as SafeBrowsingResponse;
        for (const m of data.matches ?? []) {
          const url = m.threat?.url;
          if (url && batch.includes(url) && !matches.has(url)) matches.set(url, m.threatType ?? 'THREAT');
        }
      } catch (err) {
        const reason = controller.signal.aborted ? `timed out after ${timeoutMs} ms` : String(err);
        console.warn(`[safety] Safe Browsing lookup ${reason}; allowing the URLs.`);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return matches;
}

// ───────────────────────── combined check ─────────────────────────

export type UnsafeReason = 'scheme' | 'invalid' | 'blocked' | 'safe_browsing';

export interface UnsafeUrl {
  url: string;
  reason: UnsafeReason;
  /** Plain-language message for the UI. */
  message: string;
}

export interface SafetyOptions extends SafeBrowsingOptions {
  /**
   * Also accept `mailto:` / `tel:` links (link-list buttons). They are format-checked only.
   * Default false: every entry must be an absolute http(s) URL.
   */
  allowContactLinks?: boolean;
}

function isContactLink(url: string): boolean {
  return /^(mailto|tel):/i.test(url);
}

/**
 * Every problem with `urls` (empty = all fine). Order: scheme/format problems, blocklist hits, Safe Browsing hits.
 * Safe Browsing is only asked about URLs that passed the cheaper checks.
 */
export async function findUnsafeUrls(
  env: Env,
  urls: readonly string[],
  opts: SafetyOptions = {},
): Promise<UnsafeUrl[]> {
  const issues: UnsafeUrl[] = [];
  const web: string[] = [];
  for (const raw of new Set(urls.map((u) => (typeof u === 'string' ? u.trim() : '')))) {
    if (!raw) continue;
    if (/^https?:/i.test(raw)) {
      if (isSafeHttpUrl(raw)) web.push(raw);
      else issues.push({ url: raw, reason: 'invalid', message: `This is not a valid web address: ${raw}` });
    } else if (opts.allowContactLinks && isContactLink(raw)) {
      if (!isSafeLinkUrl(raw)) {
        issues.push({ url: raw, reason: 'invalid', message: `This link is not valid: ${raw}` });
      }
    } else {
      issues.push({
        url: raw,
        reason: 'scheme',
        message: opts.allowContactLinks
          ? 'Links must start with http://, https://, mailto: or tel:.'
          : 'Links must start with http:// or https://.',
      });
    }
  }
  if (web.length === 0) return issues;

  const blockedHosts = new Set(await findBlockedHosts(env.DB, web));
  const unblocked: string[] = [];
  for (const url of web) {
    const host = hostnameOf(url);
    if (host && blockedHosts.has(host)) {
      issues.push({ url, reason: 'blocked', message: `Links to ${host} are not allowed.` });
    } else {
      unblocked.push(url);
    }
  }

  const flagged = await safeBrowsingLookup(env, unblocked, opts);
  for (const url of unblocked) {
    if (flagged.has(url)) {
      issues.push({
        url,
        reason: 'safe_browsing',
        message: `Google Safe Browsing flagged this link as unsafe: ${url}`,
      });
    }
  }
  return issues;
}

/**
 * Throws 400 `unsafe_url` for the first problem found (see findUnsafeUrls). Pass `fieldOf` to point the error at
 * a form field (e.g. url → "content.links.2.url").
 */
export async function assertSafeUrls(
  env: Env,
  urls: readonly string[],
  opts: SafetyOptions & { fieldOf?: (url: string) => string | undefined } = {},
): Promise<void> {
  const issues = await findUnsafeUrls(env, urls, opts);
  if (issues.length === 0) return;
  const fields: Record<string, string> = {};
  if (opts.fieldOf) {
    for (const issue of issues) {
      const field = opts.fieldOf(issue.url);
      if (field && !(field in fields)) fields[field] = issue.message;
    }
  }
  throw unsafeUrl(issues[0].message, Object.keys(fields).length ? fields : undefined);
}
