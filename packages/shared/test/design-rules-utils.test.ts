import { describe, expect, it } from 'vitest';
import {
  CreateCodeInputSchema,
  DEFAULT_DESIGN,
  FeedbackInputSchema,
  UnlockInputSchema,
  appendUtm,
  coerceDesign,
  escapeHtml,
  featuresRequiredByRules,
  isSafeHttpUrl,
  isSafeLinkUrl,
  isSafeRedirectPath,
  issuesToFields,
  joinShortUrl,
  mergeRules,
  monthKey,
  normalizeDesign,
  parseStoredRules,
  parseVideoEmbed,
  safeFileName,
  toPublicRules,
  trimTrailingSlashes,
  workspaceAppUrl,
  RulesInputSchema,
} from '../src';

describe('normalizeDesign', () => {
  it('fills defaults', () => {
    expect(normalizeDesign()).toEqual(DEFAULT_DESIGN);
    expect(normalizeDesign({})).toEqual(DEFAULT_DESIGN);
  });

  it('deep-merges frame and uppercases colours', () => {
    const d = normalizeDesign({ fg: '#1f6f50', frame: { style: 'caption', text: 'SCAN FOR MENU' } });
    expect(d.fg).toBe('#1F6F50');
    expect(d.frame).toEqual({
      style: 'caption',
      text: 'SCAN FOR MENU',
      color: '#17171B',
      textColor: '#FFFFFF',
    });
  });

  it('bumps ecc to H when a logo is present', () => {
    const d = normalizeDesign({ ecc: 'L', logo: { key: 'o/org/logo.png', size: 0.2, excavate: true } });
    expect(d.ecc).toBe('H');
    expect(normalizeDesign({ ecc: 'L', logo: null }).ecc).toBe('L');
  });

  it('rejects invalid values', () => {
    expect(() => normalizeDesign({ fg: 'red' })).toThrow();
    expect(() => normalizeDesign({ margin: 12 })).toThrow();
    expect(() => normalizeDesign({ frame: { text: 'x'.repeat(25) } })).toThrow();
    expect(() => normalizeDesign({ logo: { size: 0.5, key: 'k' } as never })).toThrow();
  });

  it('only accepts image logo URLs and clean R2 keys', () => {
    expect(() => normalizeDesign({ logo: { url: 'javascript:alert(1)' } })).toThrow();
    expect(() => normalizeDesign({ logo: { url: 'data:text/html,<script>x</script>' } })).toThrow();
    expect(() => normalizeDesign({ logo: { key: '../../etc/passwd' } })).toThrow();
    expect(normalizeDesign({ logo: { url: 'https://cdn.example/logo.png' } }).logo?.url).toBe(
      'https://cdn.example/logo.png',
    );
    expect(normalizeDesign({ logo: { url: 'data:image/png;base64,iVBORw0KGgo=' } }).ecc).toBe('H');
  });

  it('coerceDesign never throws', () => {
    expect(coerceDesign('not json')).toEqual(DEFAULT_DESIGN);
    expect(coerceDesign({ fg: 'nope' })).toEqual(DEFAULT_DESIGN);
    expect(coerceDesign(JSON.stringify({ dotStyle: 'dots' })).dotStyle).toBe('dots');
  });
});

