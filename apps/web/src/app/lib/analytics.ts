/**
 * Privacy filter for product analytics (PostHog `before_send`, see main.tsx).
 *
 * Pageviews carry the page URL, the referrer and a few "initial"/"entry" copies of them. Our URLs can hold secrets
 * and personal data in the query string: invite links (`/app/invite?token=…`), sign-in redirects
 * (`?redirect=/app/invite%3Ftoken%3D…`), code search terms (`?q=`). Every URL-like property is therefore reduced to
 * origin + path, keeping only a few harmless enum parameters, and the hash is dropped.
 */

/** Query parameters that may stay on analytics URLs (fixed values only; never free text or tokens). */
export const ANALYTICS_SAFE_PARAMS: ReadonlySet<string> = new Set([
  'tab',
  'type',
  'checkout',
  'signup',
  'trash',
]);

/** Property names that hold a URL (`$current_url`, `$referrer`, `$initial_current_url`, `$session_entry_url`…). */
const URL_PROPERTY = /(url|referrer|href)$/i;

/** A URL without its hash and without query parameters other than ANALYTICS_SAFE_PARAMS. Non-URLs lose `?…`/`#…`. */
export function scrubUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value.split(/[?#]/, 1)[0];
  }
  const kept = new URLSearchParams();
  for (const [key, param] of url.searchParams) {
    if (ANALYTICS_SAFE_PARAMS.has(key)) kept.append(key, param);
  }
  url.search = kept.toString();
  url.hash = '';
  return url.toString();
}

type PropertyBag = Record<string, unknown>;

export interface AnalyticsEvent {
  properties?: PropertyBag | null;
  $set?: PropertyBag | null;
  $set_once?: PropertyBag | null;
}

/** Scrubs every URL-like property of an analytics event in place (PostHog `before_send`). */
export function scrubAnalyticsEvent<T extends AnalyticsEvent | null>(event: T): T {
  if (!event) return event;
  for (const bag of [event.properties, event.$set, event.$set_once]) {
    if (!bag) continue;
    for (const [key, value] of Object.entries(bag)) {
      if (typeof value === 'string' && URL_PROPERTY.test(key)) bag[key] = scrubUrl(value);
    }
  }
  return event;
}
