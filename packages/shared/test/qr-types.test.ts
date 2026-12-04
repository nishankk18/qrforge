import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import {
  LEGACY_STATIC_TYPE_IDS,
  QR_TYPES,
  QR_TYPE_IDS,
  QR_TYPE_SAMPLES,
  STATIC_TYPE_IDS,
  buildICalendar,
  contentSchemas,
  destinationPreview,
  destinationUrlsOf,
  dynamicTargetUrl,
  encodeStaticPayload,
  fileKeysOf,
  parseContent,
  type QrTypeId,
} from '../src';

describe('QR_TYPES metadata', () => {
  it('defines 20 types with schemas and consistent modes', () => {
    expect(QR_TYPE_IDS).toHaveLength(20);
    for (const id of QR_TYPE_IDS) {
      expect(QR_TYPES[id].id).toBe(id);
      expect(contentSchemas[id]).toBeDefined();
      expect(QR_TYPES[id].modes).toContain(QR_TYPES[id].defaultMode);
      expect(QR_TYPES[id].description.length).toBeGreaterThan(5);
    }
    expect(QR_TYPES.wifi.modes).toEqual(['static']);
    expect(QR_TYPES.pdf.modes).toEqual(['dynamic']);
  });
});

describe('content schemas', () => {
  it.each(QR_TYPE_IDS)('sample content for %s is valid', (id) => {
    const r = contentSchemas[id].safeParse(QR_TYPE_SAMPLES[id]);
    if (!r.success) throw new Error(`${id}: ${JSON.stringify(r.error.issues)}`);
  });

  it('normalises and validates URLs', () => {
    expect(parseContent('url', { url: ' example.com/menu ' }).url).toBe('https://example.com/menu');
    expect(contentSchemas.url.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false);
    expect(contentSchemas.url.safeParse({ url: 'data:text/html,hi' }).success).toBe(false);
    expect(contentSchemas.url.safeParse({ url: '' }).success).toBe(false);
    expect(contentSchemas.url.safeParse({ url: 'https://user:pw@evil.example' }).success).toBe(false);
  });

  it('prefixes parse errors with "content"', () => {
    try {
      parseContent('url', { url: 'ftp://x' });
      throw new Error('should throw');
    } catch (e) {
      expect((e as { issues: { path: unknown[] }[] }).issues[0].path).toEqual(['content', 'url']);
      // Must be a real Error (zod v4's plain ZodError is not), or Hono skips app.onError and the request crashes.
      expect(e).toBeInstanceOf(Error);
      expect(e).toBeInstanceOf(z.ZodError);
    }
  });

  it('requires a WiFi password unless nopass', () => {
    expect(contentSchemas.wifi.safeParse({ ssid: 'Cafe', encryption: 'WPA' }).success).toBe(false);
    expect(contentSchemas.wifi.safeParse({ ssid: 'Cafe', encryption: 'nopass' }).success).toBe(true);
    expect(parseContent('wifi', { ssid: 'Cafe', password: 'x' }).encryption).toBe('WPA');
  });

  it('validates vCard emails & phones and defaults arrays', () => {
    const v = parseContent('vcard', { firstName: 'Ann' });
    expect(v.phones).toEqual([]);
    expect(v.emails).toEqual([]);
    expect(contentSchemas.vcard.safeParse({ firstName: 'Ann', emails: [{ email: 'nope' }] }).success).toBe(
      false,
    );
    expect(
      contentSchemas.vcard.safeParse({ firstName: 'Ann', phones: [{ number: 'call me' }] }).success,
    ).toBe(false);
    expect(contentSchemas.vcard.safeParse({ firstName: '' }).success).toBe(false);
  });

  it('allows mailto/tel buttons on link lists but not javascript:', () => {
    const ok = contentSchemas.links.safeParse({
      title: 'x',
      links: [
        { label: 'Mail', url: 'mailto:a@b.co' },
        { label: 'Call', url: 'tel:+15550100' },
        { label: 'Web', url: 'example.com' },
      ],
    });
    expect(ok.success).toBe(true);
    expect(
      contentSchemas.links.safeParse({ title: 'x', links: [{ label: 'x', url: 'javascript:alert(1)' }] })
        .success,
    ).toBe(false);
  });

  it('accepts only YouTube/Vimeo video links, or an uploaded file', () => {
    expect(
      contentSchemas.video.safeParse({ title: 'v', videoUrl: 'https://vimeo.com/123456789' }).success,
    ).toBe(true);
    expect(
      contentSchemas.video.safeParse({ title: 'v', videoUrl: 'https://example.com/v.mp4' }).success,
    ).toBe(false);
    expect(contentSchemas.video.safeParse({ title: 'v', fileKey: 'o/org/abc.mp4' }).success).toBe(true);
    expect(contentSchemas.video.safeParse({ title: 'v' }).success).toBe(false);
  });

  it('needs coordinates or a query for locations', () => {
    expect(contentSchemas.location.safeParse({}).success).toBe(false);
    expect(contentSchemas.location.safeParse({ lat: 1 }).success).toBe(false);
    expect(contentSchemas.location.safeParse({ lat: 52.5, lng: 13.4 }).success).toBe(true);
    expect(contentSchemas.location.safeParse({ lat: 91, lng: 0 }).success).toBe(false);
  });

  it('checks event end after start and date formats', () => {
    expect(
      contentSchemas.event.safeParse({ title: 'x', start: '2026-05-01T19:00', end: '2026-05-01T18:00' })
        .success,
    ).toBe(false);
    expect(contentSchemas.event.safeParse({ title: 'x', start: 'tomorrow' }).success).toBe(false);
    expect(contentSchemas.event.safeParse({ title: 'x', start: '2026-05-01' }).success).toBe(true);
  });

  it('requires at least one app store link and rejects bad file keys', () => {
    expect(contentSchemas.appstore.safeParse({ appName: 'x' }).success).toBe(false);
    expect(contentSchemas.pdf.safeParse({ fileKey: '../etc/passwd', fileName: 'x.pdf' }).success).toBe(false);
  });

  it('validates hex theme colours', () => {
    expect(parseContent('text', { text: 'hi', theme: '#abc' }).theme).toBe('#AABBCC');
    expect(contentSchemas.text.safeParse({ text: 'hi', theme: 'red' }).success).toBe(false);
  });
});

