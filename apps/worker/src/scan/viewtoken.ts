/**
 * Page-view tokens for a landing page's own sub-resources (contact.vcf, event.ics, the feedback POST).
 *
 * The scan limit is enforced on the landing request, which is also the request that counts the scan. Without a token,
 * the visitor who used the last allowed scan would be refused on "Save contact" / "Add to calendar" / "Send
 * feedback" a second later (the page view already pushed scan_count to the limit). The landing page therefore embeds
 * a short-lived signed token (`<exp>.<hmac>`, bound to the code id) in those links and in the feedback form; with a
 * valid token the sub-resource skips ONLY the scan-limit check. Pause, plan, expiry date and password are still
 * enforced, and without a token the sub-resource behaves exactly like the page (so a download link can't outlive an
 * exhausted code for more than VIEW_TOKEN_TTL_MS).
 */
import { hmacHex, timingSafeEqual } from '../lib/crypto';
import { HOUR } from '../lib/time';

/** How long a page view keeps its sub-resources usable. */
export const VIEW_TOKEN_TTL_MS = HOUR;

const TOKEN_RE = /^(\d{10,16})\.([0-9a-f]{32})$/;

async function mac(secret: string, codeId: string, exp: number): Promise<string> {
  return (await hmacHex(secret, `view|${codeId}|${exp}`)).slice(0, 32);
}

/** `<exp ms>.<32 hex>` — URL- and form-safe. */
export async function createViewToken(secret: string, codeId: string, now = Date.now()): Promise<string> {
  const exp = now + VIEW_TOKEN_TTL_MS;
  return `${exp}.${await mac(secret, codeId, exp)}`;
}

/** True for an unexpired token minted for this code. */
export async function verifyViewToken(
  secret: string,
  codeId: string,
  token: string | null | undefined,
  now = Date.now(),
): Promise<boolean> {
  if (!token) return false;
  const m = TOKEN_RE.exec(token);
  if (!m) return false;
  const exp = Number(m[1]);
  // Expired, or further in the future than we ever mint (forged / clock nonsense).
  if (!(exp > now) || exp > now + VIEW_TOKEN_TTL_MS + 60_000) return false;
  return timingSafeEqual(m[2], await mac(secret, codeId, exp));
}
