/**
 * Scan recording (SPEC §8.2) — runs inside ctx.waitUntil after the response is sent, so it never delays a redirect.
 *
 * Cost (Workers Free: 100k D1 row writes per day for the whole account): 6 row writes per recorded scan — usage
 * counter 1, scan row + 3 index entries 4 (migration 0003 removed AUTOINCREMENT and the ts index), scan_count 1.
 * test/scan-cost.test.ts pins this number. The route also throttles recording per code + client (RL_SCAN).
 *
 * One D1 batch (one round trip, one implicit transaction):
 *   1. upsert usage_monthly (always — plan scan limits count every real scan);
 *   2. insert the raw scan, unless the org is over its monthly scan limit (Starter: 10k). `is_unique` is computed
 *      in SQL: no earlier scan of this code by the same visitor hash (the hash rotates daily, so "earlier" = today);
 *   3. bump qr_codes.scan_count / last_scan_at.
 * No IP address or raw User-Agent is stored.
 */
import type { Env } from '../env';
import { hmacHex } from '../lib/crypto';
import { stmt } from '../lib/db';
import { dayKey, monthKey } from '../lib/time';
import { isBotUserAgent, parseUserAgent } from './ua';

/** Geo fields from `request.cf` (all optional; absent in local dev). */
export interface CfGeo {
  country?: string | null;
  region?: string | null;
  city?: string | null;
}

export interface ScanEvent {
  codeId: string;
  orgId: string;
  ts: number;
  ip: string;
  userAgent: string;
  /** Primary language subtag (e.g. "en") or null. */
  lang: string | null;
  cf: CfGeo | null | undefined;
  /** Which destination was served: 'default', 'page', 'ab:1', 'geo:0', 'ios', … */
  variant: string;
  /** Plan limit for recorded scans this month; null = unlimited. */
  scansPerMonth: number | null;
}

/**
 * Whether this request is a real human scan worth recording: GET only (HEAD = link checkers),
 * no browser prefetch / prerender, no bot or link-preview User-Agent.
 */
export function shouldRecord(request: Request): boolean {
  if (request.method !== 'GET') return false;
  const purpose = `${request.headers.get('Sec-Purpose') ?? ''} ${request.headers.get('Purpose') ?? ''} ${
    request.headers.get('X-Moz') ?? ''
  }`.toLowerCase();
  if (/prefetch|prerender/.test(purpose)) return false;
  return !isBotUserAgent(request.headers.get('User-Agent'));
}

/** HMAC(SESSION_SECRET, "YYYY-MM-DD|ip|ua|codeId") → first 16 hex chars. Rotates daily; not reversible to an IP. */
export async function visitorHash(
  secret: string,
  p: { ts: number; ip: string; userAgent: string; codeId: string },
): Promise<string> {
  const hex = await hmacHex(secret, `${dayKey(p.ts)}|${p.ip}|${p.userAgent}|${p.codeId}`);
  return hex.slice(0, 16);
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v ? v.slice(0, max) : null;
}

/** ISO-2 upper case; Cloudflare's "XX" (unknown) becomes null. */
function cleanCountry(value: unknown): string | null {
  const v = clean(value, 2)?.toUpperCase() ?? null;
  return v && /^[A-Z][A-Z0-9]$/.test(v) && v !== 'XX' ? v : null;
}

/** The statements of one recorded scan (exported so tests can measure their D1 cost). */
export async function recordScanStatements(env: Env, ev: ScanEvent): Promise<D1PreparedStatement[]> {
  const ua = parseUserAgent(ev.userAgent);
  const visitor = await visitorHash(env.SESSION_SECRET, {
    ts: ev.ts,
    ip: ev.ip,
    userAgent: ev.userAgent,
    codeId: ev.codeId,
  });
  const month = monthKey(ev.ts);
  const lang = ev.lang && /^[a-z]{2,3}$/.test(ev.lang) ? ev.lang : null;
  const limit = ev.scansPerMonth;

  return [
    stmt(
      env.DB,
      `INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, ?, 1)
       ON CONFLICT (org_id, month) DO UPDATE SET scans = scans + 1`,
      ev.orgId,
      month,
    ),
    // Runs after the upsert inside the same batch, so the limit check sees this scan already counted:
    // with a 10k limit, scan #10,000 is stored and #10,001 is not (redirects keep working either way).
    stmt(
      env.DB,
      `INSERT INTO scans (code_id, org_id, ts, country, region, city, device, os, browser, lang, visitor, is_unique, variant)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
              NOT EXISTS (SELECT 1 FROM scans WHERE code_id = ?1 AND visitor = ?11),
              ?12
        WHERE ?13 IS NULL
           OR COALESCE((SELECT scans FROM usage_monthly WHERE org_id = ?2 AND month = ?14), 0) <= ?13`,
      ev.codeId,
      ev.orgId,
      ev.ts,
      cleanCountry(ev.cf?.country),
      clean(ev.cf?.region, 100),
      clean(ev.cf?.city, 100),
      ua.device,
      ua.os,
      ua.browser,
      lang,
      visitor,
      ev.variant.slice(0, 40),
      limit,
      month,
    ),
    stmt(
      env.DB,
      'UPDATE qr_codes SET scan_count = scan_count + 1, last_scan_at = ? WHERE id = ?',
      ev.ts,
      ev.codeId,
    ),
  ];
}

/** Records one scan. Throws only on D1 failure (the caller runs it in waitUntil and logs). */
export async function recordScan(env: Env, ev: ScanEvent): Promise<void> {
  await env.DB.batch(await recordScanStatements(env, ev));
}