describe('encodeStaticPayload', () => {
  it('url', () => {
    expect(encodeStaticPayload('url', parseContent('url', { url: 'example.com' }))).toBe(
      'https://example.com',
    );
  });

  it('wifi escapes \\ ; , : " in ssid and password', () => {
    const c = parseContent('wifi', {
      ssid: 'My;Net,"x":1\\',
      password: 'p;a,s:s"\\',
      encryption: 'WPA',
      hidden: true,
    });
    expect(encodeStaticPayload('wifi', c)).toBe(
      'WIFI:T:WPA;S:My\\;Net\\,\\"x\\"\\:1\\\\;P:p\\;a\\,s\\:s\\"\\\\;H:true;;',
    );
  });

  it('wifi without password', () => {
    const c = parseContent('wifi', { ssid: 'Open', encryption: 'nopass', password: 'ignored' });
    expect(encodeStaticPayload('wifi', c)).toBe('WIFI:T:nopass;S:Open;;');
  });

  it('vcard 3.0 with escaping', () => {
    const c = parseContent('vcard', {
      firstName: 'Ann',
      lastName: 'Kowalski',
      org: 'K, Co; Ltd',
      phones: [{ label: 'mobile', number: '+1 (555) 010-0200' }],
      emails: [{ label: 'work', email: 'ann@example.com' }],
      website: 'example.com',
      address: { street: '12 Market St', city: 'Springfield', country: 'USA' },
      note: 'Line 1\nLine 2',
    });
    const out = encodeStaticPayload('vcard', c).split('\r\n');
    expect(out[0]).toBe('BEGIN:VCARD');
    expect(out).toContain('VERSION:3.0');
    expect(out).toContain('N:Kowalski;Ann;;;');
    expect(out).toContain('FN:Ann Kowalski');
    expect(out).toContain('ORG:K\\, Co\\; Ltd');
    expect(out).toContain('TEL;TYPE=CELL:+15550100200');
    expect(out).toContain('EMAIL;TYPE=INTERNET,WORK:ann@example.com');
    expect(out).toContain('URL:https://example.com');
    expect(out).toContain('ADR;TYPE=WORK:;;12 Market St;Springfield;;;USA');
    expect(out).toContain('NOTE:Line 1\\nLine 2');
    expect(out[out.length - 1]).toBe('END:VCARD');
  });

  it('vcard as MECARD', () => {
    const c = parseContent('vcard', {
      firstName: 'Ann',
      lastName: 'K',
      phones: [{ number: '+1 555' }],
      note: 'a;b',
    });
    expect(encodeStaticPayload('vcard', c, { vcardFormat: 'mecard' })).toBe(
      'MECARD:N:K\\,Ann;TEL:+1555;NOTE:a\\;b;;',
    );
  });

  it('event → VEVENT (floating, all-day, UTC)', () => {
    const floating = encodeStaticPayload(
      'event',
      parseContent('event', {
        title: 'Fest, 2026',
        start: '2026-07-18T18:00',
        end: '2026-07-18T23:30',
        location: 'Square; North',
      }),
    );
    expect(floating.split('\r\n')).toEqual([
      'BEGIN:VEVENT',
      'SUMMARY:Fest\\, 2026',
      'DTSTART:20260718T180000',
      'DTEND:20260718T233000',
      'LOCATION:Square\\; North',
      'END:VEVENT',
    ]);
    const allDay = encodeStaticPayload('event', parseContent('event', { title: 'Day', start: '2026-07-18' }));
    expect(allDay).toContain('DTSTART;VALUE=DATE:20260718');
    const utc = encodeStaticPayload(
      'event',
      parseContent('event', { title: 'U', start: '2026-07-18T18:00:00+02:00' }),
    );
    expect(utc).toContain('DTSTART:20260718T160000Z');
  });

  it('event wall times with a tz → UTC basic format (DST-aware)', () => {
    const summer = encodeStaticPayload(
      'event',
      parseContent('event', {
        title: 'S',
        start: '2026-07-18T18:00',
        end: '2026-07-18T23:30',
        tz: 'Europe/Berlin',
      }),
    );
    expect(summer).toContain('DTSTART:20260718T160000Z');
    expect(summer).toContain('DTEND:20260718T213000Z');
    const winter = encodeStaticPayload(
      'event',
      parseContent('event', { title: 'W', start: '2026-01-10T09:30', tz: 'America/New_York' }),
    );
    expect(winter).toContain('DTSTART:20260110T143000Z');
    expect(contentSchemas.event.safeParse({ title: 'x', start: '2026-05-01T19:00', tz: 'Mars/Base' }).success).toBe(
      false,
    );
    // end-after-start is checked in the event's own zone
    expect(
      contentSchemas.event.safeParse({
        title: 'x',
        start: '2026-05-01T19:00',
        end: '2026-05-01T20:00',
        tz: 'Asia/Tokyo',
      }).success,
    ).toBe(true);
  });

  it('email → mailto with encoded subject/body', () => {
    const c = parseContent('email', {
      to: 'hello@example.com',
      subject: 'Hi & bye?',
      body: 'Line 1\nLine 2 ü',
    });
    expect(encodeStaticPayload('email', c)).toBe(
      'mailto:hello@example.com?subject=Hi%20%26%20bye%3F&body=Line%201%0ALine%202%20%C3%BC',
    );
    expect(encodeStaticPayload('email', parseContent('email', { to: 'a@b.co' }))).toBe('mailto:a@b.co');
  });

  it('sms → SMSTO', () => {
    expect(
      encodeStaticPayload('sms', parseContent('sms', { number: '+1 555-0100', message: 'JOIN: now' })),
    ).toBe('SMSTO:+15550100:JOIN: now');
    expect(encodeStaticPayload('sms', parseContent('sms', { number: '555 0100' }))).toBe('SMSTO:5550100:');
  });

  it('phone → tel', () => {
    expect(encodeStaticPayload('phone', parseContent('phone', { number: '+44 (20) 7946 0958' }))).toBe(
      'tel:+442079460958',
    );
  });

  it('text is raw', () => {
    expect(encodeStaticPayload('text', parseContent('text', { text: 'Hello; world' }))).toBe('Hello; world');
  });

  it('location → geo', () => {
    expect(encodeStaticPayload('location', parseContent('location', { lat: 52.52, lng: 13.405 }))).toBe(
      'geo:52.52,13.405',
    );
    expect(
      encodeStaticPayload('location', parseContent('location', { query: 'Market Square, Springfield' })),
    ).toBe('geo:0,0?q=Market%20Square%2C%20Springfield');
  });

  it('whatsapp → wa.me digits only', () => {
    expect(
      encodeStaticPayload(
        'whatsapp',
        parseContent('whatsapp', { number: '+1 (555) 010-0200', message: 'Hi there!' }),
      ),
    ).toBe('https://wa.me/15550100200?text=Hi%20there!');
  });

  it('every static type encodes its sample (legacy static link types too); types that never were static throw', () => {
    // Static modes (2026-09-27): wifi only static; vcard, event, text both; the link types are dynamic-only now but
    // their existing static codes keep their payload, so the encoder still handles them.
    expect([...STATIC_TYPE_IDS].sort()).toEqual(['event', 'text', 'vcard', 'wifi']);
    const encodable = new Set<QrTypeId>([...STATIC_TYPE_IDS, ...LEGACY_STATIC_TYPE_IDS]);
    for (const id of QR_TYPE_IDS as readonly QrTypeId[]) {
      const content = parseContent(id, QR_TYPE_SAMPLES[id]);
      if (encodable.has(id)) expect(encodeStaticPayload(id, content).length).toBeGreaterThan(3);
      else expect(() => encodeStaticPayload(id, content)).toThrow(/no static mode/);
    }
  });
});

