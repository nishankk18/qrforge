import { readFileSync } from 'node:fs';
import { BRAND } from '@qrforge/shared/brand';
import { PLAN_IDS, PLANS } from '@qrforge/shared/plans';
import { describe, expect, it } from 'vitest';
import { buildCsp, buildHtaccess, cspHeaderLine, originOf, posthogAssetsOrigin } from '../htaccess';
import { pricingFaq } from '../pricing';
import {
  absoluteUrl,
  articleLd,
  breadcrumbLd,
  faqPageLd,
  organizationLd,
  serializeJsonLd,
  softwareApplicationLd,
} from '../seo';

const site = new URL('https://qrforge.example');

describe('serializeJsonLd', () => {
  it('cannot close the surrounding script element', () => {
    const out = serializeJsonLd({ name: '</script><script>alert(1)</script>', amp: 'a & b', sep: 'x y' });
    expect(out).not.toContain('</script>');
    expect(out).not.toContain('<');
    expect(out).not.toContain(' ');
    expect(JSON.parse(out)).toEqual({ name: '</script><script>alert(1)</script>', amp: 'a & b', sep: 'x y' });
  });
});

describe('absoluteUrl', () => {
  it('adds the directory trailing slash but leaves files alone', () => {
    expect(absoluteUrl(site, '/pricing')).toBe('https://qrforge.example/pricing/');
    expect(absoluteUrl(site, '/')).toBe('https://qrforge.example/');
    expect(absoluteUrl(site, '/og.png')).toBe('https://qrforge.example/og.png');
  });
});

describe('JSON-LD builders', () => {
  it('lists one offer per plan and interval with shared prices', () => {
    const app = softwareApplicationLd(site, 'desc') as {
      offers: { price: string; priceSpecification: { billingDuration: string } }[];
    };
    expect(app.offers).toHaveLength(PLAN_IDS.length * 2);
    const prices = app.offers.map((o) => o.price);
    for (const id of PLAN_IDS) {
      expect(prices).toContain((PLANS[id].prices.month / 100).toFixed(2));
      expect(prices).toContain((PLANS[id].prices.year / 100).toFixed(2));
    }
    expect(new Set(app.offers.map((o) => o.priceSpecification.billingDuration))).toEqual(
      new Set(['P1M', 'P1Y']),
    );
  });

  it('builds a FAQPage from the visible FAQ', () => {
    const faq = pricingFaq();
    const ld = faqPageLd(faq) as {
      '@type': string;
      mainEntity: { name: string; acceptedAnswer: { text: string } }[];
    };
    expect(ld['@type']).toBe('FAQPage');
    expect(ld.mainEntity).toHaveLength(faq.length);
    expect(ld.mainEntity[0].name).toBe(faq[0].q);
    expect(ld.mainEntity[0].acceptedAnswer.text).toBe(faq[0].a.join('\n\n'));
  });

  it('numbers breadcrumbs and resolves the current page', () => {
    const ld = breadcrumbLd(
      site,
      [{ name: 'Help center', path: '/help/' }, { name: 'Billing' }],
      '/help/billing/',
    ) as {
      itemListElement: { position: number; item: string }[];
    };
    expect(ld.itemListElement.map((i) => i.position)).toEqual([1, 2]);
    expect(ld.itemListElement[1].item).toBe('https://qrforge.example/help/billing/');
  });

  it('describes articles and the organization', () => {
    const updated = new Date('2026-09-01T00:00:00Z');
    const art = articleLd({
      site,
      path: '/help/dynamic/x/',
      title: 'T',
      description: 'D',
      updated,
    }) as Record<string, unknown>;
    expect(art['@type']).toBe('Article');
    expect(art.dateModified).toBe(updated.toISOString());
    expect(art.url).toBe('https://qrforge.example/help/dynamic/x/');
    const org = organizationLd(site) as Record<string, unknown>;
    expect(org['@type']).toBe('Organization');
    expect(org.url).toBe('https://qrforge.example/');
  });
});

