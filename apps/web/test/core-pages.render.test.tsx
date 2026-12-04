/**
 * Render smoke tests for the WEB-APP-CORE pages (no DOM library installed, so we server-render with react-dom/server
 * and a pre-seeded query cache). They catch render-time crashes and check that key UI and copy is present.
 */
import { DEFAULT_DESIGN, getEffectivePlan } from '@qrforge/shared';
import type { Code, CodeSummary, Folder, ListCodesResponse, ListResponse, Me } from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../src/app/api/client';
import { buildCodeMenu } from '../src/app/components/codes/CodeItems';
import { DEFAULT_LIST_STATE, listStateToQuery } from '../src/app/components/codes/codeList';
import InvitePage from '../src/app/pages/auth/InvitePage';
import LoginPage from '../src/app/pages/auth/LoginPage';
import CodeDetailPage from '../src/app/pages/codes/CodeDetailPage';
import CodesPage from '../src/app/pages/codes/CodesPage';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const NOW = Date.now();
const DAY = 86_400_000;

function makeMe(patch: Partial<Me> = {}, planOverride?: 'starter' | 'advanced' | 'professional'): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: false,
      marketingOptIn: false,
      createdAt: NOW - 10 * DAY,
    },
    org: { id: 'o1', name: 'Acme', brandDesign: null, onboarding: {}, createdAt: NOW - 2 * DAY },
    role: 'owner',
    orgs: [{ id: 'o1', name: 'Acme', role: 'owner' }],
    plan: getEffectivePlan({ trialEndsAt: NOW + 5 * DAY, planOverride }, [], NOW),
    usage: { dynamicCodes: 2, staticCodes: 1, scansThisMonth: 12, seats: 1, domains: 0, storageBytes: 0 },
    ...patch,
  };
}

function summary(patch: Partial<CodeSummary>): CodeSummary {
  return {
    id: 'c1',
    name: 'Spring menu',
    type: 'url',
    mode: 'dynamic',
    slug: 'abc1234',
    shortUrl: 'https://q.example.com/abc1234',
    qrPayload: 'https://q.example.com/abc1234',
    domainId: null,
    folderId: 'f1',
    design: DEFAULT_DESIGN,
    status: 'active',
    blockedReason: null,
    utm: null,
    tags: ['print'],
    scanCount: 4812,
    lastScanAt: NOW - 3600_000,
    createdAt: NOW - 5 * DAY,
    updatedAt: NOW - 7200_000,
    deletedAt: null,
    destination: 'https://example.com/menu',
    hasPassword: false,
    ...patch,
  };
}

function fullCode(patch: Partial<Code> = {}): Code {
  const { destination: _d, hasPassword: _h, ...base } = summary({});
  return {
    ...base,
    content: { url: 'https://example.com/menu' },
    rules: {
      hasPassword: true,
      scanLimit: 500,
      geo: [{ countries: ['DE', 'AT'], url: 'https://example.com/de' }],
      ab: {
        variants: [
          { url: 'https://example.com/a', weight: 60 },
          { url: 'https://example.com/b', weight: 40 },
        ],
      },
    },
    pixels: { metaPixelId: '123456789' },
    utm: { source: 'flyer', medium: undefined, campaign: undefined, term: undefined, content: undefined },
    ...patch,
  } as Code;
}

function render(
  ui: ReactNode,
  { path, entry, seed }: { path: string; entry: string; seed: (qc: QueryClient) => void },
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(qc);
  // React separates adjacent text nodes with <!-- --> in server output; drop them so copy can be matched
  return renderToString(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <ConfirmProvider>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path={path} element={ui} />
            </Routes>
          </MemoryRouter>
        </ConfirmProvider>
      </ToastProvider>
    </QueryClientProvider>,
  ).replaceAll('<!-- -->', '');
}

const folders: ListResponse<Folder> = {
  items: [{ id: 'f1', name: 'Restaurant', codeCount: 2, createdAt: NOW - DAY }],
  total: 1,
};

