/**
 * Professional's custom short domain and custom link endings (SC-1): the helpers the wizard and the code detail
 * page use to build POST/PATCH bodies and previews, and the "Short link" controls themselves.
 */
import { CreateCodeInputSchema, type Domain } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SHORT_URL } from '../src/app/api/client';
import { ShortLinkFields, domainOptions } from '../src/app/components/codes/ShortLinkFields';
import {
  customSlugError,
  defaultDomainId,
  defaultShortHost,
  shortBaseFor,
  shortLinkCreateInput,
  shortLinkFieldErrors,
  shortLinkOfCode,
  shortLinkPatch,
  shortLinkPreview,
  usableDomains,
} from '../src/app/components/codes/shortLink';
import { PREVIEW_SLUG, previewPayload } from '../src/app/lib/render';

function domain(id: string, hostname: string, status: Domain['status']): Domain {
  return { id, hostname, status, verification: null, createdAt: 1, updatedAt: 1 };
}

const ACTIVE = domain('d1', 'qr.brand.com', 'active');
const PENDING = domain('d2', 'go.brand.com', 'pending');
const PRO = { canDomain: true, canSlug: true };
const NONE = { canDomain: false, canSlug: false };

describe('short-link helpers', () => {
  it('offers only connected domains and preselects the workspace domain', () => {
    expect(usableDomains([PENDING, ACTIVE])).toEqual([ACTIVE]);
    expect(usableDomains(undefined)).toEqual([]);
    expect(defaultDomainId([PENDING, ACTIVE])).toBe('d1');
    expect(defaultDomainId([PENDING])).toBe('');
  });

  it('builds the short link the code will encode', () => {
    expect(shortBaseFor('d1', [ACTIVE])).toBe('https://qr.brand.com');
    expect(shortBaseFor('', [ACTIVE])).toBe(SHORT_URL);
    expect(shortBaseFor('gone', [ACTIVE])).toBe(SHORT_URL);
    expect(shortLinkPreview('https://qr.brand.com', ' spring-menu ')).toBe(
      'https://qr.brand.com/spring-menu',
    );
    expect(shortLinkPreview('https://qr.brand.com', '')).toBe(`https://qr.brand.com/${PREVIEW_SLUG}`);
    expect(defaultShortHost('https://q.example.com/')).toBe('q.example.com');
  });

  it('previews the chosen domain and ending so the pattern density matches the real code', () => {
    expect(previewPayload('url', 'dynamic', {}, null, 'https://qr.brand.com', 'spring-menu')).toEqual({
      payload: 'https://qr.brand.com/spring-menu',
      placeholder: true,
    });
    expect(previewPayload('url', 'dynamic', {}, null, 'https://qr.brand.com').payload).toBe(
      `https://qr.brand.com/${PREVIEW_SLUG}`,
    );
    // a saved code always shows its real payload
    expect(previewPayload('url', 'dynamic', {}, 'https://q.x/abc', 'https://qr.brand.com', 'x').payload).toBe(
      'https://q.x/abc',
    );
  });

  it('checks the ending format like the API does', () => {
    expect(customSlugError('')).toBeNull();
    expect(customSlugError('   ')).toBeNull();
    expect(customSlugError('spring-menu')).toBeNull();
    expect(customSlugError('Spring_Menu_2026')).toBeNull();
    expect(customSlugError('ab')).toMatch(/3–32/);
    expect(customSlugError('spring menu')).toMatch(/3–32/);
    expect(customSlugError('a/b/c')).toMatch(/3–32/);
    expect(customSlugError('x'.repeat(33))).toMatch(/3–32/);
    expect(customSlugError('', true)).toMatch(/Enter the end of the link/);
  });

  it('sends domainId and slug on create only when the plan allows them and the user chose them', () => {
    expect(shortLinkCreateInput({ domainId: 'd1', slug: ' spring-menu ' }, PRO)).toEqual({
      domainId: 'd1',
      slug: 'spring-menu',
    });
    expect(shortLinkCreateInput({ domainId: '', slug: '' }, PRO)).toEqual({});
    expect(shortLinkCreateInput({ domainId: 'd1', slug: 'spring-menu' }, NONE)).toEqual({});
    expect(
      shortLinkCreateInput({ domainId: 'd1', slug: 'spring-menu' }, { canDomain: true, canSlug: false }),
    ).toEqual({ domainId: 'd1' });

    // …and the result is a valid POST /codes body
    const body = {
      name: 'Spring menu',
      type: 'url' as const,
      mode: 'dynamic' as const,
      content: { url: 'https://example.com/menu' },
      ...shortLinkCreateInput({ domainId: 'd1', slug: 'spring-menu' }, PRO),
    };
    const parsed = CreateCodeInputSchema.parse(body);
    expect(parsed.domainId).toBe('d1');
    expect(parsed.slug).toBe('spring-menu');
  });

  it('patches only what changed on a saved code', () => {
    const code = { domainId: null, slug: 'Ab3dE7x' };
    expect(shortLinkOfCode(code)).toEqual({ domainId: '', slug: 'Ab3dE7x' });
    expect(shortLinkPatch({ domainId: '', slug: 'Ab3dE7x' }, code, PRO)).toEqual({});
    expect(shortLinkPatch({ domainId: 'd1', slug: 'Ab3dE7x' }, code, PRO)).toEqual({ domainId: 'd1' });
    expect(shortLinkPatch({ domainId: '', slug: 'spring-menu' }, code, PRO)).toEqual({ slug: 'spring-menu' });
    expect(
      shortLinkPatch({ domainId: '', slug: 'Ab3dE7x' }, { domainId: 'd1', slug: 'Ab3dE7x' }, PRO),
    ).toEqual({
      domainId: null,
    });
    expect(shortLinkPatch({ domainId: 'd1', slug: 'spring-menu' }, code, NONE)).toEqual({});
  });

  it('maps API errors onto the short-link fields', () => {
    expect(
      shortLinkFieldErrors({ slug: 'This short link is already taken. Try another one.', name: 'x' }),
    ).toEqual({ slug: 'This short link is already taken. Try another one.' });
    expect(shortLinkFieldErrors(undefined)).toEqual({});
  });
});

