/**
 * Static vs dynamic copy (product rule of 2026-09-27): link types are dynamic-only, static stays for WiFi (always) and
 * vCard, event and text (choice). Static codes can't be switched off by anyone, so the copy about deleting them has to
 * say so. The phrases are derived from the shared type table; these tests pin them to it.
 */
import { QR_TYPES, QR_TYPE_IDS, STATIC_TYPE_IDS, isLegacyStaticType } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  andList,
  choiceTypeIds,
  choiceTypesPhrase,
  deleteForeverMessage,
  isLegacyStatic,
  modeMix,
  onlyModeOf,
  staticOnlyForSentence,
  staticTypesPhrase,
  trashedDescription,
} from '../src/app/lib/codeModes';

describe('which types can be static', () => {
  it('matches the shared type table', () => {
    expect([...STATIC_TYPE_IDS].sort()).toEqual(['event', 'text', 'vcard', 'wifi']);
    expect(choiceTypeIds()).toEqual(['vcard', 'event', 'text']);
    const linkTypes = ['url', 'email', 'sms', 'phone', 'location', 'whatsapp'] as const;
    for (const t of linkTypes) expect(QR_TYPES[t].modes, t).toEqual(['dynamic']);
  });

  it('names them in plain words', () => {
    expect(staticTypesPhrase()).toBe('WiFi, vCard, event and text');
    expect(choiceTypesPhrase()).toBe('vCard, event and text');
    expect(staticOnlyForSentence()).toBe(
      'Static codes are only available for WiFi, vCard, event and text codes.',
    );
    expect(andList([])).toBe('');
    expect(andList(['a'])).toBe('a');
    expect(andList(['a', 'b'])).toBe('a and b');
    expect(andList(['a', 'b', 'c'])).toBe('a, b and c');
  });

  it('knows the only mode of single-mode types', () => {
    expect(onlyModeOf('url')).toBe('dynamic');
    expect(onlyModeOf('whatsapp')).toBe('dynamic');
    expect(onlyModeOf('menu')).toBe('dynamic');
    expect(onlyModeOf('wifi')).toBe('static');
    expect(onlyModeOf('vcard')).toBeNull();
    expect(onlyModeOf('text')).toBeNull();
  });

  it('flags static codes of link types made before the rule (and agrees with the shared list)', () => {
    expect(isLegacyStatic({ type: 'url', mode: 'static' })).toBe(true);
    expect(isLegacyStatic({ type: 'phone', mode: 'static' })).toBe(true);
    expect(isLegacyStatic({ type: 'url', mode: 'dynamic' })).toBe(false);
    expect(isLegacyStatic({ type: 'wifi', mode: 'static' })).toBe(false);
    expect(isLegacyStatic({ type: 'vcard', mode: 'static' })).toBe(false);
    for (const type of QR_TYPE_IDS) {
      expect(isLegacyStatic({ type, mode: 'static' }), type).toBe(isLegacyStaticType(type));
    }
  });
});

describe('deleting codes says what really happens', () => {
  it('counts the modes (unknown = dynamic)', () => {
    expect(modeMix([{ mode: 'static' }, { mode: 'dynamic' }, {}])).toEqual({ dynamic: 2, static: 1 });
    expect(modeMix([])).toEqual({ dynamic: 0, static: 0 });
  });

  it('trash toast: dynamic codes stop, static codes keep working', () => {
    expect(trashedDescription({ dynamic: 2, static: 0 }, 30)).toBe(
      'Codes in the trash stop working. You can restore them for 30 days.',
    );
    expect(trashedDescription({ dynamic: 0, static: 1 }, 30)).toBe(
      'Printed static codes keep working, because their data is inside the pattern. You can restore them for 30 days.',
    );
    expect(trashedDescription({ dynamic: 1, static: 1 }, 30)).toBe(
      'Dynamic codes in the trash stop working. Printed static codes keep working, because their data is inside the pattern. You can restore them for 30 days.',
    );
  });

  it('delete forever: never claims a static code stops working', () => {
    expect(deleteForeverMessage({ dynamic: 1, static: 0 })).toBe(
      'Printed copies will stop working and all scan data is removed. This cannot be undone.',
    );
    expect(deleteForeverMessage({ dynamic: 0, static: 1 })).toBe(
      'It is removed from your dashboard, but printed copies keep working: a static code holds its data inside the pattern, so nobody can switch it off. This cannot be undone.',
    );
    expect(deleteForeverMessage({ dynamic: 0, static: 3 })).toMatch(
      /^They are removed from your dashboard, but printed copies keep working/,
    );
    expect(deleteForeverMessage({ dynamic: 2, static: 2 })).toBe(
      'Printed dynamic codes will stop working and their scan data is removed. Printed static codes keep working, because their data is inside the pattern. This cannot be undone.',
    );
  });
});
