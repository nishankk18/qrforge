import { PASSWORD_MIN, type PublicRules } from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import {
  comparableRulesForm,
  defaultVariants,
  describeRules,
  emptyGeoRule,
  emptyLangRule,
  emptyWindow,
  evenWeights,
  localInputToMs,
  msToLocalInput,
  parseWholeNumber,
  rulesToForm,
  toRulesInput,
  type RulesFormState,
} from '../src/app/components/rules/rulesForm';

const ALL = { passwordExpiry: true, smartRedirects: true };
const NOW = Date.UTC(2026, 8, 26, 12, 0); // 2026-09-26 12:00 UTC

function form(patch: Partial<RulesFormState> = {}): RulesFormState {
  return { ...rulesToForm(null, 'UTC'), ...patch };
}

describe('time helpers', () => {
  it('round-trips datetime-local values in a time zone', () => {
    const ms = Date.UTC(2026, 6, 18, 16, 0); // 18:00 in Berlin (CEST, +2)
    expect(msToLocalInput(ms, 'Europe/Berlin')).toBe('2026-07-18T18:00');
    expect(localInputToMs('2026-07-18T18:00', 'Europe/Berlin')).toBe(ms);
    expect(msToLocalInput(ms, 'UTC')).toBe('2026-07-18T16:00');
    expect(localInputToMs('2026-07-18T16:00', 'UTC')).toBe(ms);
  });

  it('rejects malformed values', () => {
    expect(localInputToMs('', 'UTC')).toBeNaN();
    expect(localInputToMs('2026-13-01T10:00', 'UTC')).toBeNaN();
    expect(localInputToMs('tomorrow', 'UTC')).toBeNaN();
  });

  it('parses whole numbers with separators', () => {
    expect(parseWholeNumber('1,000')).toBe(1000);
    expect(parseWholeNumber(' 25 ')).toBe(25);
    expect(parseWholeNumber('2.5')).toBeNaN();
    expect(parseWholeNumber('-3')).toBeNaN();
  });

  it('splits weights evenly to 100', () => {
    expect(evenWeights(2)).toEqual([50, 50]);
    expect(evenWeights(3)).toEqual([34, 33, 33]);
    expect(evenWeights(3).reduce((a, b) => a + b)).toBe(100);
    expect(evenWeights(0)).toEqual([]);
  });
});

describe('rulesToForm', () => {
  it('maps saved rules into editable strings', () => {
    const rules: PublicRules = {
      hasPassword: true,
      expiresAt: Date.UTC(2026, 11, 31, 23, 30),
      scanLimit: 500,
      schedule: {
        tz: 'Europe/Berlin',
        windows: [{ days: [5, 1], start: '09:00', end: '17:00', url: 'https://a.example' }],
      },
      geo: [{ countries: ['DE', 'AT'], url: 'https://de.example' }],
      device: { ios: 'https://ios.example' },
      lang: [{ langs: ['fr'], url: 'https://fr.example' }],
      ab: {
        variants: [
          { url: 'https://a.example', weight: 70 },
          { url: 'https://b.example', weight: 30 },
        ],
      },
    };
    const f = rulesToForm(rules, 'UTC');
    expect(f.expiryEnabled).toBe(true);
    expect(f.expiresLocal).toBe('2026-12-31T23:30');
    expect(f.scanLimit).toBe('500');
    expect(f.hasPassword).toBe(true);
    expect(f.passwordAction).toBe('keep');
    expect(f.scheduleTz).toBe('Europe/Berlin');
    expect(f.windows[0].days).toEqual([1, 5]);
    expect(f.geo[0].countries).toEqual(['DE', 'AT']);
    expect(f.device).toEqual({ ios: 'https://ios.example', android: '', desktop: '' });
    expect(f.variants.map((v) => v.weight)).toEqual(['70', '30']);
  });

  it('is stable for comparisons regardless of row keys', () => {
    const a = rulesToForm(
      { hasPassword: false, geo: [{ countries: ['US'], url: 'https://x.example' }] },
      'UTC',
    );
    const b = rulesToForm(
      { hasPassword: false, geo: [{ countries: ['US'], url: 'https://x.example' }] },
      'UTC',
    );
    expect(a.geo[0].key).not.toBe(b.geo[0].key);
    expect(JSON.stringify(comparableRulesForm(a))).toBe(JSON.stringify(comparableRulesForm(b)));
  });
});

