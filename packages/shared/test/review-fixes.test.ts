/**
 * Shared-package fixes from the review: all-day iCalendar DTEND (SHARED-ICS-03), canonical destination hosts (SEC-1),
 * and memoised time-zone helpers (SCAN-PERF-06).
 */
import { describe, expect, it } from 'vitest';
import {
  RulesInputSchema,
  buildICalendar,
  canonicalizeUrlHost,
  encodeStaticPayload,
  isValidTimeZone,
  parseContent,
  timeZoneOffsetMs,
} from '../src/index';

const dtend = (text: string) => text.split(/\r?\n/).find((l) => l.startsWith('DTEND')) ?? null;

describe('all-day events: DTEND is exclusive (RFC 5545)', () => {
  const ics = (start: string, end?: string) =>
    buildICalendar(parseContent('event', { title: 'Fest', start, ...(end ? { end } : {}) }), { uid: 'u@x', now: 0 });

  it('a 3-day festival ends the day after its last day', () => {
    const text = ics('2026-07-18', '2026-07-20');
    expect(text).toContain('DTSTART;VALUE=DATE:20260718');
    expect(dtend(text)).toBe('DTEND;VALUE=DATE:20260721');
  });

  it('a one-day event is never zero-length (end = start, or no end)', () => {
    expect(dtend(ics('2026-07-18', '2026-07-18'))).toBe('DTEND;VALUE=DATE:20260719');
    expect(dtend(ics('2026-07-18'))).toBe('DTEND;VALUE=DATE:20260719');
  });

  it('rolls over months and years', () => {
    expect(dtend(ics('2026-12-30', '2026-12-31'))).toBe('DTEND;VALUE=DATE:20270101');
    expect(dtend(ics('2028-02-28', '2028-02-29'))).toBe('DTEND;VALUE=DATE:20280301');
  });

  it('static event QR payloads get the same DTEND; timed events are unchanged', () => {
    const payload = encodeStaticPayload('event', parseContent('event', { title: 'Fest', start: '2026-07-18', end: '2026-07-20' }));
    expect(dtend(payload)).toBe('DTEND;VALUE=DATE:20260721');
    const timed = buildICalendar(
      parseContent('event', { title: 'Talk', start: '2026-07-18T18:00Z', end: '2026-07-18T19:00Z' }),
      { uid: 'u@x', now: 0 },
    );
    expect(dtend(timed)).toBe('DTEND:20260718T190000Z');
    const open = buildICalendar(parseContent('event', { title: 'Talk', start: '2026-07-18T18:00Z' }), { uid: 'u@x', now: 0 });
    expect(dtend(open)).toBeNull();
  });
});

describe('canonicalizeUrlHost (SEC-1)', () => {
  it('rewrites encoded / fullwidth / ideographic-dot hosts to what browsers connect to', () => {
    expect(canonicalizeUrlHost('https://%65vil.com/login')).toBe('https://evil.com/login');
    expect(canonicalizeUrlHost('https://evil%2Ecom/x')).toBe('https://evil.com/x');
    expect(canonicalizeUrlHost('https://ｅｖｉｌ.com/login')).toBe('https://evil.com/login');
    expect(canonicalizeUrlHost('https://evil。com/x')).toBe('https://evil.com/x');
    // case-only differences stay as typed (every host check lower-cases anyway)
    expect(canonicalizeUrlHost('https://EVIL.com/Path?Q=%41#Frag')).toBe('https://EVIL.com/Path?Q=%41#Frag');
    expect(canonicalizeUrlHost('https://EVIL%2Ecom/x')).toBe('https://evil.com/x');
    expect(canonicalizeUrlHost('https://bücher.example/')).toBe('https://xn--bcher-kva.example/');
  });

  it('leaves canonical URLs, non-http and unparsable input exactly as typed', () => {
    for (const v of ['https://example.com', 'https://example.com/%65', 'http://a.b:8080/x', 'mailto:a@b.c', 'not a url']) {
      expect(canonicalizeUrlHost(v)).toBe(v);
    }
    // backslash tricks resolve like browsers do (host = evil.com), nothing is invented
    expect(canonicalizeUrlHost('https://evil.com\\@good.com')).toBe('https://evil.com\\@good.com');
  });

  it('content and rule URLs are stored canonical', () => {
    expect(parseContent('url', { url: 'https://%65vil.com/a' }).url).toBe('https://evil.com/a');
    expect(parseContent('url', { url: 'ＥＸＡＭＰＬＥ.com/a' }).url).toBe('https://example.com/a');
    const links = parseContent('links', { title: 't', links: [{ label: 'x', url: 'https://%65vil.com/' }] });
    expect(links.links[0].url).toBe('https://evil.com/');
    const rules = RulesInputSchema.parse({ geo: [{ countries: ['DE'], url: 'https://%65vil.com/de' }] });
    expect(rules.geo?.[0].url).toBe('https://evil.com/de');
  });
});

describe('time-zone helpers stay correct when memoised (SCAN-PERF-06)', () => {
  it('validates zones and computes offsets repeatedly', () => {
    for (let i = 0; i < 3; i++) {
      expect(isValidTimeZone('Europe/Berlin')).toBe(true);
      expect(isValidTimeZone('Not/AZone')).toBe(false);
      expect(timeZoneOffsetMs(Date.UTC(2026, 6, 1), 'Europe/Berlin')).toBe(2 * 3600_000);
      expect(timeZoneOffsetMs(Date.UTC(2026, 0, 1), 'Europe/Berlin')).toBe(3600_000);
    }
    expect(isValidTimeZone('x'.repeat(100))).toBe(false);
  });
});

