/**
 * Tiny User-Agent parser for the scan hot path (SPEC §8). A handful of regexes, no dependencies, no allocation-heavy
 * work: it only needs to bucket scans into the analytics groups stored in `scans.device/os/browser`.
 */

export type DeviceKind = 'mobile' | 'tablet' | 'desktop' | 'other';
export type OsName = 'iOS' | 'Android' | 'Windows' | 'macOS' | 'Linux' | 'Other';
export type BrowserName = 'Safari' | 'Chrome' | 'Samsung Internet' | 'Firefox' | 'Edge' | 'Other';

export interface ParsedUserAgent {
  device: DeviceKind;
  os: OsName;
  browser: BrowserName;
  /** Crawlers, link-preview fetchers, uptime monitors and plain HTTP libraries. */
  bot: boolean;
}

/**
 * Obvious non-humans. Notes:
 * - `WhatsApp/…` (UA starting with it) is the link-preview fetcher; WhatsApp's in-app browser sends a normal
 *   browser UA and IS a real scan, so only the prefix form is matched.
 * - `(?<!cu)bot\b` avoids flagging "CUBOT" phones while catching Googlebot/, bingbot/, Discordbot/, TelegramBot …
 * - `+http://…` is the conventional "contact URL" that well-behaved crawlers embed in their UA.
 */
const BOT_RE =
  /(?<!cu)bot\b|crawl|spider|slurp|preview|facebookexternalhit|facebookcatalog|embedly|vkshare|quora link|outbrain|pinterest\/0\.|w3c_validator|headlesschrome|phantomjs|lighthouse|pagespeed|gtmetrix|pingdom|uptime|statuscake|monitor\b|curl\/|wget\/|python-|aiohttp|go-http-client|java\/|okhttp|axios\/|node-fetch|undici|libwww|httpclient|scrapy|\+https?:\/\/|^whatsapp\//i;

/** True for crawlers / link previews / scripts. An empty UA is never a real browser. */
export function isBotUserAgent(ua: string | null | undefined): boolean {
  const s = (ua ?? '').trim();
  if (s.length === 0) return true;
  return BOT_RE.test(s);
}

function parseOs(ua: string): OsName {
  // Order matters: iOS UAs contain "Mac OS X", Android UAs contain "Linux".
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macOS';
  if (/Linux|X11|CrOS/i.test(ua)) return 'Linux';
  return 'Other';
}

function parseBrowser(ua: string): BrowserName {
  // Order matters: Edge and Samsung Internet also say "Chrome"; Chrome says "Safari".
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/OPR\/|Opera|YaBrowser\/|UCBrowser\//.test(ua)) return 'Other';
  if (/CriOS\/|Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return 'Safari';
  // iOS in-app browsers (and SFSafariViewController) are WebKit = Safari engine without "Version/".
  if (/iPhone|iPad|iPod/.test(ua) && /AppleWebKit\//.test(ua)) return 'Safari';
  return 'Other';
}

function parseDevice(ua: string, os: OsName): DeviceKind {
  if (/iPad|Tablet|Kindle|Silk\/|PlayBook/i.test(ua)) return 'tablet';
  if (os === 'Android') return /Mobile/i.test(ua) ? 'mobile' : 'tablet';
  if (/Mobi|iPhone|iPod|Windows Phone|IEMobile|Opera Mini/i.test(ua)) return 'mobile';
  if (os === 'Windows' || os === 'macOS' || os === 'Linux') return 'desktop';
  return 'other';
}

/** Buckets a User-Agent string. Never throws. */
export function parseUserAgent(ua: string | null | undefined): ParsedUserAgent {
  const s = (ua ?? '').slice(0, 512);
  const os = parseOs(s);
  return { device: parseDevice(s, os), os, browser: parseBrowser(s), bot: isBotUserAgent(s) };
}