describe('dynamic targets & introspection', () => {
  it('adds UTM only to url type', () => {
    const url = dynamicTargetUrl('url', parseContent('url', { url: 'https://example.com/?a=1' }), {
      source: 'qr',
      campaign: 'spring',
    });
    expect(url).toBe('https://example.com/?a=1&utm_source=qr&utm_campaign=spring');
    expect(dynamicTargetUrl('menu', parseContent('menu', QR_TYPE_SAMPLES.menu))).toBeNull();
    expect(dynamicTargetUrl('sms', parseContent('sms', { number: '+1 555', message: 'a b' }))).toBe(
      'sms:+1555?body=a%20b',
    );
    expect(dynamicTargetUrl('location', parseContent('location', { lat: 1, lng: 2 }))).toBe(
      'https://www.google.com/maps/search/?api=1&query=1%2C2',
    );
  });

  it('destinationPreview never throws', () => {
    for (const id of QR_TYPE_IDS) {
      expect(typeof destinationPreview(id, QR_TYPE_SAMPLES[id])).toBe('string');
      expect(typeof destinationPreview(id, null)).toBe('string');
    }
    expect(destinationPreview('images', QR_TYPE_SAMPLES.images)).toBe('Our space · 2 images');
  });

  it('collects file keys and destination URLs', () => {
    expect(fileKeysOf('mp3', { fileKey: 'o/a/1.mp3', coverKey: 'o/a/2.jpg' })).toEqual([
      'o/a/1.mp3',
      'o/a/2.jpg',
    ]);
    expect(destinationUrlsOf('links', QR_TYPE_SAMPLES.links)).toEqual(['https://example.com/book']);
  });

  it('builds a full iCalendar document', () => {
    const ics = buildICalendar(parseContent('event', QR_TYPE_SAMPLES.event), { uid: 'abc@qrforge', now: 0 });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('UID:abc@qrforge');
    expect(ics).toContain('DTSTAMP:19700101T000000Z');
  });
});