describe('originOf / posthogAssetsOrigin', () => {
  it('only accepts http(s) URLs', () => {
    expect(originOf('https://api.qrforge.example/some/path')).toBe('https://api.qrforge.example');
    expect(originOf('http://localhost:8787')).toBe('http://localhost:8787');
    expect(originOf('javascript:alert(1)')).toBeNull();
    expect(originOf('not a url')).toBeNull();
    expect(originOf(null)).toBeNull();
  });
  it('derives the PostHog assets host', () => {
    expect(posthogAssetsOrigin('https://eu.i.posthog.com')).toBe('https://eu-assets.i.posthog.com');
    expect(posthogAssetsOrigin('https://us.i.posthog.com')).toBe('https://us-assets.i.posthog.com');
    expect(posthogAssetsOrigin('https://ph.mydomain.com')).toBeNull();
  });
});

describe('buildCsp', () => {
  const directive = (csp: string, name: string) =>
    csp
      .split('; ')
      .find((d) => d.startsWith(`${name} `))
      ?.split(' ')
      .slice(1) ?? [];

  it('allows the API for fetches, images and media, and the short host for previews', () => {
    const csp = buildCsp({ apiUrl: 'https://api.qrforge.example/', shortUrl: 'https://q.qrforge.example' });
    expect(directive(csp, 'connect-src')).toContain('https://api.qrforge.example');
    expect(directive(csp, 'img-src')).toContain('https://api.qrforge.example');
    expect(directive(csp, 'media-src')).toContain('https://api.qrforge.example');
    expect(directive(csp, 'frame-src')).toContain('https://q.qrforge.example');
    expect(directive(csp, 'style-src')).toContain('https://fonts.googleapis.com');
    expect(directive(csp, 'font-src')).toContain('https://fonts.gstatic.com');
    expect(directive(csp, 'script-src')).toContain("'wasm-unsafe-eval'");
    expect(directive(csp, 'object-src')).toEqual(["'none'"]);
    expect(csp).toContain('upgrade-insecure-requests');
    expect(csp).not.toContain('posthog');
  });

  it('adds PostHog only when configured and skips the HTTPS upgrade for an http API', () => {
    const csp = buildCsp({
      apiUrl: 'http://localhost:8787',
      shortUrl: 'http://localhost:8787',
      posthogHost: 'https://eu.i.posthog.com',
    });
    expect(directive(csp, 'connect-src')).toEqual(
      expect.arrayContaining([
        'https://eu.i.posthog.com',
        'https://eu-assets.i.posthog.com',
        'http://localhost:8787',
      ]),
    );
    expect(directive(csp, 'script-src')).toContain('https://eu-assets.i.posthog.com');
    expect(csp).not.toContain('upgrade-insecure-requests');
    // no duplicates when API and short host are the same origin
    expect(directive(csp, 'connect-src').filter((v) => v === 'http://localhost:8787')).toHaveLength(1);
  });

  it('never contains a double quote (it is embedded in a quoted Header value)', () => {
    expect(buildCsp({ apiUrl: 'https://a.example', shortUrl: 'https://b.example' })).not.toContain('"');
  });
});

