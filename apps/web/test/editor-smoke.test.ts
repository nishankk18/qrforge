/**
 * Render smoke tests (server-side render in Node, no DOM): every content form, every landing mock, the designer,
 * the download panel and the wizard's first steps render without throwing and contain the expected copy.
 * Effects (uploads, scan test, focus) don't run in SSR; their logic is covered by the unit tests.
 */
import {
  DEFAULT_DESIGN,
  PLANS,
  QR_TYPES,
  QR_TYPE_IDS,
  QR_TYPE_SAMPLES,
  type Design,
  type QrTypeId,
} from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ContentForm, emptyContent } from '../src/app/components/content/ContentForm';
import { Designer } from '../src/app/components/designer/Designer';
import { DownloadPanel } from '../src/app/components/download/DownloadDialog';
import { LandingMock, hasLandingMock } from '../src/app/components/preview/LandingMock';
import { LandingPreview } from '../src/app/components/preview/LandingPreview';
import { QrPreview } from '../src/app/components/preview/QrPreview';
import NewCodePage from '../src/app/pages/editor/NewCodePage';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const design: Design = JSON.parse(JSON.stringify(DEFAULT_DESIGN));

function fakeMe(overrides: Partial<Me> = {}): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: false,
      marketingOptIn: false,
      createdAt: 0,
    },
    org: { id: 'o1', name: 'Cafe', brandDesign: null, onboarding: {}, createdAt: 0 },
    role: 'owner',
    orgs: [{ id: 'o1', name: 'Cafe', role: 'owner' }],
    plan: {
      plan: 'advanced',
      source: 'trial',
      trialEndsAt: Date.now() + 5 * 86_400_000,
      limits: PLANS.advanced.limits,
      features: PLANS.advanced.features,
      subscription: null,
      expiredAt: null,
      dataDeletionAt: null,
    },
    usage: { dynamicCodes: 3, staticCodes: 1, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 },
    ...overrides,
  };
}

function render(node: ReactNode, opts: { me?: Me; url?: string } = {}): string {
  const qc = new QueryClient();
  qc.setQueryData(['me'], opts.me ?? fakeMe());
  return renderToString(
    h(
      QueryClientProvider,
      { client: qc },
      h(ToastProvider, null, h(ConfirmProvider, null, h(MemoryRouter, { initialEntries: [opts.url ?? '/'] }, node))),
    ),
  );
}

const noop = () => undefined;

describe('ContentForm renders every type', () => {
  it.each(QR_TYPE_IDS)('%s (empty and sample, both modes)', (type: QrTypeId) => {
    for (const mode of QR_TYPES[type].modes) {
      const empty = render(h(ContentForm, { type, mode, value: emptyContent(type), onChange: noop }));
      expect(empty.length).toBeGreaterThan(100);
      const sample = render(
        h(ContentForm, {
          type,
          mode,
          value: { ...emptyContent(type), ...(QR_TYPE_SAMPLES[type] as Record<string, unknown>) },
          onChange: noop,
          errors: { _form: 'Form level problem' },
        }),
      );
      expect(sample).toContain('Form level problem');
      // Page colour picker only for hosted types in dynamic mode.
      expect(sample.includes('Page colour')).toBe(mode === 'dynamic' && QR_TYPES[type].hosted);
    }
  });

  it('shows field errors next to the right input', () => {
    const html = render(
      h(ContentForm, {
        type: 'links',
        mode: 'dynamic',
        value: { title: '', links: [{ label: '', url: '' }] },
        onChange: noop,
        errors: { 'links.0.url': 'Enter a web address' },
      }),
    );
    expect(html).toContain('Enter a web address');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('data-path="links.0.url"');
  });

  it('escapes user text', () => {
    const html = render(
      h(ContentForm, { type: 'text', mode: 'static', value: { text: '<script>alert(1)</script>' }, onChange: noop }),
    );
    expect(html).not.toContain('<script>alert(1)</script>');
  });
});

describe('landing previews', () => {
  it.each(QR_TYPE_IDS.filter(hasLandingMock))('%s mock renders the sample and escapes text', (type) => {
    const content = { ...(QR_TYPE_SAMPLES[type] as Record<string, unknown>), theme: '#2B4C9B' };
    const html = render(h(LandingMock, { type, content }));
    expect(html).toContain('Made with');
    expect(html).toContain('#2B4C9B');
    const evil = render(h(LandingMock, { type, content: { title: '<img src=x onerror=alert(1)>', businessName: '<b>x</b>' } }));
    expect(evil).not.toContain('<img src=x');
    expect(evil).not.toContain('<b>x</b>');
  });

  it('shows where redirect codes go and iframes saved codes', () => {
    const redirect = render(h(LandingPreview, { type: 'url', content: { url: 'https://example.com/menu' } }));
    expect(redirect).toContain('Opens example.com');
    const wifi = render(h(LandingPreview, { type: 'wifi', mode: 'static', content: { ssid: 'Guest', encryption: 'nopass' } }));
    expect(wifi).toContain('Joins the WiFi network Guest');
    const saved = render(h(LandingPreview, { type: 'menu', content: {}, shortUrl: 'https://q.example/Ab3dE9x' }));
    expect(saved).toContain('src="https://q.example/Ab3dE9x?preview=1"');
    expect(saved).toContain('sandbox=');
    // unsafe short URLs are never framed
    const unsafe = render(h(LandingPreview, { type: 'menu', content: {}, shortUrl: 'javascript:alert(1)' }));
    expect(unsafe).not.toContain('<iframe');
  });
});

