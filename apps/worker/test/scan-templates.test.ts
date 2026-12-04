/**
 * Landing-page templates and status pages (pure rendering): every hosted type renders, escapes hostile content,
 * keeps to the CSP rules (nonce on every script/style, no inline handlers / style attributes) and stays small.
 */
import {
  QR_TYPE_IDS,
  QR_TYPE_SAMPLES,
  isHostedType,
  parseContent,
  safeParseContent,
  type QrTypeId,
} from '@qrforge/shared';
import { describe, expect, it } from 'vitest';
import { buildCsp, footerHtml, themeFrom } from '../src/scan/html';
import { formatEventWhen, renderLanding, type LandingContext } from '../src/scan/landing';
import {
  STATUS_COPY,
  interstitialDocument,
  landingDocument,
  passwordDocument,
  redirectCardDocument,
  statusDocument,
  type StatusKind,
} from '../src/scan/pages';

const env = { API_URL: 'https://api.qrforge.example', APP_URL: 'https://qrforge.example' };
const NONCE = 'TESTNONCE123';
const ctx = (over: Partial<LandingContext> = {}): LandingContext => ({
  env,
  slug: 'Ab3xY9z',
  nonce: NONCE,
  now: Date.UTC(2026, 8, 26),
  ...over,
});

const HOSTED = QR_TYPE_IDS.filter((t) => isHostedType(t));
const XSS = '<script>alert("x")</script><img src=x onerror=alert(1)>';

/** Deep-replaces every non-URL, non-key, non-enum string of a sample with the XSS payload. */
function poison(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    if (/url|key|network|start|end|tz|theme|expiresOn|email|number|phone|currency/i.test(key)) return value;
    return `${value} ${XSS}`;
  }
  if (Array.isArray(value)) return value.map((v) => poison(v, key));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, poison(v, k)]));
  }
  return value;
}

function render(type: QrTypeId, content: unknown, over: Partial<LandingContext> = {}): string {
  const page = renderLanding(type, content, ctx(over));
  expect(page, type).not.toBeNull();
  const footer = footerHtml({ branding: true, shortUrl: 'https://q.qrforge.example/Ab3xY9z', env });
  return landingDocument(page!, { nonce: NONCE, notes: [], footer });
}

/** CSP hygiene: no inline handlers, no style attributes, nonce on every script & style tag, no raw payload. */
function expectSafe(html: string) {
  expect(html).not.toContain('<script>alert');
  expect(html).not.toMatch(/<img src=x/);
  expect(html).not.toMatch(/javascript:/i);
  // Real tags only (escaped user text contains no '<'): no inline handlers, no style attributes.
  // Quoted attribute values can hold escaped user text (escapeHtml turns " into &quot;), so blank them first.
  for (const tag of html.match(/<[a-zA-Z][^>]*>/g) ?? []) {
    const attrs = tag.replace(/"[^"]*"/g, '""');
    expect(attrs).not.toMatch(/\son[a-z]+\s*=/i);
    expect(attrs).not.toMatch(/\sstyle\s*=/i);
  }
  for (const tag of html.match(/<(script|style)\b[^>]*>/gi) ?? []) expect(tag).toContain(`nonce="${NONCE}"`);
}