describe('rules', () => {
  it('public rules hide the hash', () => {
    expect(toPublicRules({ passwordHash: 'pbkdf2$10000$a$b', scanLimit: 5 })).toEqual({
      scanLimit: 5,
      hasPassword: true,
    });
    expect(toPublicRules(null)).toEqual({ hasPassword: false });
  });

  it('reports required features', () => {
    expect(featuresRequiredByRules({})).toEqual([]);
    expect(featuresRequiredByRules({ password: 'secret' })).toEqual(['passwordExpiry']);
    expect(featuresRequiredByRules({ password: null })).toEqual([]);
    expect(
      featuresRequiredByRules(
        RulesInputSchema.parse({ geo: [{ countries: ['de'], url: 'https://example.de' }] }),
      ),
    ).toEqual(['smartRedirects']);
  });

  it('normalises rule input', () => {
    const r = RulesInputSchema.parse({
      geo: [{ countries: ['de', 'at'], url: 'example.de' }],
      lang: [{ langs: ['FR'], url: 'https://example.fr' }],
    });
    expect(r.geo?.[0]).toEqual({ countries: ['DE', 'AT'], url: 'https://example.de' });
    expect(r.lang?.[0].langs).toEqual(['fr']);
    expect(
      RulesInputSchema.safeParse({ ab: { variants: [{ url: 'https://a.co', weight: 1 }] } }).success,
    ).toBe(false);
    expect(
      RulesInputSchema.safeParse({
        schedule: { tz: 'UTC', windows: [{ days: [1], start: '25:00', end: '10:00', url: 'https://a.co' }] },
      }).success,
    ).toBe(false);
  });

  it('validates schedule time zones', () => {
    const window = { days: [1], start: '09:00', end: '17:00', url: 'https://a.co' };
    expect(RulesInputSchema.safeParse({ schedule: { tz: 'Europe/Berlin', windows: [window] } }).success).toBe(
      true,
    );
    expect(RulesInputSchema.safeParse({ schedule: { tz: 'Not/AZone', windows: [window] } }).success).toBe(false);
  });

  it('parseStoredRules salvages valid fields and never drops the password (fail closed)', () => {
    const stored = JSON.stringify({
      passwordHash: 'pbkdf2$10000$a$b',
      scanLimit: 50,
      geo: [{ countries: ['DEU'], url: 'https://example.de' }], // invalid (ISO-3)
    });
    expect(parseStoredRules(stored)).toEqual({ passwordHash: 'pbkdf2$10000$a$b', scanLimit: 50 });
    expect(parseStoredRules('not json')).toEqual({});
    expect(parseStoredRules(null)).toEqual({});
    expect(parseStoredRules({ expiresAt: 5 })).toEqual({ expiresAt: 5 });
  });

  it('merges password changes', () => {
    expect(mergeRules({ passwordHash: 'old' }, { password: null }).passwordHash).toBeNull();
    expect(mergeRules({ passwordHash: 'old' }, { password: 'newpass' }, 'new').passwordHash).toBe('new');
    expect(mergeRules({ passwordHash: 'old', scanLimit: 3 }, { scanLimit: 10 }).passwordHash).toBe('old');
  });
});

describe('public scan-path inputs', () => {
  it('coerces landing-page form posts', () => {
    expect(FeedbackInputSchema.parse({ rating: '4', comment: ' Great ', email: '' })).toEqual({
      rating: 4,
      comment: 'Great',
    });
    expect(FeedbackInputSchema.parse({ rating: '5', email: 'Ann@Example.com' }).email).toBe('ann@example.com');
    expect(FeedbackInputSchema.safeParse({ rating: '6' }).success).toBe(false);
    expect(FeedbackInputSchema.safeParse({ rating: '3', email: 'nope' }).success).toBe(false);
    expect(UnlockInputSchema.safeParse({ password: '' }).success).toBe(false);
  });
});

describe('CreateCodeInputSchema', () => {
  it('validates content against the type and normalises design', () => {
    const out = CreateCodeInputSchema.parse({
      name: ' Menu ',
      type: 'url',
      mode: 'dynamic',
      content: { url: 'example.com' },
      design: { logo: { key: 'o/x/logo.png' } },
    });
    expect(out.name).toBe('Menu');
    expect(out.content).toEqual({ url: 'https://example.com' });
    expect(out.design.ecc).toBe('H');
    expect(out.design.logo).toEqual({ key: 'o/x/logo.png', size: 0.2, excavate: true });
  });

  it('reports content and mode errors with paths', () => {
    const r = CreateCodeInputSchema.safeParse({
      name: 'x',
      type: 'wifi',
      mode: 'dynamic',
      content: { ssid: '' },
    });
    expect(r.success).toBe(false);
    if (!r.success) {
      const fields = issuesToFields(r.error.issues);
      expect(fields.mode).toMatch(/static/);
      expect(fields['content.ssid']).toBeDefined();
    }
  });
});