describe('designer, preview and downloads', () => {
  it('QrPreview renders an inline SVG with a label', () => {
    const html = render(h(QrPreview, { payload: 'https://q.example/Ab3dE9x', design, size: 200, label: 'Menu code' }));
    expect(html).toContain('aria-label="Menu code"');
    expect(html).toContain('<svg');
  });

  it('QrPreview shows a friendly message when the content does not fit', () => {
    const html = render(h(QrPreview, { payload: 'x'.repeat(8000), design: { ...design, ecc: 'H' }, size: 200 }));
    expect(html).not.toContain('<svg aria-hidden="true" focusable="false" style');
    expect(html).toMatch(/too much content/i);
  });

  it('Designer renders all sections', () => {
    const html = render(h(Designer, { design, onChange: noop, payload: 'https://q.example/preview' }));
    for (const text of ['Colours', 'Shapes', 'Logo', 'Frame', 'Advanced', 'Brand kit', 'Templates', 'Scannability']) {
      expect(html).toContain(text);
    }
  });

  it('DownloadPanel renders the formats and a slugified file name', () => {
    const html = render(h(DownloadPanel, { payload: 'https://q.example/Ab3dE9x', design, name: 'Spring menu · tables' }));
    for (const f of ['PNG', 'SVG', 'PDF', 'EPS']) expect(html).toContain(f);
    expect(html).toContain('spring-menu-tables-1024.png');
  });
});

describe('NewCodePage', () => {
  it('starts on the type step with every type', () => {
    const html = render(h(NewCodePage), { url: '/codes/new' });
    expect(html).toContain('What should your code do?');
    for (const t of QR_TYPE_IDS) expect(html).toContain(QR_TYPES[t].label);
    expect(html).toContain('Trial · 5 days left');
  });

  it('preselects ?type= and shows the mode choice with quotas for types that offer both', () => {
    const html = render(h(NewCodePage), { url: '/codes/new?type=vcard' });
    expect(html).toContain('Static or dynamic?');
    expect(html).toContain('47 of 50 dynamic codes left');
    expect(html).toContain('999 of 1,000 static codes left');
    expect(html).toContain('Recommended');
    expect(html).toContain('Works while your plan is active.');
    expect(html).toContain('nobody can switch it off');
  });

  it('hides the choice for link types and explains that static is only for WiFi, vCard, event and text', () => {
    for (const type of ['url', 'email', 'sms', 'phone', 'location', 'whatsapp'] as const) {
      const html = render(h(NewCodePage), { url: `/codes/new?type=${type}` });
      expect(html, type).not.toContain('Static or dynamic?');
      expect(html).toContain(`${QR_TYPES[type].label} codes are dynamic`);
      expect(html).toContain('They open a short link, so you can change where they lead at any time');
      expect(html).toContain('Static codes are only available for WiFi, vCard, event and text codes.');
      expect(html).toContain('47 of 50 dynamic codes left');
      expect(html).not.toContain('static codes left');
    }
    const wifi = render(h(NewCodePage), { url: '/codes/new?type=wifi' });
    expect(wifi).not.toContain('Static or dynamic?');
    expect(wifi).toContain('WiFi codes are static');
    expect(wifi).toContain('the code keeps working even if your plan ends');
  });

  it('explains when nothing can be created', () => {
    const expired = fakeMe({
      plan: {
        plan: 'none',
        source: 'none',
        trialEndsAt: 0,
        limits: { ...PLANS.starter.limits, dynamicCodes: 0, staticCodes: 0 },
        features: PLANS.starter.features,
        subscription: null,
        expiredAt: Date.now() - 86_400_000,
        dataDeletionAt: Date.now() + 364 * 86_400_000,
      },
    });
    // (the router shows the lock screen for this route; the page itself still explains it)
    expect(render(h(NewCodePage), { me: expired, url: '/codes/new' })).toContain('Your plan has ended');
    const viewer = fakeMe({ role: 'viewer' });
    expect(render(h(NewCodePage), { me: viewer, url: '/codes/new' })).toContain('View-only access');
  });
});