describe('hosted landing templates', () => {
  it('covers exactly the hosted types', () => {
    expect(HOSTED.sort()).toEqual(
      [
        'appstore',
        'coupon',
        'event',
        'feedback',
        'images',
        'links',
        'menu',
        'mp3',
        'pdf',
        'social',
        'text',
        'vcard',
        'video',
      ].sort(),
    );
    expect(renderLanding('url', { url: 'https://example.com' }, ctx())).toBeNull();
  });

  it.each(HOSTED)('%s renders the sample content under 30 KB', (type) => {
    const html = render(type, parseContent(type, QR_TYPE_SAMPLES[type]));
    expect(html.startsWith('<!doctype html><html lang="en">')).toBe(true);
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('<h1');
    expect(html).toContain('Made with QRForge');
    expect(html).toContain('Report this page');
    expect(new TextEncoder().encode(html).length).toBeLessThan(30 * 1024);
    expectSafe(html);
  });

  it.each(HOSTED)('%s escapes <script> in user content', (type) => {
    // Like the route: parsed content when it validates, else the raw stored JSON (some limits are short).
    const raw = poison(QR_TYPE_SAMPLES[type]);
    const parsed = safeParseContent(type, raw);
    const html = render(type, parsed.success ? parsed.data : raw);
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expectSafe(html);
  });

  it.each(HOSTED)('%s survives empty / malformed content without throwing', (type) => {
    for (const bad of [{}, null, 'nope', { title: 42, links: 'x', sections: [null, 7], imageKeys: [{}] }]) {
      const html = render(type, bad);
      expectSafe(html);
    }
  });

  it('never renders unsafe URLs even if stored content has them', () => {
    const html = render('links', {
      title: 'T',
      links: [
        { label: 'Bad', url: 'javascript:alert(1)' },
        { label: 'Data', url: 'data:text/html,hi' },
        { label: 'Good', url: 'https://ok.example/path' },
        { label: 'Mail', url: 'mailto:hi@example.com' },
      ],
    });
    expect(html).not.toContain('Bad');
    expect(html).not.toContain('data:text');
    expect(html).toContain('href="https://ok.example/path"');
    expect(html).toContain('href="mailto:hi@example.com"');
  });

  it('uses the theme colour and picks a readable text colour', () => {
    expect(render('text', { text: 'hi', theme: '#2B4C9B' })).toContain('--t:#2B4C9B;--on-t:#FFFFFF');
    const light = themeFrom('#F2B544');
    expect(light.on).toBe('#17171B');
    expect(light.link).toBe('#17171B');
    expect(themeFrom('red; } body { display:none').color).toBe('#1F6F50');
  });

  it('vcard: save-contact link, tel/mailto links and photo from API_URL/f', () => {
    const html = render(
      'vcard',
      parseContent('vcard', { ...QR_TYPE_SAMPLES.vcard, photoKey: 'o/org1/photo.jpg' }),
    );
    expect(html).toContain('href="/Ab3xY9z/contact.vcf"');
    expect(html).toContain('Save contact');
    expect(html).toContain('href="tel:+15550100200"');
    expect(html).toContain('href="mailto:ann@example.com"');
    expect(html).toContain('src="https://api.qrforge.example/f/o/org1/photo.jpg"');
    expect(html).toContain('https://www.google.com/maps/search/?api=1&amp;query=');
  });

  it('pdf: viewer + download links to API_URL/f/<key> (download = ?dl=, a real attachment cross-origin)', () => {
    const html = render('pdf', parseContent('pdf', QR_TYPE_SAMPLES.pdf));
    expect(html.match(/href="https:\/\/api\.qrforge\.example\/f\/o\/sample\/brochure\.pdf"/g)).toHaveLength(1);
    expect(html).toContain('href="https://api.qrforge.example/f/o/sample/brochure.pdf?dl=brochure.pdf"');
    expect(html).toContain('download="brochure.pdf"');
    expect(html).toContain('Open PDF');
  });

  it('menu: hero, section chips, prices with currency, call + directions (per mockup)', () => {
    const html = render(
      'menu',
      parseContent('menu', {
        ...QR_TYPE_SAMPLES.menu,
        phone: '+1 555 010 0200',
        mapsUrl: 'https://maps.example/cafe',
        sections: [
          {
            name: 'Starters',
            items: [{ name: 'Soup', description: 'Tomato', price: '6.50', tags: ['vegan'] }],
          },
          { name: 'Mains', items: [{ name: 'Fish', price: 'market price' }] },
        ],
      }),
    );
    expect(html).toContain('<span class="kicker">Cafe Aurora</span><h1>Spring menu</h1>');
    expect(html).toContain(
      '<nav class="chips" aria-label="Menu sections"><a href="#s0">Starters</a><a href="#s1">Mains</a></nav>',
    );
    expect(html).toContain('<span class="price">$6.50</span>');
    expect(html).toContain('<span class="price">market price</span>');
    expect(html).toContain('<li>vegan</li>');
    expect(html).toContain('Call to book');
    expect(html).toContain('Directions');
  });

  it('social: network icons (inline SVG) and labels', () => {
    const html = render('social', parseContent('social', QR_TYPE_SAMPLES.social));
    expect(html).toContain('<span>Instagram</span>');
    expect(html).toContain('<span>Facebook</span>');
    expect((html.match(/<svg class="i"/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  it('appstore: both store buttons', () => {
    const html = render('appstore', parseContent('appstore', QR_TYPE_SAMPLES.appstore));
    expect(html).toContain('Download on the App Store');
    expect(html).toContain('Get it on Google Play');
  });

  it("images: gallery grid + <dialog> lightbox with nonce'd script", () => {
    const html = render('images', parseContent('images', QR_TYPE_SAMPLES.images));
    expect(html).toContain('<ul class="g" id="g">');
    expect(html).toContain('<dialog id="lb"');
    expect(html).toContain(`<script nonce="${NONCE}">`);
    expect(html).toContain('alt="Our space, photo 2 of 2"');
  });

  it('video: youtube-nocookie embed, or <video> for uploads', () => {
    expect(render('video', parseContent('video', QR_TYPE_SAMPLES.video))).toContain(
      'src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"',
    );
    expect(render('video', parseContent('video', { title: 'Clip', fileKey: 'o/o1/clip.mp4' }))).toContain(
      '<video src="https://api.qrforge.example/f/o/o1/clip.mp4" controls playsinline',
    );
  });

  it('mp3: <audio> player', () => {
    expect(render('mp3', parseContent('mp3', QR_TYPE_SAMPLES.mp3))).toContain(
      '<audio src="https://api.qrforge.example/f/o/sample/episode-1.mp3" controls',
    );
  });

  it('coupon: code behind a reveal + copy button; hidden once the offer ended', () => {
    const html = render('coupon', parseContent('coupon', QR_TYPE_SAMPLES.coupon));
    expect(html).toContain('<summary class="btn">Show code</summary>');
    expect(html).toContain('<div class="code" id="cc">SPRING20</div>');
    expect(html).toContain('id="copy" hidden');
    expect(html).toContain('Valid until December 31, 2026');
    const ended = render('coupon', parseContent('coupon', QR_TYPE_SAMPLES.coupon), {
      now: Date.UTC(2027, 0, 2),
    });
    expect(ended).toContain('This offer ended on December 31, 2026.');
    expect(ended).not.toContain('SPRING20');
  });

  it('event: when/where, add-to-calendar link, time zone aware', () => {
    const html = render('event', parseContent('event', { ...QR_TYPE_SAMPLES.event, tz: 'Europe/Berlin' }));
    expect(html).toContain('href="/Ab3xY9z/event.ics"');
    expect(html).toContain('Add to calendar');
    expect(html).toContain('Saturday, July 18, 2026 · 6:00 PM – 11:00 PM GMT+2');
  });

  it('formatEventWhen handles all-day, floating, UTC and multi-day events', () => {
    expect(formatEventWhen('2026-07-18', undefined, undefined)).toBe('Saturday, July 18, 2026');
    expect(formatEventWhen('2026-07-18', '2026-07-19', undefined)).toBe(
      'Saturday, July 18, 2026 – Sunday, July 19, 2026',
    );
    expect(formatEventWhen('2026-07-18T18:00', undefined, undefined)).toBe(
      'Saturday, July 18, 2026 · 6:00 PM',
    );
    expect(formatEventWhen('2026-07-18T16:00:00Z', undefined, undefined)).toBe(
      'Saturday, July 18, 2026 · 4:00 PM UTC',
    );
    expect(formatEventWhen('2026-07-18T22:00', '2026-07-19T02:00', 'America/New_York')).toBe(
      'Saturday, July 18, 2026 · 10:00 PM – Sunday, July 19, 2026 · 2:00 AM EDT',
    );
    expect(formatEventWhen('garbage', undefined, undefined)).toBe('garbage');
  });

  it('feedback: 5-star radio form with honeypot; email only when asked; thank-you state', () => {
    const html = render('feedback', parseContent('feedback', QR_TYPE_SAMPLES.feedback));
    expect(html).toContain('<form class="card form" method="post" action="/Ab3xY9z/feedback">');
    expect((html.match(/type="radio" name="rating"/g) ?? []).length).toBe(5);
    expect(html).toContain('<legend>How was your visit?</legend>');
    expect(html).toContain('name="email" type="email"');
    expect(html).toContain('name="website" tabindex="-1"');
    const noEmail = render(
      'feedback',
      parseContent('feedback', { ...QR_TYPE_SAMPLES.feedback, askEmail: false }),
    );
    expect(noEmail).not.toContain('name="email"');
    const err = render('feedback', parseContent('feedback', QR_TYPE_SAMPLES.feedback), {
      feedback: { state: 'form', error: 'Pick a star rating.', values: { rating: '4', comment: XSS } },
    });
    expect(err).toContain('<p class="err" role="alert">Pick a star rating.</p>');
    expect(err).toContain('value="4" checked');
    expectSafe(err);
    const thanks = render(
      'feedback',
      parseContent('feedback', { ...QR_TYPE_SAMPLES.feedback, thankYou: 'Merci!' }),
      {
        feedback: { state: 'thanks' },
      },
    );
    expect(thanks).toContain('<h1>Merci!</h1>');
    expect(thanks).not.toContain('<form');
  });

  it('text: keeps line breaks, escapes content', () => {
    const html = render('text', { text: `Line 1\nLine 2 ${XSS}` });
    expect(html).toContain('Line 1\nLine 2 &lt;script&gt;');
    expectSafe(html);
  });

  it('footer: branding can be removed; report link pre-fills the abuse form', () => {
    const f = footerHtml({ branding: false, shortUrl: 'https://q.qrforge.example/abc', env });
    expect(f).not.toContain('Made with');
    expect(f).toContain(
      'href="https://qrforge.example/help/contact?topic=abuse&amp;code=https%3A%2F%2Fq.qrforge.example%2Fabc"',
    );
  });
});

describe('status, password, preview and interstitial pages', () => {
  const kinds: StatusKind[] = [
    'expired-plan',
    'paused-owner',
    'expired-date',
    'expired-limit',
    'unavailable',
    'not-found',
    'error',
    'too-many',
  ];

  it.each(kinds)('%s renders', (kind) => {
    const html = statusDocument(kind, { env, nonce: NONCE, shortUrl: 'https://q.qrforge.example/abc' });
    expect(html).toContain('<body class="status">');
    expect(html).toContain('<h1>');
    expectSafe(html);
  });

  it('expired (plan ended): expired page with the renew card for the owner', () => {
    const html = statusDocument('expired-plan', { env, nonce: NONCE });
    expect(html).toContain('<title>This QR code has expired</title>');
    expect(html).toContain('<h1>This QR code has expired</h1>');
    expect(html).toContain('It no longer opens a page or link.');
    expect(html).toContain('<strong>Is this your code?</strong> Renew your plan to switch it back on.');
    expect(html).toContain('href="https://qrforge.example/app/billing">Renew plan</a>');
    expect(html).toContain('<span class="brand">QRForge</span>');
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(html).not.toContain('paused');
    expect(STATUS_COPY['expired-plan'].status).toBe(410);
  });

  it('owner-paused keeps the paused page', () => {
    const html = statusDocument('paused-owner', { env, nonce: NONCE });
    expect(html).toContain('<h1>This QR code is paused</h1>');
    expect(html).toContain('The owner has turned this code off for now.');
    expect(STATUS_COPY['paused-owner'].status).toBe(503);
  });

  it('password page posts to /:slug/unlock and shows errors accessibly', () => {
    const html = passwordDocument({ env, nonce: NONCE, slug: 'abc', error: 'Wrong <b>' });
    expect(html).toContain('action="/abc/unlock"');
    expect(html).toContain('type="password" autocomplete="current-password" required');
    expect(html).toContain('aria-describedby="pw-err"');
    expect(html).toContain('Wrong &lt;b&gt;');
  });

  it('preview notes and redirect card', () => {
    const html = redirectCardDocument({
      nonce: NONCE,
      target: 'https://example.com/?a=1&b=<x>',
      ruleNames: ['country'],
      notes: ['Visitors must enter the password first.'],
      footer: '',
    });
    expect(html).toContain('<strong>Preview.</strong> Visitors must enter the password first.');
    expect(html).toContain('https://example.com/?a=1&amp;b=&lt;x&gt;');
    expect(html).toContain('Smart rules can send some visitors elsewhere (country).');
  });

  it('pixel interstitial fires pixels then replaces the location (≤ 300 ms)', () => {
    const html = interstitialDocument(
      'https://example.com/</script><script>alert(1)</script>',
      { metaPixelId: '1234567', googleTagId: 'G-ABC123' },
      NONCE,
    );
    expect(html).toContain('fbq(\'init\',"1234567")');
    expect(html).toContain('https://www.googletagmanager.com/gtag/js?id=G-ABC123');
    expect(html).toContain(
      'setTimeout(function(){location.replace("https://example.com/\\u003c/script\\u003e',
    );
    expect(html).toContain(',300)</script>');
    expect(html).not.toContain('</script><script>alert(1)');
    for (const tag of html.match(/<(script|style)\b[^>]*>/gi) ?? []) {
      expect(tag).toContain(`nonce="${NONCE}"`);
    }
  });

  it('CSP is strict and allows pixel hosts only when needed', () => {
    const plain = buildCsp({ nonce: 'N', apiOrigin: 'https://api.x', frameAncestors: "'none'" });
    expect(plain).toContain("default-src 'none'");
    expect(plain).toContain("script-src 'nonce-N'");
    expect(plain).toContain("style-src 'nonce-N'");
    expect(plain).toContain("frame-ancestors 'none'");
    expect(plain).toContain('frame-src https://www.youtube-nocookie.com https://player.vimeo.com');
    expect(plain).not.toContain('facebook');
    expect(plain).not.toContain('unsafe-inline');
    const px = buildCsp({
      nonce: 'N',
      apiOrigin: 'https://api.x',
      frameAncestors: "'none'",
      pixels: { meta: true, google: true },
    });
    expect(px).toContain('https://connect.facebook.net');
    expect(px).toContain('https://www.googletagmanager.com');
    expect(px).toMatch(/connect-src [^;]*google-analytics/);
  });
});
