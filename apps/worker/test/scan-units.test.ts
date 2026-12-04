/**
 * Pure unit tests for the scan path: UA parser, bot filter, Accept-Language, rule resolution (schedule / geo /
 * device / lang / A-B), access gates, unlock cookies, RFC line folding.
 */
import type { Rules } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import { foldLines } from '../src/scan/downloads';
import { shouldRecord, visitorHash } from '../src/scan/record';
import {
  evaluateBlock,
  parseAcceptLanguage,
  pickWeighted,
  resolveRuleTarget,
  smartRuleNames,
  windowMatches,
  zonedDayMinutes,
  type VisitorInfo,
} from '../src/scan/resolve';
import { isBotUserAgent, parseUserAgent } from '../src/scan/ua';
import { cookieValues, createUnlockToken, isUnlocked, unlockCookie } from '../src/scan/unlock';

const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
  iphoneInstagram:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 337.0.3.23.54',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.71 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  samsung:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
  windowsEdge:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.2592.68',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macFirefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:127.0) Gecko/20100101 Firefox/127.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
  cubot:
    'Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
};

describe('parseUserAgent', () => {
  it.each([
    ['iphone', 'mobile', 'iOS', 'Safari'],
    ['iphoneChrome', 'mobile', 'iOS', 'Chrome'],
    ['iphoneInstagram', 'mobile', 'iOS', 'Safari'],
    ['ipad', 'tablet', 'iOS', 'Safari'],
    ['androidChrome', 'mobile', 'Android', 'Chrome'],
    ['androidTablet', 'tablet', 'Android', 'Chrome'],
    ['samsung', 'mobile', 'Android', 'Samsung Internet'],
    ['androidFirefox', 'mobile', 'Android', 'Firefox'],
    ['windowsEdge', 'desktop', 'Windows', 'Edge'],
    ['windowsChrome', 'desktop', 'Windows', 'Chrome'],
    ['macSafari', 'desktop', 'macOS', 'Safari'],
    ['macFirefox', 'desktop', 'macOS', 'Firefox'],
    ['linuxFirefox', 'desktop', 'Linux', 'Firefox'],
  ] as const)('%s → %s / %s / %s', (key, device, os, browser) => {
    expect(parseUserAgent(UA[key])).toEqual({ device, os, browser, bot: false });
  });

  it('handles empty and junk input', () => {
    expect(parseUserAgent('')).toEqual({ device: 'other', os: 'Other', browser: 'Other', bot: true });
    expect(parseUserAgent(undefined).bot).toBe(true);
    expect(parseUserAgent('x'.repeat(10_000)).os).toBe('Other');
  });
});

describe('isBotUserAgent', () => {
  it.each([
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'WhatsApp/2.23.20.0 A',
    'TelegramBot (like TwitterBot)',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
    'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
    'curl/8.4.0',
    'python-requests/2.31.0',
    'Go-http-client/1.1',
    'okhttp/4.12.0',
    'Mozilla/5.0 (compatible; SkypeUriPreview Preview/0.5)',
    '',
  ])('flags %s', (ua) => {
    expect(isBotUserAgent(ua)).toBe(true);
  });

  it('does not flag real browsers, in-app browsers or CUBOT phones', () => {
    for (const ua of Object.values(UA)) expect(isBotUserAgent(ua)).toBe(false);
    // WhatsApp's in-app browser: a normal WebView UA that mentions WhatsApp later on.
    expect(
      isBotUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36 WhatsApp/2.24',
      ),
    ).toBe(false);
  });
});

describe('shouldRecord', () => {
  const req = (method: string, headers: Record<string, string>) =>
    new Request('https://q.example/abc', { method, headers });
  it('records a plain GET from a browser', () => {
    expect(shouldRecord(req('GET', { 'User-Agent': UA.iphone }))).toBe(true);
  });
  it('skips HEAD, prefetch/prerender and bots', () => {
    expect(shouldRecord(req('HEAD', { 'User-Agent': UA.iphone }))).toBe(false);
    expect(shouldRecord(req('GET', { 'User-Agent': UA.iphone, 'Sec-Purpose': 'prefetch;prerender' }))).toBe(
      false,
    );
    expect(shouldRecord(req('GET', { 'User-Agent': UA.iphone, Purpose: 'prefetch' }))).toBe(false);
    expect(shouldRecord(req('GET', { 'User-Agent': 'WhatsApp/2.23.20.0 A' }))).toBe(false);
  });
});

