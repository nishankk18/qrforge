import { QR_TYPE_IDS, QR_TYPE_SAMPLES, contentSchemas } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  emptyContent,
  getIn,
  moveItem,
  parsePath,
  pathKey,
  removeItem,
  setIn,
  validateContent,
} from '../src/app/components/content/model';

describe('emptyContent', () => {
  it.each(QR_TYPE_IDS)('%s: returns a fresh object whose keys the schema knows', (type) => {
    const a = emptyContent(type);
    const b = emptyContent(type);
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    // Mutating one result must never leak into the next wizard run.
    (a as Record<string, unknown>).__probe = 1;
    expect(emptyContent(type)).not.toHaveProperty('__probe');
    // Every default key is part of the type's schema (zod objects would silently strip unknown keys).
    const shape = (contentSchemas[type] as unknown as { shape?: Record<string, unknown> }).shape;
    expect(shape).toBeDefined();
    const schemaKeys = Object.keys(shape ?? {});
    for (const k of Object.keys(b)) expect(schemaKeys).toContain(k);
  });

  it.each(QR_TYPE_IDS)('%s: is not valid yet and reports dotted-path errors', (type) => {
    const r = validateContent(type, emptyContent(type));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const keys = Object.keys(r.errors);
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) {
      expect(k).toMatch(/^(_form|[A-Za-z]+(\.[A-Za-z0-9]+)*)$/);
      expect(typeof r.errors[k]).toBe('string');
      expect(r.errors[k].length).toBeGreaterThan(0);
    }
  });

  it.each(QR_TYPE_IDS)('%s: defaults + sample content validate', (type) => {
    const r = validateContent(type, { ...emptyContent(type), ...(QR_TYPE_SAMPLES[type] as Record<string, unknown>) });
    if (!r.ok) throw new Error(`${type}: ${JSON.stringify(r.errors)}`);
    expect(r.ok).toBe(true);
  });

  it('event defaults to the local time zone', () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(emptyContent('event').tz).toBe(tz);
  });
});

