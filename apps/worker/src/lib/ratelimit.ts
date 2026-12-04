/**
 * Rate limiting via Workers Rate Limiting bindings (RL_AUTH 5/60s, RL_PUBLIC 30/60s). SPEC §1/§10.
 *
 * Shared contract (W-OPS support/votes, W-SCAN unlock/feedback, W-AUTH):
 *   await enforceRateLimit(c, 'public');                      // key = route path + client IP
 *   await enforceRateLimit(c, 'auth', `magic:email:${email}`); // custom key
 *   await enforceRateLimits(c, 'auth', [ipKey, emailKey]);     // several keys, all must pass
 *
 * Missing binding (tests, older wrangler) or a failing limiter → graceful no-op (allowed): rate limiting is a
 * protection layer and must never take the product down.
 */
import type { Context } from 'hono';
import type { AppEnv, RateLimitBinding } from '../env';
import { rateLimited } from './http';

export type RateLimitBucket = 'auth' | 'public';

/** Keys are opaque to the binding; keep them bounded. */
const MAX_KEY_LENGTH = 256;

/** True when the request is allowed. */
export async function checkRateLimit(binding: RateLimitBinding | undefined, key: string): Promise<boolean> {
  if (!binding) return true;
  try {
    const { success } = await binding.limit({ key: key.slice(0, MAX_KEY_LENGTH) });
    return success;
  } catch (err) {
    console.warn('[ratelimit] limiter failed; allowing request', err instanceof Error ? err.message : err);
    return true;
  }
}

/**
 * Normalises an IP for use in a rate-limit key. IPv6 clients usually control a whole /64, so we key on that
 * prefix — otherwise an attacker could rotate addresses inside their allocation to dodge the limit.
 */
export function ipKey(ip: string): string {
  const v = ip.trim().toLowerCase();
  if (!v.includes(':')) return v || 'unknown';
  // IPv4-mapped IPv6 (::ffff:1.2.3.4) → plain IPv4
  const mapped = v.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  const [head, tail = ''] = v.split('::');
  const headParts = head ? head.split(':') : [];
  const tailParts = tail ? tail.split(':') : [];
  const missing = Math.max(0, 8 - headParts.length - tailParts.length);
  const full = [...headParts, ...Array<string>(missing).fill('0'), ...tailParts];
  return `${full
    .slice(0, 4)
    .map((p) => p.replace(/^0+(?=.)/, '') || '0')
    .join(':')}::/64`;
}

/**
 * Best-effort client IP. On Cloudflare `CF-Connecting-IP` is always set by the edge and cannot be spoofed.
 * `X-Forwarded-For` is only a fallback for local development (wrangler dev / tests), where it is also client-set.
 */
export function clientIp(c: Context<AppEnv>): string {
  const cf = c.req.header('CF-Connecting-IP')?.trim();
  if (cf) return cf;
  if (c.env.ENVIRONMENT === 'development') {
    const xff = c.req.header('X-Forwarded-For')?.split(',')[0]?.trim();
    if (xff) return xff;
  }
  return 'unknown';
}

function bindingFor(c: Context<AppEnv>, bucket: RateLimitBucket): RateLimitBinding | undefined {
  return bucket === 'auth' ? c.env.RL_AUTH : c.env.RL_PUBLIC;
}

/**
 * Throws 429 `rate_limited` (with Retry-After) when over the limit.
 * Key defaults to `<bucket>:<route path>:<client ip>`.
 */
export async function enforceRateLimit(
  c: Context<AppEnv>,
  bucket: RateLimitBucket,
  key?: string,
): Promise<void> {
  const k = `${bucket}:${key ?? `${c.req.path}:${ipKey(clientIp(c))}`}`;
  if (!(await checkRateLimit(bindingFor(c, bucket), k))) throw rateLimited();
}

/** Checks several keys (e.g. per IP AND per email); every key is counted, the first one over the limit throws. */
export async function enforceRateLimits(
  c: Context<AppEnv>,
  bucket: RateLimitBucket,
  keys: string[],
): Promise<void> {
  const binding = bindingFor(c, bucket);
  const results = await Promise.all(keys.map((k) => checkRateLimit(binding, `${bucket}:${k}`)));
  if (results.some((allowed) => !allowed)) throw rateLimited();
}
