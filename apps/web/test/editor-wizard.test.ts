import { PLANS, QR_TYPES, QR_TYPE_IDS } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  MODE_COPY,
  WIZARD_STEPS,
  effectiveMode,
  mapApiFieldErrors,
  pickDefaultMode,
  quotaText,
  remainingCodes,
  singleModeInfo,
  suggestName,
} from '../src/app/pages/editor/wizard';

function me(plan: keyof typeof PLANS, dynamicCodes: number, staticCodes: number) {
  return { plan: { plan, limits: PLANS[plan].limits }, usage: { dynamicCodes, staticCodes } };
}

describe('quota', () => {
  it('counts what is left (null = unlimited)', () => {
    expect(remainingCodes(me('starter', 1, 10), 'dynamic')).toBe(1);
    expect(remainingCodes(me('starter', 5, 10), 'dynamic')).toBe(0);
    expect(remainingCodes(me('professional', 5, 10_000), 'static')).toBeNull();
    expect(quotaText(me('advanced', 2, 0), 'dynamic')).toBe('48 of 50 dynamic codes left');
    expect(quotaText(me('professional', 2, 0), 'static')).toBe('Unlimited static codes');
  });
});

describe('pickDefaultMode', () => {
  it('uses the type default while there is room', () => {
    expect(pickDefaultMode('url', me('starter', 0, 0))).toBe('dynamic');
    expect(pickDefaultMode('wifi', me('starter', 0, 0))).toBe('static');
    expect(pickDefaultMode('email', me('starter', 0, 0))).toBe('dynamic');
    expect(pickDefaultMode('vcard', me('starter', 0, 0))).toBe('dynamic');
    expect(pickDefaultMode('text', me('starter', 0, 0))).toBe('static');
  });

  it('switches to the other mode when the default one is used up, where the type offers both', () => {
    expect(pickDefaultMode('vcard', me('starter', 2, 0))).toBe('static');
    expect(pickDefaultMode('event', me('starter', 2, 0))).toBe('static');
    expect(pickDefaultMode('text', me('starter', 0, 100))).toBe('dynamic');
    // both used up → keep the default
    expect(pickDefaultMode('vcard', me('starter', 2, 100))).toBe('dynamic');
  });

  it('never picks static for link types, which are dynamic-only (the wizard then explains the limit)', () => {
    for (const type of ['url', 'email', 'sms', 'phone', 'location', 'whatsapp', 'pdf'] as const) {
      expect(pickDefaultMode(type, me('starter', 2, 0)), type).toBe('dynamic');
    }
    expect(pickDefaultMode('wifi', me('starter', 0, 100))).toBe('static');
  });

  it('replaces a mode the type does not offer with its only one', () => {
    expect(effectiveMode('url', 'static')).toBe('dynamic');
    expect(effectiveMode('phone', 'static')).toBe('dynamic');
    expect(effectiveMode('wifi', 'dynamic')).toBe('static');
    expect(effectiveMode('vcard', 'static')).toBe('static');
    expect(effectiveMode('text', 'dynamic')).toBe('dynamic');
  });
});

describe('static or dynamic in the wizard', () => {
  it('only asks for vCard, event and text codes', () => {
    const asked = QR_TYPE_IDS.filter((t) => singleModeInfo(t) === null);
    expect(asked).toEqual(['vcard', 'event', 'text']);
  });

  it('explains that link types are dynamic and where static is still possible', () => {
    const url = singleModeInfo('url');
    expect(url).toEqual({
      mode: 'dynamic',
      title: 'Website URL codes are dynamic',
      body: 'They open a short link, so you can change where they lead at any time without reprinting, and see how many people scan them. Works while your plan is active.',
      note: 'Static codes are only available for WiFi, vCard, event and text codes.',
    });
    for (const type of ['email', 'sms', 'phone', 'location', 'whatsapp'] as const) {
      const info = singleModeInfo(type);
      expect(info?.mode, type).toBe('dynamic');
      expect(info?.title).toBe(`${QR_TYPES[type].label} codes are dynamic`);
      expect(info?.note).toBe(url?.note);
    }
    // hosted pages
    expect(singleModeInfo('menu')?.body).toBe(
      'They open a page we host for you, so you can change it at any time without reprinting. Works while your plan is active.',
    );
    expect(singleModeInfo('menu')?.note).toBe(
      'Static codes are only available for WiFi, vCard, event and text codes.',
    );
  });

  it('explains that WiFi codes are always static and keep working, without claiming the password never reaches us', () => {
    expect(singleModeInfo('wifi')).toEqual({
      mode: 'static',
      title: 'WiFi codes are static',
      body: 'Scanning it never goes through our servers, so the code keeps working even if your plan ends. The network name and password are saved with the code in your workspace, so you can download it again later.',
      note: null,
    });
    // the details ARE saved with the code (workspace database, data export): never say they don't touch our servers
    expect(singleModeInfo('wifi')?.body).not.toMatch(
      /never (touch|reach)(es)? our servers|never on our servers/,
    );
  });

  it('describes both choices honestly', () => {
    expect(MODE_COPY.dynamic.body).toMatch(/Works while your plan is active\.$/);
    expect(MODE_COPY.static.body).toContain('nobody can switch it off');
  });
});

describe('suggestName', () => {
  it('derives a helpful name from the content', () => {
    expect(suggestName('url', { url: 'https://www.example.com/menu' })).toBe('example.com');
    expect(suggestName('url', { url: 'shop.example.org' })).toBe('shop.example.org');
    expect(suggestName('menu', { businessName: 'Cafe Aurora' })).toBe('Cafe Aurora');
    expect(suggestName('vcard', { firstName: 'Ann', lastName: 'Lee' })).toBe('Ann Lee');
    expect(suggestName('wifi', { ssid: 'Aurora Guest' })).toBe('WiFi Aurora Guest');
  });

  it('falls back to the type label', () => {
    expect(suggestName('vcard', {})).toBe('vCard code');
    expect(suggestName('links', {})).toBe('Link list code');
    expect(suggestName('url', { url: '' })).toBe('Website URL code');
    expect(suggestName('text', { text: 'x'.repeat(200) }).length).toBeLessThanOrEqual(60);
  });
});

describe('mapApiFieldErrors', () => {
  it('splits content, name and other errors', () => {
    expect(
      mapApiFieldErrors({
        'content.links.0.url': 'Bad link',
        content: 'Invalid content',
        name: 'Give your code a name',
        'design.frame.text': 'Too long',
      }),
    ).toEqual({
      content: { 'links.0.url': 'Bad link', _form: 'Invalid content' },
      name: 'Give your code a name',
      shortLink: {},
      other: ['Too long'],
    });
    expect(mapApiFieldErrors(undefined)).toEqual({ content: {}, shortLink: {}, other: [] });
  });

  it('puts custom-domain and custom-ending errors next to the short-link fields', () => {
    expect(
      mapApiFieldErrors({
        slug: 'This short link is already taken. Try another one.',
        domainId: 'qr.brand.com is not connected yet. Finish the DNS setup first.',
      }),
    ).toEqual({
      content: {},
      shortLink: {
        slug: 'This short link is already taken. Try another one.',
        domainId: 'qr.brand.com is not connected yet. Finish the DNS setup first.',
      },
      other: [],
    });
  });

  it('has the four wizard steps in order', () => {
    expect(WIZARD_STEPS.map((s) => s.label)).toEqual(['Type', 'Content', 'Design', 'Download']);
  });
});