describe('toRulesInput', () => {
  it('clears every allowed group when nothing is enabled', () => {
    const r = toRulesInput(form(), { permissions: ALL, tz: 'UTC', now: NOW });
    expect(r).toEqual({
      ok: true,
      rules: { expiresAt: null, scanLimit: null, schedule: null, geo: [], device: null, lang: [], ab: null },
    });
  });

  it('omits groups the plan does not allow (so stored rules are never wiped)', () => {
    const r = toRulesInput(form({ scanLimitEnabled: true, scanLimit: '10' }), {
      permissions: { passwordExpiry: true, smartRedirects: false },
      tz: 'UTC',
      now: NOW,
    });
    expect(r.ok && r.rules).toEqual({ expiresAt: null, scanLimit: 10 });
    const none = toRulesInput(form(), {
      permissions: { passwordExpiry: false, smartRedirects: false },
      now: NOW,
    });
    expect(none).toEqual({ ok: true, rules: {} });
  });

  it('converts expiry in the chosen time zone and requires a future time', () => {
    const ok = toRulesInput(form({ expiryEnabled: true, expiresLocal: '2026-10-01T09:00' }), {
      permissions: ALL,
      tz: 'Europe/Berlin',
      now: NOW,
    });
    expect(ok.ok && ok.rules.expiresAt).toBe(Date.UTC(2026, 9, 1, 7, 0));

    const past = toRulesInput(form({ expiryEnabled: true, expiresLocal: '2026-01-01T09:00' }), {
      permissions: ALL,
      tz: 'UTC',
      now: NOW,
    });
    expect(past).toEqual({ ok: false, errors: { expiresAt: 'Pick a time in the future' } });

    // an unchanged, already-passed expiry may be kept
    const kept = toRulesInput(form({ expiryEnabled: true, expiresLocal: '2026-01-01T09:00' }), {
      permissions: ALL,
      tz: 'UTC',
      now: NOW,
      initialExpiresAt: Date.UTC(2026, 0, 1, 9, 0),
    });
    expect(kept.ok).toBe(true);

    const missing = toRulesInput(form({ expiryEnabled: true, expiresLocal: '' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(missing.ok === false && missing.errors.expiresAt).toBe('Pick a date and time');
  });

  it('validates the scan limit', () => {
    const bad = toRulesInput(form({ scanLimitEnabled: true, scanLimit: '0' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(bad.ok === false && bad.errors.scanLimit).toMatch(/whole number/);
    const good = toRulesInput(form({ scanLimitEnabled: true, scanLimit: '2,500' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(good.ok && good.rules.scanLimit).toBe(2500);
  });

  it('handles password keep / set / remove', () => {
    const keep = toRulesInput(form({ hasPassword: true }), { permissions: ALL, now: NOW });
    expect(keep.ok && 'password' in keep.rules).toBe(false);

    const set = toRulesInput(form({ passwordAction: 'set', password: 'open sesame' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(set.ok && set.rules.password).toBe('open sesame');

    const short = toRulesInput(form({ passwordAction: 'set', password: 'a'.repeat(PASSWORD_MIN - 1) }), {
      permissions: ALL,
      now: NOW,
    });
    expect(short.ok === false && short.errors.password).toBe(`Use at least ${PASSWORD_MIN} characters`);

    const remove = toRulesInput(form({ hasPassword: true, passwordAction: 'remove' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(remove.ok && remove.rules.password).toBeNull();

    // removing when there is no password sends nothing
    const noop = toRulesInput(form({ hasPassword: false, passwordAction: 'remove' }), {
      permissions: ALL,
      now: NOW,
    });
    expect(noop.ok && 'password' in noop.rules).toBe(false);
  });

  it('builds a schedule and normalises URLs', () => {
    const w = { ...emptyWindow(), url: 'example.com/lunch' };
    const r = toRulesInput(form({ scheduleEnabled: true, scheduleTz: 'Europe/Berlin', windows: [w] }), {
      permissions: ALL,
      now: NOW,
    });
    expect(r.ok && r.rules.schedule).toEqual({
      tz: 'Europe/Berlin',
      windows: [{ days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', url: 'https://example.com/lunch' }],
    });
  });

  it('reports schedule problems per window', () => {
    const r = toRulesInput(
      form({
        scheduleEnabled: true,
        scheduleTz: 'Mars/Olympus',
        windows: [{ ...emptyWindow(), days: [], url: 'javascript:alert(1)', end: '09:00' }],
      }),
      { permissions: ALL, now: NOW },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors['schedule.tz']).toBe('Pick a time zone');
    expect(r.errors['schedule.windows.0.end']).toBe('End must differ from start');
    expect(r.errors['schedule.windows.0.days']).toBeTruthy();
    expect(r.errors['schedule.windows.0.url']).toBeTruthy();

    const empty = toRulesInput(form({ scheduleEnabled: true, scheduleTz: 'UTC', windows: [] }), {
      permissions: ALL,
      now: NOW,
    });
    expect(empty.ok === false && empty.errors.schedule).toBe('Add at least one time window');
  });

  it('skips blank geo/lang rows and maps errors back to the form row', () => {
    const r = toRulesInput(
      form({
        geo: [emptyGeoRule(), { ...emptyGeoRule(), countries: ['de'], url: 'not a url' }],
        lang: [{ ...emptyLangRule(), langs: ['fr'], url: 'https://fr.example' }, emptyLangRule()],
      }),
      { permissions: ALL, now: NOW },
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // the invalid URL is in form row 1 (row 0 was blank and dropped from the payload)
    expect(Object.keys(r.errors)).toEqual(['geo.1.url']);

    const ok = toRulesInput(
      form({
        geo: [emptyGeoRule(), { ...emptyGeoRule(), countries: ['de'], url: 'de.example.com' }],
        device: { ios: 'apps.apple.com/x', android: '', desktop: '' },
      }),
      { permissions: ALL, now: NOW },
    );
    expect(ok.ok && ok.rules.geo).toEqual([{ countries: ['DE'], url: 'https://de.example.com' }]);
    expect(ok.ok && ok.rules.device).toEqual({ ios: 'https://apps.apple.com/x' });
  });

  it('requires countries / languages on partially filled rows', () => {
    const r = toRulesInput(
      form({
        geo: [{ ...emptyGeoRule(), url: 'https://x.example' }],
        lang: [{ ...emptyLangRule(), url: 'https://y.example' }],
      }),
      { permissions: ALL, now: NOW },
    );
    expect(r.ok === false && r.errors).toEqual({
      'geo.0.countries': 'Pick at least one country',
      'lang.0.langs': 'Pick at least one language',
    });
  });

  it('requires A/B weights to add up to 100', () => {
    const variants = defaultVariants().map((v, i) => ({ ...v, url: `https://v${i}.example` }));
    const ok = toRulesInput(form({ abEnabled: true, variants }), { permissions: ALL, now: NOW });
    expect(ok.ok && ok.rules.ab).toEqual({
      variants: [
        { url: 'https://v0.example', weight: 50 },
        { url: 'https://v1.example', weight: 50 },
      ],
    });

    const off = toRulesInput(
      form({ abEnabled: true, variants: variants.map((v) => ({ ...v, weight: '40' })) }),
      {
        permissions: ALL,
        now: NOW,
      },
    );
    expect(off.ok === false && off.errors.ab).toBe('Weights must add up to 100 %');

    const one = toRulesInput(form({ abEnabled: true, variants: [{ ...variants[0], weight: '100' }] }), {
      permissions: ALL,
      now: NOW,
    });
    expect(one.ok === false && one.errors.ab).toBe('Add at least two variants');

    const bad = toRulesInput(
      form({ abEnabled: true, variants: [variants[0], { ...variants[1], weight: 'abc' }] }),
      { permissions: ALL, now: NOW },
    );
    expect(bad.ok === false && bad.errors['ab.variants.1.weight']).toBe('Use 1 to 100');
  });
});

describe('describeRules', () => {
  it('summarises active rules', () => {
    expect(describeRules({ hasPassword: false })).toEqual([]);
    expect(
      describeRules({
        hasPassword: true,
        scanLimit: 1000,
        geo: [{ countries: ['US'], url: 'https://x.example' }],
        ab: {
          variants: [
            { url: 'https://a.example', weight: 50 },
            { url: 'https://b.example', weight: 50 },
          ],
        },
      }),
    ).toEqual(['Password protected', 'Stops after 1,000 scans', 'Country rules', 'A/B test (2 variants)']);
  });
});