beforeEach(() => {
  // nothing should hit the network while server-rendering
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('LoginPage', () => {
  it('renders the sign-in form', () => {
    const html = render(<LoginPage />, {
      path: '/login',
      entry: '/login?redirect=%2Fapp%2Fcodes%2Fc1',
      seed: () => {},
    });
    expect(html).toContain('Sign in to QRForge');
    expect(html).toContain('Email me a sign-in link');
    expect(html).toContain('No password needed');
  });

  it('shows the trial copy and link errors', () => {
    const html = render(<LoginPage />, {
      path: '/login',
      entry: '/login?signup=1&error=link_expired',
      seed: () => {},
    });
    expect(html).toContain('Start your 7-day free trial. No card needed.');
    expect(html).toContain('expired');
  });

  it('shows Google only when the provider is configured', () => {
    const html = render(<LoginPage />, {
      path: '/login',
      entry: '/login',
      seed: (qc) => qc.setQueryData(queryKeys.providers, { google: true }),
    });
    expect(html).toContain('Continue with Google');
    expect(html).toContain('/api/auth/google/start');
  });
});

describe('InvitePage', () => {
  it('explains a missing token', () => {
    const html = render(<InvitePage />, { path: '/invite', entry: '/invite', seed: () => {} });
    expect(html).toContain('This invite link is incomplete');
  });

  it('starts accepting when signed in', () => {
    const html = render(<InvitePage />, {
      path: '/invite',
      entry: '/invite?token=abcdefghijklmnop',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe()),
    });
    expect(html).toContain('Joining the workspace');
  });
});

describe('CodesPage', () => {
  const list: ListCodesResponse = {
    items: [
      summary({}),
      summary({
        id: 'c2',
        name: 'Guest WiFi',
        type: 'wifi',
        mode: 'static',
        slug: null,
        shortUrl: null,
        qrPayload: 'WIFI:S:x;;',
        folderId: null,
      }),
      summary({ id: 'c3', name: 'Flyer coupon', type: 'coupon', status: 'paused' }),
    ],
    total: 3,
  };

  it('renders tiles, checklist, folders and rows', () => {
    const html = render(<CodesPage />, {
      path: '/',
      entry: '/',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.codes(listStateToQuery(DEFAULT_LIST_STATE)), list);
        qc.setQueryData(queryKeys.folders, folders);
      },
    });
    expect(html).toContain('QR codes');
    expect(html).toContain('Dynamic codes');
    expect(html).toContain('2 / 50');
    expect(html).toContain('Get started');
    expect(html).toContain('Restaurant');
    expect(html).toContain('Spring menu');
    expect(html).toContain('q.example.com/abc1234');
    expect(html).toContain('Guest WiFi');
    expect(html).toContain('Paused');
    expect(html).toContain('1–3 of 3 codes');
  });

  it('shows the first-code empty state', () => {
    const html = render(<CodesPage />, {
      path: '/',
      entry: '/',
      seed: (qc) => {
        qc.setQueryData(
          queryKeys.me,
          makeMe({ usage: { dynamicCodes: 0, staticCodes: 0, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 } }),
        );
        qc.setQueryData(queryKeys.codes(listStateToQuery(DEFAULT_LIST_STATE)), { items: [], total: 0 });
        qc.setQueryData(queryKeys.folders, { items: [], total: 0 });
      },
    });
    expect(html).toContain('Create your first QR code');
  });

  it('renders the trash view', () => {
    const state = { ...DEFAULT_LIST_STATE, trash: true };
    const html = render(<CodesPage />, {
      path: '/',
      entry: '/?trash=1',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.codes(listStateToQuery(state)), { items: [], total: 0 });
        qc.setQueryData(queryKeys.folders, folders);
      },
    });
    expect(html).toContain('Trash is empty');
    expect(html).not.toContain('Get started');
  });

  it('hides editing for viewers', () => {
    const html = render(<CodesPage />, {
      path: '/',
      entry: '/',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe({ role: 'viewer' }));
        qc.setQueryData(queryKeys.codes(listStateToQuery(DEFAULT_LIST_STATE)), list);
        qc.setQueryData(queryKeys.folders, folders);
      },
    });
    expect(html).not.toContain('New QR code');
    expect(html).not.toContain('Select all codes on this page');
  });
});