describe('utils', () => {
  it('isSafeHttpUrl', () => {
    expect(isSafeHttpUrl('https://example.com/a?b=c')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:8787/x')).toBe(true);
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,x',
      '//example.com',
      '/relative',
      'https://a b.com',
      'ftp://x.com',
      42,
    ]) {
      expect(isSafeHttpUrl(bad)).toBe(false);
    }
    expect(isSafeLinkUrl('mailto:a@b.co')).toBe(true);
    expect(isSafeLinkUrl('tel:+1 555 0100')).toBe(true);
    expect(isSafeLinkUrl('javascript:x')).toBe(false);
  });

  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&\`</a>`)).toBe(
      '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;&lt;/a&gt;',
    );
    expect(escapeHtml(null)).toBe('');
  });

  it('appendUtm keeps existing params and ignores non-http', () => {
    expect(appendUtm('https://a.co/?utm_source=x', { source: 'qr', medium: 'print' })).toBe(
      'https://a.co/?utm_source=x&utm_medium=print',
    );
    expect(appendUtm('mailto:a@b.co', { source: 'qr' })).toBe('mailto:a@b.co');
    expect(appendUtm('https://a.co/', { source: '  ' })).toBe('https://a.co/');
  });

  it('parseVideoEmbed', () => {
    expect(parseVideoEmbed('https://youtu.be/dQw4w9WgXcQ')?.embedUrl).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    );
    expect(parseVideoEmbed('https://www.youtube.com/shorts/dQw4w9WgXcQ')?.id).toBe('dQw4w9WgXcQ');
    expect(parseVideoEmbed('https://vimeo.com/123456789')?.embedUrl).toBe(
      'https://player.vimeo.com/video/123456789',
    );
    expect(parseVideoEmbed('https://example.com/watch?v=1')).toBeNull();
  });

  it('monthKey / safeFileName / isSafeRedirectPath', () => {
    expect(monthKey(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01');
    expect(safeFileName('Spring menu · table cards!')).toBe('spring-menu-table-cards');
    expect(safeFileName('···')).toBe('qr-code');
    expect(isSafeRedirectPath('/app/codes/1')).toBe(true);
    expect(isSafeRedirectPath('//evil.com')).toBe(false);
    expect(isSafeRedirectPath('https://evil.com')).toBe(false);
  });
});

// Both helpers replace regexes that backtrack in quadratic time on long runs (CodeQL js/polynomial-redos).
describe('linear-time trimming', () => {
  it('trimTrailingSlashes drops trailing slashes and nothing else', () => {
    expect(trimTrailingSlashes('')).toBe('');
    expect(trimTrailingSlashes('https://q.example.com')).toBe('https://q.example.com');
    expect(trimTrailingSlashes('https://q.example.com/')).toBe('https://q.example.com');
    expect(trimTrailingSlashes('https://q.example.com////')).toBe('https://q.example.com');
    expect(trimTrailingSlashes('/')).toBe('');
    expect(trimTrailingSlashes('///')).toBe('');
    // slashes before the end are kept, runs included
    expect(trimTrailingSlashes('https://q.example.com//a//b//')).toBe('https://q.example.com//a//b');
    expect(trimTrailingSlashes('//app/x')).toBe('//app/x');
    // only '/' at the very end counts
    expect(trimTrailingSlashes('a/ ')).toBe('a/ ');
    expect(trimTrailingSlashes('a/\n')).toBe('a/\n');
    expect(trimTrailingSlashes('a\\')).toBe('a\\');
  });

  it('trimTrailingSlashes finishes fast on 100k slashes', () => {
    const slashes = '/'.repeat(100_000);
    const started = performance.now();
    expect(trimTrailingSlashes(slashes)).toBe('');
    expect(trimTrailingSlashes(`${slashes}x`)).toBe(`${slashes}x`); // the worst case for the old regex
    expect(trimTrailingSlashes(`x${slashes}`)).toBe('x');
    expect(performance.now() - started).toBeLessThan(250);
  });

  it('joinShortUrl and workspaceAppUrl drop every trailing slash of the base', () => {
    expect(joinShortUrl('https://q.example.com', 'Ab3xY9z')).toBe('https://q.example.com/Ab3xY9z');
    expect(joinShortUrl('https://q.example.com///', 'Ab3xY9z')).toBe('https://q.example.com/Ab3xY9z');
    expect(workspaceAppUrl('https://qrforge.example//', '/billing', 'org_1')).toBe(
      'https://qrforge.example/app/billing?org=org_1',
    );
  });

  it('safeFileName trims leading and trailing dashes, keeps inner ones, then cuts to 60 chars', () => {
    expect(safeFileName('--Spring menu--')).toBe('spring-menu');
    expect(safeFileName('  Café déjà vu! ')).toBe('cafe-deja-vu');
    expect(safeFileName('a - b')).toBe('a-b');
    expect(safeFileName('-')).toBe('qr-code');
    expect(safeFileName('', 'download')).toBe('download');
    // the cut comes after the trim, so a name can still end on a dash there (unchanged behaviour)
    expect(safeFileName(`${'a'.repeat(59)} b`)).toBe(`${'a'.repeat(59)}-`);
  });

  it('safeFileName finishes fast on a very long run of dashes', () => {
    const dashes = '-'.repeat(100_000);
    const started = performance.now();
    expect(safeFileName(dashes)).toBe('qr-code');
    expect(safeFileName(`${dashes}Menu${dashes}`)).toBe('menu');
    expect(safeFileName(`Menu${' -_'.repeat(50_000)}card`)).toBe('menu-card');
    expect(performance.now() - started).toBeLessThan(250);
  });
});
