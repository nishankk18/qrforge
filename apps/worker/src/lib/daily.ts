/**
 * Daily counters in D1 (`rate_daily`, migration 0003): caps that Workers Rate Limiting bindings cannot express —
 * those only count per 10 s / 60 s window and per Cloudflare location. Used for the global email budget
 * (lib/email.ts), per-IP daily caps on anonymous forms and the per-workspace daily invite cap.
 *
 *   if (!(await takeDaily(env.DB, `magic:ip:${ipKey(ip)}`, 20))) throw rateLimited(…);
 *
 * One atomic upsert per call (1 row write). Counters reset at 00:00 UTC; the cron deletes old days.
 */
import { dayKey } from '@qrforge/shared';
import type { Context } from 'hono';
import type { AppEnv } from '../env';
import { first } from './db';
import { HttpError } from './http';
import { clientIp, ipKey } from './ratelimit';

/**
 * Adds `amount` to today's counter `key` unless that would exceed `limit`. Returns true when counted (allowed),
 * false when the cap is reached (nothing is added).
 */
export async function takeDaily(
  db: D1Database,
  key: string,
  limit: number,
  amount = 1,
  now = Date.now(),
): Promise<boolean> {
  if (!(limit >= amount) || amount <= 0) return false;
  const row = await first<{ n: number }>(
    db,
    `INSERT INTO rate_daily (day, key, n) VALUES (?1, ?2, ?3)
     ON CONFLICT (day, key) DO UPDATE SET n = n + ?3 WHERE n + ?3 <= ?4
     RETURNING n`,
    dayKey(now),
    key.slice(0, 200),
    amount,
    limit,
  );
  return !!row;
}

/** Today's value of a counter (0 when unused). */
export async function dailyCount(db: D1Database, key: string, now = Date.now()): Promise<number> {
  const row = await first<{ n: number }>(db, 'SELECT n FROM rate_daily WHERE day = ? AND key = ?', dayKey(now), key);
  return row?.n ?? 0;
}

/**
 * Per-client daily cap for an anonymous endpoint, keyed on the IP (IPv6: its /64). Throws 429 when reached.
 * Skipped when the client IP is unknown (local development without CF-Connecting-IP / X-Forwarded-For); in
 * production Cloudflare always sets it.
 */
export async function enforceDailyIpCap(
  c: Context<AppEnv>,
  name: string,
  limit: number,
  message = 'You have reached the daily limit for this form. Please try again tomorrow.',
): Promise<void> {
  const ip = clientIp(c);
  if (ip === 'unknown') return;
  if (!(await takeDaily(c.env.DB, `${name}:ip:${ipKey(ip)}`, limit))) {
    throw new HttpError('rate_limited', message, { headers: { 'Retry-After': String(secondsUntilUtcMidnight()) } });
  }
}

export function secondsUntilUtcMidnight(now = Date.now()): number {
  const next = (Math.floor(now / 86_400_000) + 1) * 86_400_000;
  return Math.max(1, Math.ceil((next - now) / 1000));
}