describe('CodeDetailPage', () => {
  const seed =
    (code: Code, me = makeMe({}, 'professional')) =>
    (qc: QueryClient) => {
      qc.setQueryData(queryKeys.me, me);
      qc.setQueryData(queryKeys.code(code.id), code);
      qc.setQueryData(queryKeys.folders, folders);
    };

  it('renders the header, preview column and content tab', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1',
      seed: seed(fullCode()),
    });
    expect(html).toContain('Spring menu');
    expect(html).toContain('Copy short link');
    expect(html).toContain('What people see');
    expect(html).toContain('View analytics');
    expect(html).toContain('Rules');
    expect(html).toContain('Tracking');
  });

  it('lets Professional change the domain and ending of a dynamic code (SC-1)', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1',
      seed: (qc) => {
        seed(fullCode())(qc);
        const domain = (id: string, hostname: string, status: 'active' | 'pending') => ({
          id,
          hostname,
          status,
          verification: null,
          createdAt: 1,
          updatedAt: 1,
        });
        qc.setQueryData(queryKeys.domains, {
          items: [domain('d1', 'qr.brand.com', 'active'), domain('d2', 'go.brand.com', 'pending')],
          total: 2,
          cnameTarget: 'domains.example.com',
          limit: 1,
        });
      },
    });
    expect(html).toContain('id="short-link-title"');
    expect(html).toContain('Link ending');
    expect(html).toContain('value="abc1234"');
    expect(html).toContain('qr.brand.com');
    expect(html).not.toContain('go.brand.com');
    expect(html).toContain('Only change them before you print');
  });

  it('shows no short-link controls below Professional', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1',
      seed: seed(fullCode(), makeMe({}, 'advanced')),
    });
    expect(html).not.toContain('id="short-link-title"');
    expect(html).not.toContain('Link ending');
  });

  it('renders the rules editor with smart redirects', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1?tab=rules',
      seed: seed(fullCode()),
    });
    expect(html).toContain('Stop after a number of scans');
    expect(html).toContain('Change password');
    expect(html).toContain('By country');
    expect(html).toContain('Total: 100 %');
    expect(html).toContain('Save rules');
  });

  it('gates smart redirects on lower plans', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1?tab=rules',
      seed: seed(fullCode(), makeMe({}, 'advanced')),
    });
    expect(html).toContain('Smart redirects is available on Professional');
  });

  it('renders the tracking tab with a live UTM preview', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1?tab=tracking',
      seed: seed(fullCode()),
    });
    expect(html).toContain('https://example.com/menu?utm_source=flyer');
    expect(html).toContain('Meta Pixel ID');
  });

  it('makes static content read-only and hides rules/tracking', () => {
    const code = fullCode({
      id: 'c2',
      name: 'Guest WiFi',
      type: 'wifi',
      mode: 'static',
      slug: null,
      shortUrl: null,
      qrPayload: 'WIFI:T:WPA;S:Guest;P:pw;;',
      content: { ssid: 'Guest', password: 'pw', encryption: 'WPA' },
      rules: { hasPassword: false },
    } as Partial<Code>);
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c2?tab=rules',
      seed: seed(code),
    });
    expect(html).toContain('Static codes can&#x27;t change after printing');
    expect(html).toContain('Duplicate as new code');
    expect(html).not.toContain('Save rules');
    expect(html).not.toContain('>Tracking<');
  });

  it('shows the trash banner for deleted codes', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c1',
      seed: seed(fullCode({ deletedAt: NOW - DAY })),
    });
    expect(html).toContain('This code is in the trash');
    expect(html).toContain('Restore');
    expect(html).toContain('It doesn&#x27;t work while it&#x27;s here.');
  });

  const legacyStatic = () =>
    fullCode({
      id: 'c9',
      name: 'Old flyer',
      type: 'url',
      mode: 'static',
      slug: null,
      shortUrl: null,
      qrPayload: 'https://example.com/menu',
      content: { url: 'https://example.com/menu' },
      rules: { hasPassword: false },
      pixels: null,
      utm: null,
    } as Partial<Code>);

  it('shows a static link code made before link types became dynamic-only, read-only, with a dynamic copy', () => {
    const html = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c9',
      seed: seed(legacyStatic()),
    });
    // still displayed as printed
    expect(html).toContain('Old flyer');
    expect(html).toContain('Static');
    expect(html).toMatch(
      /<input[^>]*value="https:\/\/example.com\/menu"[^>]*disabled=""|<input[^>]*disabled=""[^>]*value="https:\/\/example.com\/menu"/,
    );
    expect(html).toContain('https://example.com/menu</p>'); // the payload under the preview
    expect(html).toContain('Static codes can&#x27;t change after printing');
    expect(html).toContain('This code keeps working as printed, and nobody can switch it off');
    expect(html).toContain(
      'New Website URL codes are always dynamic, so to change where it leads, make a dynamic copy and print that instead.',
    );
    // the static copy is gone: a new static Website URL code can't be created any more
    expect(html).toContain('>Make a dynamic copy</button>');
    expect(html).not.toContain('Duplicate as new code');
    expect(html).not.toContain('>Duplicate</button>');
    expect(html).toContain('Download');
  });

  it('keeps "Duplicate" for static types that can still be static, and is honest about deleting them', () => {
    const wifi = fullCode({
      id: 'c2',
      name: 'Guest WiFi',
      type: 'wifi',
      mode: 'static',
      slug: null,
      shortUrl: null,
      qrPayload: 'WIFI:T:WPA;S:Guest;P:pw;;',
      content: { ssid: 'Guest', password: 'pw', encryption: 'WPA' },
      rules: { hasPassword: false },
    } as Partial<Code>);
    const html = render(<CodeDetailPage />, { path: '/codes/:id', entry: '/codes/c2', seed: seed(wifi) });
    expect(html).toContain('>Duplicate</button>');
    expect(html).toContain('Duplicate as new code');
    expect(html).toContain('so it keeps working as printed and nobody can switch it off');

    const trashed = render(<CodeDetailPage />, {
      path: '/codes/:id',
      entry: '/codes/c2',
      seed: seed({ ...wifi, deletedAt: NOW - DAY }),
    });
    expect(trashed).toContain('This code is in the trash');
    expect(trashed).toContain(
      'Printed copies keep working, because a static code holds its data inside the pattern.',
    );
    expect(trashed).not.toContain('It doesn&#x27;t work while it&#x27;s here.');
  });
});

describe('code row menu', () => {
  const handlers = {
    trash: false,
    canEdit: true,
    onDownload: () => undefined,
    onDuplicate: () => undefined,
    onToggleStatus: () => undefined,
    onMove: () => undefined,
    onTrash: () => undefined,
    onRestore: () => undefined,
    onDeleteForever: () => undefined,
  };
  const labels = (patch: Partial<CodeSummary>) => buildCodeMenu(summary(patch), handlers).map((i) => i.label);

  it('offers no static duplicate of a static link code (its page offers a dynamic copy)', () => {
    expect(labels({ type: 'url', mode: 'static', shortUrl: null, slug: null })).not.toContain('Duplicate');
    expect(labels({ type: 'whatsapp', mode: 'static', shortUrl: null, slug: null })).not.toContain(
      'Duplicate',
    );
    expect(labels({ type: 'url', mode: 'dynamic' })).toContain('Duplicate');
    expect(labels({ type: 'wifi', mode: 'static', shortUrl: null, slug: null })).toContain('Duplicate');
    expect(labels({ type: 'vcard', mode: 'static', shortUrl: null, slug: null })).toContain('Duplicate');
  });
});
