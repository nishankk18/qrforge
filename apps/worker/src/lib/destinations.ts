/**
 * Destination URLs of a code (content + smart-redirect rules). Shared by code validation (routes/codes), the
 * blocked-domain sweep (routes/admin) and the scan-time blocklist backstop (scan/cache).
 */
import type { QrTypeId, Rules, RulesInput } from '@qrforge/shared';

export interface UrlRef {
  url: string;
  /** Dotted field path for error messages, e.g. "content.links.2.url". */
  field: string;
}

/** Every user-entered destination URL of a code (content + rules) with its field path. */
export function collectDestinationUrls(
  type: QrTypeId,
  content: unknown,
  rules?: RulesInput | Rules | null,
): UrlRef[] {
  const c = (content && typeof content === 'object' ? content : {}) as Record<string, unknown>;
  const out: UrlRef[] = [];
  const add = (url: unknown, field: string) => {
    if (typeof url === 'string' && url.trim()) out.push({ url: url.trim(), field });
  };
  const list = (key: string, prop: string) => {
    const arr = c[key];
    if (Array.isArray(arr))
      arr.forEach((item, i) => add((item as Record<string, unknown>)?.[prop], `content.${key}.${i}.${prop}`));
  };
  switch (type) {
    case 'url':
      add(c.url, 'content.url');
      break;
    case 'vcard':
      add(c.website, 'content.website');
      break;
    case 'menu':
      add(c.mapsUrl, 'content.mapsUrl');
      break;
    case 'links':
      list('links', 'url');
      break;
    case 'social':
      list('profiles', 'url');
      break;
    case 'appstore':
      add(c.iosUrl, 'content.iosUrl');
      add(c.androidUrl, 'content.androidUrl');
      add(c.fallbackUrl, 'content.fallbackUrl');
      break;
    case 'video':
      add(c.videoUrl, 'content.videoUrl');
      break;
    case 'coupon':
      add(c.buttonUrl, 'content.buttonUrl');
      break;
    case 'event':
      add(c.url, 'content.url');
      break;
    default:
      break;
  }
  if (rules) {
    rules.schedule?.windows.forEach((w, i) => add(w.url, `rules.schedule.windows.${i}.url`));
    rules.geo?.forEach((g, i) => add(g.url, `rules.geo.${i}.url`));
    if (rules.device) {
      add(rules.device.ios, 'rules.device.ios');
      add(rules.device.android, 'rules.device.android');
      add(rules.device.desktop, 'rules.device.desktop');
    }
    rules.lang?.forEach((l, i) => add(l.url, `rules.lang.${i}.url`));
    rules.ab?.variants.forEach((v, i) => add(v.url, `rules.ab.variants.${i}.url`));
  }
  return out;
}