function render(node: ReactNode): string {
  const qc = new QueryClient();
  return renderToString(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  ).replaceAll('<!-- -->', '');
}

describe('ShortLinkFields', () => {
  it('lets Professional pick a connected domain and a custom ending', () => {
    const html = render(
      <ShortLinkFields
        value={{ domainId: 'd1', slug: 'spring-menu' }}
        onChange={() => undefined}
        perms={PRO}
        domains={[ACTIVE, PENDING]}
      />,
    );
    expect(html).toContain('Domain');
    expect(html).toContain('qr.brand.com');
    expect(html).not.toContain('go.brand.com'); // not connected yet
    expect(html).toContain('Link ending');
    expect(html).toContain('value="spring-menu"');
    expect(html).toContain('qr.brand.com/spring-menu');
  });

  it('points to the Domains page when no domain is connected', () => {
    const html = render(
      <ShortLinkFields
        value={{ domainId: '', slug: '' }}
        onChange={() => undefined}
        perms={PRO}
        domains={[PENDING]}
      />,
    );
    expect(html).toContain('Add one on the Domains page');
    expect(html).toContain('random ending');
  });

  it('keeps a code’s current domain in the list even when it is not connected any more', () => {
    const options = domainOptions([ACTIVE, PENDING], 'd2');
    expect(options.map((o) => o.label)).toEqual([
      `${defaultShortHost()} (our short domain)`,
      'qr.brand.com',
      'go.brand.com (not connected)',
    ]);
  });

  it('shows an upsell instead of the controls below Professional', () => {
    const html = render(
      <ShortLinkFields
        value={{ domainId: '', slug: '' }}
        onChange={() => undefined}
        perms={NONE}
        domains={[]}
      />,
    );
    expect(html).toContain('available on Professional');
    expect(html).not.toContain('Link ending');
  });
});
