import { describe, expect, it } from 'vitest';
import {
  buildUtmPreviewUrl,
  emptyUtmForm,
  tidyUtmValue,
  toTrackingInput,
  trackingToForm,
  utmKeysInUrl,
} from '../src/app/components/tracking/tracking';

describe('buildUtmPreviewUrl', () => {
  it('appends filled UTM fields to the destination', () => {
    expect(
      buildUtmPreviewUrl('https://example.com/menu', { ...emptyUtmForm(), source: 'flyer', medium: 'print' }),
    ).toBe('https://example.com/menu?utm_source=flyer&utm_medium=print');
  });

  it('normalises scheme-less URLs and keeps existing params', () => {
    expect(buildUtmPreviewUrl('example.com/a?x=1', { campaign: 'spring sale' })).toBe(
      'https://example.com/a?x=1&utm_campaign=spring+sale',
    );
  });

  it('keeps UTM tags already in the link (they win)', () => {
    expect(
      buildUtmPreviewUrl('https://example.com/?utm_source=site', { source: 'flyer', medium: 'qr' }),
    ).toBe('https://example.com/?utm_source=site&utm_medium=qr');
    expect(utmKeysInUrl('https://example.com/?utm_source=site')).toEqual(['source']);
    expect(utmKeysInUrl('nope nope')).toEqual([]);
  });

  it('returns the plain URL when no tags are set and null for unusable URLs', () => {
    expect(buildUtmPreviewUrl('https://example.com', emptyUtmForm())).toBe('https://example.com');
    expect(buildUtmPreviewUrl('', { source: 'x' })).toBeNull();
    expect(buildUtmPreviewUrl('javascript:alert(1)', { source: 'x' })).toBeNull();
    expect(buildUtmPreviewUrl(null, { source: 'x' })).toBeNull();
  });

  it('tidies values', () => {
    expect(tidyUtmValue('  Spring Sale 2026 ')).toBe('spring_sale_2026');
  });
});

describe('tracking form', () => {
  it('maps saved values to the form', () => {
    const f = trackingToForm({ source: 'flyer' }, { googleTagId: 'G-ABC123' });
    expect(f.utm).toEqual({ source: 'flyer', medium: '', campaign: '', term: '', content: '' });
    expect(f.metaPixelId).toBe('');
    expect(f.googleTagId).toBe('G-ABC123');
    expect(trackingToForm(null, null).utm.source).toBe('');
  });

  it('returns nulls for empty groups (clears them)', () => {
    expect(toTrackingInput(trackingToForm(null, null), { utmAllowed: true })).toEqual({
      ok: true,
      utm: null,
      pixels: null,
    });
  });

  it('validates pixels and upper-cases Google tag ids', () => {
    const ok = toTrackingInput(
      {
        utm: { ...emptyUtmForm(), source: ' flyer ' },
        metaPixelId: '1234567890',
        googleTagId: 'g-abc123xyz',
      },
      { utmAllowed: true },
    );
    expect(ok).toEqual({
      ok: true,
      utm: { source: 'flyer' },
      pixels: { metaPixelId: '1234567890', googleTagId: 'G-ABC123XYZ' },
    });

    const bad = toTrackingInput(
      { utm: emptyUtmForm(), metaPixelId: '12ab', googleTagId: 'UA-1234' },
      { utmAllowed: true },
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(Object.keys(bad.errors).sort()).toEqual(['pixels.googleTagId', 'pixels.metaPixelId']);
  });

  it('drops UTM for codes that cannot use it', () => {
    const r = toTrackingInput(
      { utm: { ...emptyUtmForm(), source: 'flyer' }, metaPixelId: '', googleTagId: '' },
      { utmAllowed: false },
    );
    expect(r).toEqual({ ok: true, utm: null, pixels: null });
  });

  it('rejects overly long UTM values', () => {
    const r = toTrackingInput(
      { utm: { ...emptyUtmForm(), campaign: 'x'.repeat(101) }, metaPixelId: '', googleTagId: '' },
      { utmAllowed: true },
    );
    expect(r.ok === false && Object.keys(r.errors)).toEqual(['utm.campaign']);
  });
});