describe('buildHtaccess', () => {
  const text = buildHtaccess({
    apiUrl: 'https://api.qrforge.example',
    shortUrl: 'https://q.qrforge.example',
  });

  it('redirects to HTTPS without looping behind a proxy', () => {
    expect(text).toContain('RewriteCond %{HTTPS} !=on');
    expect(text).toContain('RewriteCond %{HTTP:X-Forwarded-Proto} !=https');
    expect(text).toMatch(/RewriteRule \^ https:\/\/%\{HTTP_HOST\}%\{REQUEST_URI\} \[L,R=301\]/);
  });

  it('keeps the www redirect optional (commented out)', () => {
    expect(text).toMatch(/^ *# RewriteCond %\{HTTP_HOST\} \^www/m);
    expect(text).not.toMatch(/^ *RewriteCond %\{HTTP_HOST\} \^www/m);
  });

  it('falls back to the SPA for unknown /app paths only', () => {
    expect(text).toContain('RewriteCond %{REQUEST_FILENAME} !-f');
    expect(text).toContain('RewriteRule ^app(/.*)?$ /app/index.html [L]');
  });

  it('caches hashed assets forever and revalidates HTML', () => {
    expect(text).toContain('RewriteRule ^_astro/ - [E=QF_IMMUTABLE:1]');
    expect(text).toContain('Header set Cache-Control "public, max-age=31536000, immutable" env=QF_IMMUTABLE');
    expect(text).toMatch(/FilesMatch "\\\.\(html\?\|webmanifest/);
  });

  it('compresses text and sends security headers', () => {
    expect(text).toContain('AddOutputFilterByType DEFLATE text/html');
    for (const h of [
      'X-Content-Type-Options',
      'Referrer-Policy',
      'Strict-Transport-Security',
      'Permissions-Policy',
      'Content-Security-Policy',
    ]) {
      expect(text).toContain(`Header always set ${h}`);
    }
    expect(text).toContain('ErrorDocument 404 /404.html');
  });

  it('is plain ASCII (some servers choke on other bytes in .htaccess)', () => {
    expect([...text].filter((c) => c.charCodeAt(0) > 127)).toEqual([]);
  });

  it('sends the CSP through cspHeaderLine', () => {
    const opts = { apiUrl: 'https://api.qrforge.example', shortUrl: 'https://q.qrforge.example' };
    expect(text).toContain(`\n  ${cspHeaderLine(buildCsp(opts))}\n`);
    expect(cspHeaderLine(buildCsp(opts))).toBe(
      `Header always set Content-Security-Policy "${buildCsp(opts)}"`,
    );
  });
});

describe('cspHeaderLine', () => {
  /** What Apache's config parser reads from a double-quoted argument: `\\` → `\`, `\"` → `"`, other text as-is. */
  const apacheArgument = (line: string) => {
    const m = /^Header always set Content-Security-Policy "((?:[^"\\]|\\.)*)"$/.exec(line);
    return m ? m[1].replace(/\\(["\\])/g, '$1') : null;
  };

  it('escapes backslashes before double quotes', () => {
    const csp = `default-src 'self'; img-src a\\b "c" d\\`;
    const line = cspHeaderLine(csp);
    expect(line).toBe(
      `Header always set Content-Security-Policy "default-src 'self'; img-src a\\\\b \\"c\\" d\\\\"`,
    );
    expect(apacheArgument(line)).toBe(csp);
  });

  it('keeps a backslash right before a quote from ending the argument', () => {
    const csp = 'x\\"; y';
    const line = cspHeaderLine(csp);
    expect(line).toBe('Header always set Content-Security-Policy "x\\\\\\"; y"');
    expect(apacheArgument(line)).toBe(csp);
  });
});

describe('social card (public/og.png) and manifest text', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

  it('come from the current brand tagline, which stays true when a plan ends (TRUTH-09)', () => {
    expect(BRAND.tagline).not.toMatch(/keep working|never|forever/i);
    // generate-images.mjs reads the tagline from brand.ts; its fallback must not bring the old one back
    const generator = read('../../../../scripts/generate-images.mjs');
    expect(generator).toContain(`brandValue('tagline', '${BRAND.tagline}')`);
    expect(generator).not.toMatch(/keep working/i);
    // the card's headline is the tagline, which is also the image's alt text and the manifest description
    expect(generator).toContain('wrapWords(BRAND.tagline, 17)');
    expect(read('../../../layouts/BaseLayout.astro')).toContain(
      'imageAlt = `${BRAND.name}: ${BRAND.tagline}`',
    );
    expect(read('../../../pages/site.webmanifest.ts')).toContain('description: BRAND.tagline');
  });
});
