/**
 * SEO helpers: canonical URLs and schema.org JSON-LD builders (Organization, WebSite, SoftwareApplication,
 * FAQPage, BreadcrumbList, Article). Everything is plain data; `serializeJsonLd` makes it safe to inline.
 */
import { BRAND } from '@qrforge/shared/brand';
import { PLAN_IDS, PLANS, type BillingInterval } from '@qrforge/shared/plans';
import { intervalPrice, type FaqItem } from './pricing';
import { withTrailingSlash } from './site';

export type JsonLd = Record<string, unknown>;

/**
 * JSON for a `<script type="application/ld+json">` block. `<`, `>`, `&` and the JS line separators are escaped so
 * the content can never close the script element or break out of it.
 */
export function serializeJsonLd(data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Absolute URL for a site path (adds the directory-format trailing slash). */
export function absoluteUrl(site: URL | string, path: string): string {
  return new URL(withTrailingSlash(path), site).href;
}

const orgId = (site: URL | string) => `${absoluteUrl(site, '/')}#organization`;

export function organizationLd(site: URL | string): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': orgId(site),
    name: BRAND.name,
    url: absoluteUrl(site, '/'),
    logo: new URL('/icon-512.png', site).href,
    email: BRAND.supportEmail,
    contactPoint: {
      '@type': 'ContactPoint',
      contactType: 'customer support',
      email: BRAND.supportEmail,
      url: absoluteUrl(site, '/help/contact/'),
      availableLanguage: ['English'],
    },
  };
}

export function websiteLd(site: URL | string): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: BRAND.name,
    url: absoluteUrl(site, '/'),
    publisher: { '@id': orgId(site) },
  };
}

/** SoftwareApplication with one Offer per plan and billing interval (prices from the shared plans). */
export function softwareApplicationLd(site: URL | string, description: string): JsonLd {
  const intervals: BillingInterval[] = ['month', 'year'];
  const offers = PLAN_IDS.flatMap((id) =>
    intervals.map((interval) => {
      const price = intervalPrice(PLANS[id], interval);
      return {
        '@type': 'Offer',
        name: `${PLANS[id].name} (${interval === 'month' ? 'monthly' : 'yearly'})`,
        price: price.amount,
        priceCurrency: 'USD',
        url: absoluteUrl(site, '/pricing/'),
        availability: 'https://schema.org/InStock',
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: price.amount,
          priceCurrency: 'USD',
          billingDuration: interval === 'month' ? 'P1M' : 'P1Y',
          unitText: interval === 'month' ? 'MONTH' : 'YEAR',
        },
      };
    }),
  );
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: BRAND.name,
    description,
    url: absoluteUrl(site, '/'),
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web browser',
    publisher: { '@id': orgId(site) },
    offers,
  };
}

export function faqPageLd(items: readonly FaqItem[]): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a.join('\n\n') },
    })),
  };
}

export interface Crumb {
  name: string;
  /** Site path; omitted for the current page (rendered as plain text). */
  path?: string;
}

/** BreadcrumbList; the last crumb falls back to `currentPath` when it has no path of its own. */
export function breadcrumbLd(site: URL | string, crumbs: readonly Crumb[], currentPath: string): JsonLd {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: absoluteUrl(site, c.path ?? currentPath),
    })),
  };
}

export function articleLd(opts: {
  site: URL | string;
  path: string;
  title: string;
  description: string;
  updated: Date;
  section?: string;
}): JsonLd {
  const url = absoluteUrl(opts.site, opts.path);
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: opts.title,
    description: opts.description,
    dateModified: opts.updated.toISOString(),
    datePublished: opts.updated.toISOString(),
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    ...(opts.section ? { articleSection: opts.section } : {}),
    author: { '@id': orgId(opts.site) },
    publisher: {
      '@type': 'Organization',
      '@id': orgId(opts.site),
      name: BRAND.name,
      logo: { '@type': 'ImageObject', url: new URL('/icon-512.png', opts.site).href },
    },
    image: new URL('/og.png', opts.site).href,
  };
}