describe('visitorHash', () => {
  const base = { ts: Date.UTC(2026, 8, 26, 10), ip: '203.0.113.9', userAgent: UA.iphone, codeId: 'c1' };
  it('is 16 hex chars, stable within a day, different across days / codes / IPs', async () => {
    const a = await visitorHash('secret', base);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(await visitorHash('secret', { ...base, ts: base.ts + 3_600_000 })).toBe(a);
    expect(await visitorHash('secret', { ...base, ts: base.ts + 86_400_000 })).not.toBe(a);
    expect(await visitorHash('secret', { ...base, codeId: 'c2' })).not.toBe(a);
    expect(await visitorHash('secret', { ...base, ip: '203.0.113.10' })).not.toBe(a);
    expect(await visitorHash('other-secret', base)).not.toBe(a);
  });
});

describe('parseAcceptLanguage', () => {
  it('orders by q and keeps primary subtags only', () => {
    expect(parseAcceptLanguage('de-CH,de;q=0.9,en;q=0.8,*;q=0.1')).toEqual(['de', 'en']);
    expect(parseAcceptLanguage('en;q=0.5, fr-FR;q=0.9, es')).toEqual(['es', 'fr', 'en']);
    expect(parseAcceptLanguage('xx-invalid-!!,pt-BR;q=0')).toEqual(['xx']);
    expect(parseAcceptLanguage('')).toEqual([]);
    expect(parseAcceptLanguage(null)).toEqual([]);
  });
});