describe('validateContent', () => {
  it('normalises URLs (auto https://)', () => {
    const r = validateContent('url', { url: 'example.com/menu' });
    expect(r).toEqual({ ok: true, content: { url: 'https://example.com/menu' } });
  });

  it('rejects unsafe URLs with a message on the field', () => {
    const r = validateContent('url', { url: 'javascript:alert(1)' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.url).toBeTruthy();
  });

  it('keys repeatable-row errors by dotted path', () => {
    const r = validateContent('links', { title: 'Cafe', links: [{ label: 'Ok', url: 'https://a.example' }, { label: '', url: 'javascript:x' }] });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors['links.1.label']).toBeTruthy();
    expect(r.errors['links.1.url']).toBeTruthy();
    expect(r.errors['links.0.url']).toBeUndefined();
  });

  it('ignores blank vCard rows but keeps error paths pointing at the visible row', () => {
    const r = validateContent('vcard', {
      firstName: 'Ann',
      phones: [
        { label: 'Mobile', number: '' },
        { label: 'Work', number: 'call me' },
      ],
      emails: [{ label: 'Work', email: '' }],
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors)).toEqual(['phones.1.number']);

    const ok = validateContent('vcard', {
      ...emptyContent('vcard'),
      firstName: 'Ann',
      phones: [
        { label: 'Mobile', number: '' },
        { label: 'Work', number: '+1 555 010 0200' },
      ],
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.content.phones).toEqual([{ label: 'Work', number: '+1 555 010 0200' }]);
      expect(ok.content.emails).toEqual([]);
    }
  });

  it('ignores blank menu items and remaps nested indices', () => {
    const r = validateContent('menu', {
      businessName: 'Cafe',
      sections: [
        { name: 'Starters', items: [{ name: 'Soup', price: '5' }] },
        { name: 'Mains', items: [{ name: '', description: '', price: '' }, { name: '', price: '12' }] },
      ],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors)).toEqual(['sections.1.items.1.name']);
  });

  it('cleans menu tags and requires a section name', () => {
    const r = validateContent('menu', {
      businessName: 'Cafe',
      sections: [{ name: 'Mains', items: [{ name: 'Soup', tags: ['vegan', ' ', ''] }] }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.content.sections as { items: { tags?: string[] }[] }[])[0].items[0].tags).toEqual(['vegan']);
    const bad = validateContent('menu', { businessName: 'Cafe', sections: [{ name: '', items: [] }] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors['sections.0.name']).toBeTruthy();
  });

  it('drops empty optional file keys and theme', () => {
    const r = validateContent('links', {
      title: 'Cafe',
      avatarKey: '',
      theme: '',
      links: [{ label: 'Book', url: 'example.com/book' }],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.content).not.toHaveProperty('avatarKey');
      expect(r.content).not.toHaveProperty('theme');
    }
  });

  it('upper-cases a valid theme colour', () => {
    const r = validateContent('text', { text: 'Hello', theme: '#1f6f50' });
    expect(r.ok && r.content.theme).toBe('#1F6F50');
  });

  it('converts typed coordinates to numbers', () => {
    const r = validateContent('location', { lat: '51.5007', lng: '-0,1246' });
    expect(r).toEqual({ ok: true, content: { lat: 51.5007, lng: -0.1246 } });
    const none = validateContent('location', { query: '', lat: '', lng: 'abc' });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.errors.query).toBeTruthy();
  });

  it('wifi needs a password unless the network is open', () => {
    const open = validateContent('wifi', { ssid: 'Guest', encryption: 'nopass', password: '' });
    expect(open.ok).toBe(true);
    const locked = validateContent('wifi', { ssid: 'Guest', encryption: 'WPA', password: '' });
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.errors.password).toBeTruthy();
  });

  it('event end must be after the start', () => {
    const r = validateContent('event', { title: 'Fest', start: '2026-07-18T18:00', end: '2026-07-18T17:00', tz: 'UTC' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.end).toBeTruthy();
  });

  it('video accepts a YouTube link or an upload, not neither', () => {
    expect(validateContent('video', { title: 'V', videoUrl: 'youtu.be/dQw4w9WgXcQ' }).ok).toBe(true);
    expect(validateContent('video', { title: 'V', videoUrl: '', fileKey: 'o/org/v.mp4' }).ok).toBe(true);
    const r = validateContent('video', { title: 'V', videoUrl: '', fileKey: '' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.videoUrl).toBeTruthy();
  });

  it('pdf without an upload asks for the file', () => {
    const r = validateContent('pdf', emptyContent('pdf'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.fileKey).toBe('Upload a file');
  });

  it('whatsapp needs the full international number', () => {
    const r = validateContent('whatsapp', { number: '0123', message: '' });
    expect(r.ok).toBe(false);
    expect(validateContent('whatsapp', { number: '+44 7700 900123' }).ok).toBe(true);
  });
});

describe('path helpers', () => {
  it('pathKey / parsePath round-trip', () => {
    expect(pathKey(['links', 0, 'url'])).toBe('links.0.url');
    expect(pathKey([])).toBe('_form');
    expect(parsePath('sections.2.items.10.name')).toEqual(['sections', 2, 'items', 10, 'name']);
  });

  it('setIn is immutable, creates containers and deletes on undefined', () => {
    const src = { a: { b: [1, 2] }, keep: true };
    const next = setIn(src, 'a.b.1', 9);
    expect(next).toEqual({ a: { b: [1, 9] }, keep: true });
    expect(src.a.b).toEqual([1, 2]);
    expect(next.a).not.toBe(src.a);
    expect(setIn({}, 'x.0.y', 'v')).toEqual({ x: [{ y: 'v' }] });
    expect(setIn({ photoKey: 'k', name: 'n' }, 'photoKey', undefined)).toEqual({ name: 'n' });
    expect(getIn(next, 'a.b.1')).toBe(9);
    expect(getIn(next, 'a.zz.1')).toBeUndefined();
  });

  it('moveItem / removeItem', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b'], 1, 5)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
    expect(removeItem(['a', 'b', 'c'], 1)).toEqual(['a', 'c']);
  });
});