describe('schedule windows', () => {
  it('computes local weekday + minutes in an IANA zone', () => {
    // 2026-07-18 is a Saturday. 16:30 UTC = 18:30 in Berlin (CEST).
    const ts = Date.UTC(2026, 6, 18, 16, 30);
    expect(zonedDayMinutes(ts, 'Europe/Berlin')).toEqual({ day: 6, minutes: 18 * 60 + 30 });
    expect(zonedDayMinutes(ts, 'America/New_York')).toEqual({ day: 6, minutes: 12 * 60 + 30 });
    // 02:00 UTC Sunday = 22:00 Saturday in New York.
    expect(zonedDayMinutes(Date.UTC(2026, 6, 19, 2, 0), 'America/New_York')).toEqual({
      day: 6,
      minutes: 22 * 60,
    });
  });

  it('matches plain, overnight and all-day windows', () => {
    const w = { days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00' };
    expect(windowMatches(w, { day: 1, minutes: 9 * 60 })).toBe(true);
    expect(windowMatches(w, { day: 1, minutes: 17 * 60 })).toBe(false); // end is exclusive
    expect(windowMatches(w, { day: 0, minutes: 12 * 60 })).toBe(false);
    const night = { days: [5], start: '22:00', end: '02:00' }; // Friday night
    expect(windowMatches(night, { day: 5, minutes: 23 * 60 })).toBe(true);
    expect(windowMatches(night, { day: 6, minutes: 60 })).toBe(true); // early Saturday belongs to Friday's window
    expect(windowMatches(night, { day: 6, minutes: 23 * 60 })).toBe(false);
    expect(windowMatches(night, { day: 5, minutes: 60 })).toBe(false);
    const allDay = { days: [0], start: '00:00', end: '00:00' };
    expect(windowMatches(allDay, { day: 0, minutes: 5 })).toBe(true);
    expect(windowMatches(allDay, { day: 1, minutes: 5 })).toBe(false);
  });
});

describe('pickWeighted / A-B distribution', () => {
  it('follows the weights (sanity check over many draws)', () => {
    let seed = 42;
    const rand = () => {
      // small LCG → deterministic test
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const counts = [0, 0, 0];
    for (let i = 0; i < 20_000; i++) counts[pickWeighted([70, 20, 10], rand)]++;
    expect(counts[0] / 20_000).toBeGreaterThan(0.67);
    expect(counts[0] / 20_000).toBeLessThan(0.73);
    expect(counts[1] / 20_000).toBeGreaterThan(0.17);
    expect(counts[1] / 20_000).toBeLessThan(0.23);
    expect(counts[2] / 20_000).toBeGreaterThan(0.08);
    expect(counts[2] / 20_000).toBeLessThan(0.12);
  });

  it('is safe at the edges', () => {
    expect(pickWeighted([1, 1], () => 0)).toBe(0);
    expect(pickWeighted([1, 1], () => 0.9999999999)).toBe(1);
    expect(pickWeighted([0, 0], () => 0.5)).toBe(0);
    expect(pickWeighted([1, 3], () => 0.3)).toBe(1);
  });
});

describe('resolveRuleTarget', () => {
  const visitor = (over: Partial<VisitorInfo> = {}): VisitorInfo => ({
    now: Date.UTC(2026, 6, 18, 16, 30), // Saturday
    country: 'US',
    os: 'Windows',
    device: 'desktop',
    langs: ['en'],
    random: () => 0.1,
    ...over,
  });

  it('returns null without rules', () => {
    expect(resolveRuleTarget({}, visitor())).toBeNull();
  });

  it('schedule (IANA tz) wins first', () => {
    const rules: Rules = {
      schedule: {
        tz: 'Europe/Berlin',
        windows: [{ days: [6], start: '18:00', end: '20:00', url: 'https://happy.example' }],
      },
      geo: [{ countries: ['US'], url: 'https://us.example' }],
    };
    expect(resolveRuleTarget(rules, visitor())).toEqual({
      url: 'https://happy.example',
      variant: 'schedule:0',
    });
    // 21:00 Berlin → outside the window → next rule (geo)
    expect(resolveRuleTarget(rules, visitor({ now: Date.UTC(2026, 6, 18, 19, 0) }))).toEqual({
      url: 'https://us.example',
      variant: 'geo:0',
    });
  });

  it('geo matches the cf country', () => {
    const rules: Rules = {
      geo: [
        { countries: ['DE', 'AT'], url: 'https://de.example' },
        { countries: ['FR'], url: 'https://fr.example' },
      ],
    };
    expect(resolveRuleTarget(rules, visitor({ country: 'AT' }))?.variant).toBe('geo:0');
    expect(resolveRuleTarget(rules, visitor({ country: 'fr' }))?.url).toBe('https://fr.example');
    expect(resolveRuleTarget(rules, visitor({ country: 'US' }))).toBeNull();
    expect(resolveRuleTarget(rules, visitor({ country: null }))).toBeNull();
  });

  it('device picks iOS / Android / desktop', () => {
    const rules: Rules = {
      device: {
        ios: 'https://ios.example',
        android: 'https://android.example',
        desktop: 'https://desk.example',
      },
    };
    expect(resolveRuleTarget(rules, visitor({ os: 'iOS', device: 'mobile' }))).toEqual({
      url: 'https://ios.example',
      variant: 'device:ios',
    });
    expect(resolveRuleTarget(rules, visitor({ os: 'Android', device: 'tablet' }))?.variant).toBe(
      'device:android',
    );
    expect(resolveRuleTarget(rules, visitor())?.variant).toBe('device:desktop');
    expect(resolveRuleTarget({ device: { ios: 'https://ios.example' } }, visitor())).toBeNull();
  });

  it('lang follows the visitor preference order', () => {
    const rules: Rules = {
      lang: [
        { langs: ['en'], url: 'https://en.example' },
        { langs: ['de'], url: 'https://de.example' },
      ],
    };
    expect(resolveRuleTarget(rules, visitor({ langs: ['de', 'en'] }))).toEqual({
      url: 'https://de.example',
      variant: 'lang:1',
    });
    expect(resolveRuleTarget(rules, visitor({ langs: ['fr', 'en'] }))?.variant).toBe('lang:0');
    expect(resolveRuleTarget(rules, visitor({ langs: ['fr'] }))).toBeNull();
  });

  it('A/B split records the variant index', () => {
    const rules: Rules = {
      ab: {
        variants: [
          { url: 'https://a.example', weight: 50 },
          { url: 'https://b.example', weight: 50 },
        ],
      },
    };
    expect(resolveRuleTarget(rules, visitor({ random: () => 0.1 }))).toEqual({
      url: 'https://a.example',
      variant: 'ab:0',
    });
    expect(resolveRuleTarget(rules, visitor({ random: () => 0.9 }))).toEqual({
      url: 'https://b.example',
      variant: 'ab:1',
    });
  });

  it('follows SPEC order geo → device → lang → ab', () => {
    const rules: Rules = {
      geo: [{ countries: ['DE'], url: 'https://geo.example' }],
      device: { ios: 'https://ios.example' },
      lang: [{ langs: ['de'], url: 'https://lang.example' }],
      ab: {
        variants: [
          { url: 'https://a.example', weight: 1 },
          { url: 'https://b.example', weight: 1 },
        ],
      },
    };
    const v = visitor({ country: 'DE', os: 'iOS', device: 'mobile', langs: ['de'] });
    expect(resolveRuleTarget(rules, v)?.variant).toBe('geo:0');
    expect(resolveRuleTarget(rules, { ...v, country: 'US' })?.variant).toBe('device:ios');
    expect(resolveRuleTarget(rules, { ...v, country: 'US', os: 'Android' })?.variant).toBe('lang:0');
    expect(resolveRuleTarget(rules, { ...v, country: 'US', os: 'Android', langs: ['fr'] })?.variant).toMatch(
      /^ab:/,
    );
  });

  it('never returns a non-http rule URL', () => {
    const rules = { geo: [{ countries: ['US'], url: 'javascript:alert(1)' }] } as Rules;
    expect(resolveRuleTarget(rules, visitor())).toBeNull();
  });

  it('smartRuleNames lists configured rule types', () => {
    expect(smartRuleNames({ geo: [{ countries: ['US'], url: 'https://x.example' }], ab: null })).toEqual([
      'country',
    ]);
    expect(smartRuleNames({})).toEqual([]);
  });
});

describe('evaluateBlock', () => {
  const now = Date.UTC(2026, 8, 26);
  const active = { status: 'active' as const };
  const paid = { plan: 'advanced' as const };
  it('checks pause → plan → expiry → scan limit in order', () => {
    expect(evaluateBlock(active, paid, {}, 0, now)).toBeNull();
    // An ended plan → the expired page; a code a member paused keeps its paused page.
    expect(evaluateBlock(active, { plan: 'none' }, {}, 0, now)).toEqual({ kind: 'expired', reason: 'plan' });
    expect(evaluateBlock(active, { plan: 'none' }, { expiresAt: now - 1 }, 0, now)).toEqual({
      kind: 'expired',
      reason: 'plan',
    });
    expect(evaluateBlock({ status: 'paused' }, { plan: 'none' }, {}, 0, now)).toEqual({
      kind: 'paused',
      reason: 'owner',
    });
    expect(evaluateBlock({ status: 'paused' }, paid, { expiresAt: now - 1 }, 0, now)).toEqual({
      kind: 'paused',
      reason: 'owner',
    });
    expect(evaluateBlock(active, paid, { expiresAt: now }, 0, now)).toEqual({
      kind: 'expired',
      reason: 'date',
    });
    expect(evaluateBlock(active, paid, { expiresAt: now + 1 }, 0, now)).toBeNull();
    expect(evaluateBlock(active, paid, { scanLimit: 10 }, 10, now)).toEqual({
      kind: 'expired',
      reason: 'limit',
    });
    expect(evaluateBlock(active, paid, { scanLimit: 10 }, 9, now)).toBeNull();
  });
});

describe('unlock cookie', () => {
  const secret = 'test-secret';
  it('round-trips and is bound to the code and the password hash', async () => {
    const token = await createUnlockToken(secret, 'code1', 'pbkdf2$10000$a$b');
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const header = `other=1; qf_unlock=${token}`;
    expect(await isUnlocked(secret, header, 'code1', 'pbkdf2$10000$a$b')).toBe(true);
    expect(await isUnlocked(secret, header, 'code2', 'pbkdf2$10000$a$b')).toBe(false);
    expect(await isUnlocked(secret, header, 'code1', 'pbkdf2$10000$c$d')).toBe(false);
    expect(await isUnlocked('another-secret', header, 'code1', 'pbkdf2$10000$a$b')).toBe(false);
    expect(await isUnlocked(secret, `qf_unlock=${token}x`, 'code1', 'pbkdf2$10000$a$b')).toBe(false);
    expect(await isUnlocked(secret, null, 'code1', 'pbkdf2$10000$a$b')).toBe(false);
  });

  it('accepts any matching value when several cookies share the name', async () => {
    const token = await createUnlockToken(secret, 'code1', 'h');
    expect(cookieValues(`qf_unlock=junk; qf_unlock=${token}`, 'qf_unlock')).toHaveLength(2);
    expect(await isUnlocked(secret, `qf_unlock=junk; qf_unlock=${token}`, 'code1', 'h')).toBe(true);
  });

  it('is host-only, HttpOnly, Lax and scoped to the slug path', () => {
    const c = unlockCookie('tok', 'Ab3_x', true);
    expect(c).toMatch(
      /^qf_unlock=tok; Path=\/Ab3_x; Max-Age=43200; Expires=.+; HttpOnly; SameSite=Lax; Secure$/,
    );
    expect(c).not.toMatch(/Domain=/i);
    expect(unlockCookie('tok', 'abc', false)).not.toMatch(/Secure/);
  });
});

describe('foldLines (RFC 5545 / 6350)', () => {
  it('folds at 75 octets with CRLF + space and never splits UTF-8 characters', () => {
    const long = `DESCRIPTION:${'é'.repeat(100)}`;
    const folded = foldLines(`BEGIN:VEVENT\n${long}\nEND:VEVENT`);
    const lines = folded.split('\r\n');
    expect(lines[0]).toBe('BEGIN:VEVENT');
    expect(lines.at(-1)).toBe('END:VEVENT');
    for (const l of lines) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    // unfolding restores the original line
    expect(folded.replace(/\r\n /g, '').split('\r\n')[1]).toBe(long);
  });

  it('leaves short lines alone', () => {
    expect(foldLines('A:1\r\nB:2')).toBe('A:1\r\nB:2');
  });
});
