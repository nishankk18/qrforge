/**
 * Render smoke tests for the WEB-APP-2 pages (analytics, bulk, team, domains, billing, settings, support, admin).
 * Server-rendered with react-dom/server and a pre-seeded query cache (no DOM library installed, no network),
 * so they catch render-time crashes and check the key copy, gating and states.
 */
import { DEFAULT_DESIGN, PLANS, getEffectivePlan, type PlanInfo } from '@qrforge/shared';
import type {
  AdminOrgDetail,
  AdminStats,
  AdminTicketDetail,
  AnalyticsResponse,
  BillingResponse,
  DomainsResponse,
  ListCodesResponse,
  ListTicketsResponse,
  Me,
  TeamResponse,
  TicketDetail,
} from '@qrforge/shared/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../src/app/api/client';
import { presetRange } from '../src/app/components/analytics/range';
import { ADMIN_STATS_STALE_MS, adminStatsQuery } from '../src/app/pages/admin/AdminOverview';
import AdminPage from '../src/app/pages/admin/AdminPage';
import AnalyticsPage from '../src/app/pages/analytics/AnalyticsPage';
import BillingPage from '../src/app/pages/billing/BillingPage';
import BulkPage from '../src/app/pages/bulk/BulkPage';
import DomainsPage from '../src/app/pages/domains/DomainsPage';
import SettingsPage, { DeletionSummary } from '../src/app/pages/settings/SettingsPage';
import SupportPage from '../src/app/pages/support/SupportPage';
import SupportTicketPage, { ticketThread } from '../src/app/pages/support/SupportTicketPage';
import TeamPage from '../src/app/pages/team/TeamPage';
import { ConfirmProvider, ToastProvider } from '../src/app/ui';

const NOW = Date.now();
const DAY = 86_400_000;

function plan(kind: 'trial' | 'starter' | 'advanced' | 'professional' | 'none'): PlanInfo {
  if (kind === 'trial') return getEffectivePlan({ trialEndsAt: NOW + 5 * DAY }, [], NOW);
  if (kind === 'none') return getEffectivePlan({ trialEndsAt: NOW - DAY }, [], NOW);
  return getEffectivePlan(
    {},
    [
      {
        plan: kind,
        interval: 'year',
        status: 'active',
        currentPeriodEnd: NOW + 30 * DAY,
        cancelAtPeriodEnd: false,
      },
    ],
    NOW,
  );
}

function makeMe(p: PlanInfo = plan('trial'), patch: Partial<Me> = {}): Me {
  return {
    user: {
      id: 'u1',
      email: 'ann@example.com',
      name: 'Ann',
      avatarUrl: null,
      isAdmin: true,
      marketingOptIn: false,
      createdAt: NOW - 10 * DAY,
    },
    org: { id: 'o1', name: 'Acme', brandDesign: null, onboarding: {}, createdAt: NOW - 2 * DAY },
    role: 'owner',
    orgs: [{ id: 'o1', name: 'Acme', role: 'owner' }],
    plan: p,
    usage: { dynamicCodes: 2, staticCodes: 1, scansThisMonth: 12, seats: 1, domains: 0, storageBytes: 0 },
    ...patch,
  };
}

function render(
  ui: ReactNode,
  { path, entry, seed }: { path: string; entry: string; seed: (qc: QueryClient) => void },
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  seed(qc);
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

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => undefined)),
  );
});
afterEach(() => vi.unstubAllGlobals());

// ───────────────────────── analytics ─────────────────────────

function analytics(limited: boolean, total = 60): AnalyticsResponse {
  const { from, to } = presetRange('30d');
  const series = Array.from({ length: 30 }, (_, i) => {
    const d = new Date(Date.parse(`${from}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10);
    return { day: d, total: total ? (i % 7) + 1 : 0, unique: total ? 1 : 0 };
  });
  const empty = { cities: [], os: [], browsers: [], languages: [], hours: [], weekdays: [] };
  return {
    from,
    to,
    total,
    unique: limited ? 0 : 30,
    series,
    countries: total
      ? [
          { key: 'PT', count: 40 },
          { key: 'ES', count: 20 },
        ]
      : [],
    devices: total
      ? [
          { key: 'mobile', count: 55 },
          { key: 'desktop', count: 5 },
        ]
      : [],
    ...(limited
      ? empty
      : {
          cities: [{ key: 'Lisbon, PT', count: 30 }],
          os: [{ key: 'iOS', count: 33 }],
          browsers: [{ key: 'Safari', count: 30 }],
          languages: [{ key: 'pt-PT', count: 40 }],
          hours: Array.from({ length: 24 }, (_, h) => (h === 19 ? 9 : 1)),
          weekdays: [1, 2, 3, 4, 5, 6, 39],
        }),
    topCodes: total ? [{ id: 'c1', name: 'Spring menu', count: 60 }] : [],
    limited,
  };
}

const codesList: ListCodesResponse = { items: [], total: 3 };

function seedAnalytics(qc: QueryClient, me: Me, data: AnalyticsResponse, codeId = '') {
  qc.setQueryData(queryKeys.me, me);
  qc.setQueryData(
    queryKeys.codes({ mode: 'dynamic', sort: 'scans', pageSize: 100, view: 'analytics-picker' }),
    codesList,
  );
  qc.setQueryData(queryKeys.analytics({ codeId, from: data.from, to: data.to }), data);
}

describe('AnalyticsPage', () => {
  it('renders KPIs, the series, all panels and top codes on full analytics', () => {
    const html = render(<AnalyticsPage />, {
      path: '/analytics',
      entry: '/analytics',
      seed: (qc) => seedAnalytics(qc, makeMe(plan('advanced')), analytics(false)),
    });
    expect(html).toContain('Total scans');
    expect(html).toContain('Unique scanners');
    expect(html).toContain('Portugal');
    expect(html).toContain('Scans per day');
    expect(html).toContain('Show as table');
    expect(html).toContain('Operating systems');
    expect(html).toContain('Time of day');
    expect(html).toMatch(/Busiest: <strong[^>]*>19:00–20:00<\/strong>/);
    expect(html).toMatch(/Busiest: <strong[^>]*>Saturday<\/strong>/);
    expect(html).toContain('Top codes');
    expect(html).not.toContain('basic analytics');
  });

  it('shows the basic-analytics banner and locks extras on Starter', () => {
    const html = render(<AnalyticsPage />, {
      path: '/analytics',
      entry: '/analytics',
      seed: (qc) => seedAnalytics(qc, makeMe(plan('starter')), analytics(true)),
    });
    expect(html).toContain('basic analytics');
    expect(html).toContain('Available on Advanced');
    expect(html).toContain('See cities, operating systems, browsers, languages and busy times');
    expect(html).not.toContain('Operating systems</h2>');
  });

  it('shows the empty state with scan instructions', () => {
    const html = render(<AnalyticsPage />, {
      path: '/analytics',
      entry: '/analytics',
      seed: (qc) => seedAnalytics(qc, makeMe(plan('advanced')), analytics(false, 0)),
    });
    expect(html).toContain('No scans in this period');
    expect(html).toContain('Scan your code with your phone to see it here.');
  });
});

// ───────────────────────── bulk ─────────────────────────

describe('BulkPage', () => {
  it('shows the upgrade card on Starter', () => {
    const html = render(<BulkPage />, {
      path: '/bulk',
      entry: '/bulk',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe(plan('starter'))),
    });
    expect(html).toContain('Bulk creation is available on Advanced');
    expect(html).toContain('How bulk create works');
  });

  it('shows the template and upload steps on Advanced', () => {
    const html = render(<BulkPage />, {
      path: '/bulk',
      entry: '/bulk',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe(plan('advanced'))),
    });
    expect(html).toContain('1. Get the template');
    expect(html).toContain('Download CSV template');
    expect(html).toContain('2. Upload your file');
    expect(html).toContain('Choose a CSV file');
  });

  it('asks viewers to get the editor role', () => {
    const html = render(<BulkPage />, {
      path: '/bulk',
      entry: '/bulk',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe(plan('advanced'), { role: 'viewer' })),
    });
    expect(html).toContain('Only editors can create codes');
  });
});

// ───────────────────────── team ─────────────────────────

const team: TeamResponse = {
  members: [
    { userId: 'u1', email: 'ann@example.com', name: 'Ann', role: 'owner', createdAt: NOW - 9 * DAY },
    { userId: 'u2', email: 'bo@example.com', name: null, role: 'editor', createdAt: NOW - 2 * DAY },
  ],
  invites: [{ id: 'i1', email: 'cy@example.com', role: 'viewer', expiresAt: NOW + 5 * DAY }],
  seats: { used: 3, limit: 2 },
};

describe('TeamPage', () => {
  it('lists members and invites and flags full seats', () => {
    const html = render(<TeamPage />, {
      path: '/team',
      entry: '/team',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(plan('advanced')));
        qc.setQueryData(queryKeys.team, team);
      },
    });
    expect(html).toContain('bo@example.com');
    expect(html).toContain('(you)');
    expect(html).toContain('cy@example.com');
    expect(html).toContain('All seats are in use');
    expect(html).toContain('Role for bo@example.com');
    expect(html).toContain('Invite someone');
  });

  it('is read-only for viewers', () => {
    const html = render(<TeamPage />, {
      path: '/team',
      entry: '/team',
      seed: (qc) => {
        qc.setQueryData(
          queryKeys.me,
          makeMe(plan('advanced'), { role: 'viewer', user: { ...makeMe().user, id: 'u2' } }),
        );
        qc.setQueryData(queryKeys.team, team);
      },
    });
    expect(html).not.toContain('Invite someone');
    expect(html).not.toContain('Role for');
    expect(html).toContain('Only workspace admins can invite people');
  });
});

// ───────────────────────── domains ─────────────────────────

const domains: DomainsResponse = {
  items: [
    {
      id: 'd1',
      hostname: 'qr.acme.com',
      status: 'pending',
      verification: null,
      createdAt: NOW - DAY,
      updatedAt: NOW,
    },
  ],
  total: 1,
  cnameTarget: 'domains.qrforge.example',
  limit: 1,
};

describe('DomainsPage', () => {
  it('shows DNS records and status for Professional', () => {
    const html = render(<DomainsPage />, {
      path: '/domains',
      entry: '/domains',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(plan('professional')));
        qc.setQueryData(queryKeys.domains, domains);
      },
    });
    expect(html).toContain('qr.acme.com');
    expect(html).toContain('Waiting for DNS');
    expect(html).toContain('domains.qrforge.example');
    expect(html).toContain('Check status');
    expect(html).toContain('Delete one to add another');
  });

  it('shows the upgrade card without the feature', () => {
    const html = render(<DomainsPage />, {
      path: '/domains',
      entry: '/domains',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(plan('advanced')));
        qc.setQueryData(queryKeys.domains, { ...domains, items: [], total: 0, limit: 0 });
      },
    });
    expect(html).toContain('Custom domain is available on Professional');
    expect(html).not.toContain('Add a domain');
  });
});

// ───────────────────────── billing ─────────────────────────

function billing(p: PlanInfo, patch: Partial<BillingResponse> = {}): BillingResponse {
  return {
    plan: p,
    prices: {
      starter: PLANS.starter.prices,
      advanced: PLANS.advanced.prices,
      professional: PLANS.professional.prices,
    },
    portalAvailable: false,
    checkoutAvailable: true,
    ...patch,
  };
}

describe('BillingPage', () => {
  it('shows the trial, yearly prices first and every plan', () => {
    const p = plan('trial');
    const html = render(<BillingPage />, {
      path: '/billing',
      entry: '/billing',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(p));
        qc.setQueryData(queryKeys.billing, billing(p));
      },
    });
    expect(html).toContain('Free trial · Advanced features');
    expect(html).toContain('Yearly · save 20%');
    expect(html).toContain('$7.99');
    expect(html).toContain('Billed $95.88 yearly · you save $24');
    expect(html).toContain('Choose Professional');
    expect(html).toContain('Most popular');
  });

  it('explains when payments are not configured and offers the portal to subscribers', () => {
    const p = plan('advanced');
    const html = render(<BillingPage />, {
      path: '/billing',
      entry: '/billing',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(p));
        qc.setQueryData(queryKeys.billing, billing(p, { checkoutAvailable: false, portalAvailable: true }));
      },
    });
    expect(html).toContain('Online payments aren&#x27;t set up yet');
    expect(html).toContain('Manage billing and invoices');
    expect(html).toContain('Current plan');
  });

  it('sends a subscriber who cancelled at the period end to the portal, not to a checkout (BILL-3)', () => {
    const p = getEffectivePlan(
      {},
      [
        {
          plan: 'advanced',
          interval: 'month',
          status: 'active',
          currentPeriodEnd: NOW + 20 * DAY,
          cancelAtPeriodEnd: true,
        },
      ],
      NOW,
    );
    const html = render(<BillingPage />, {
      path: '/billing',
      entry: '/billing',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(p));
        qc.setQueryData(queryKeys.billing, billing(p, { portalAvailable: true }));
      },
    });
    expect(html).toContain('Cancelled. Your plan stays active until');
    expect(html).toContain('Upgrade to Professional');
    expect(html).toContain('Your subscription is set to end. Reopen it in the billing portal to change plans.');
    expect(html).not.toContain('Opens the billing portal, where plan changes are made.');
  });

  it('shows the checkout success state while the plan updates', () => {
    const p = plan('trial');
    const html = render(<BillingPage />, {
      path: '/billing',
      entry: '/billing?checkout=success',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(p));
        qc.setQueryData(queryKeys.billing, billing(p));
      },
    });
    expect(html).toContain('updating your plan');
  });

  it('is read-only for editors', () => {
    const p = plan('trial');
    const html = render(<BillingPage />, {
      path: '/billing',
      entry: '/billing',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe(p, { role: 'editor' }));
        qc.setQueryData(queryKeys.billing, billing(p));
      },
    });
    expect(html).toContain('Only workspace owners and admins can change the plan.');
  });
});

// ───────────────────────── settings & support ─────────────────────────

describe('SettingsPage', () => {
  it('renders the profile tab by default', () => {
    const html = render(<SettingsPage />, {
      path: '/settings',
      entry: '/settings',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe()),
    });
    expect(html).toContain('Your profile');
    expect(html).toContain('ann@example.com');
    expect(html).toContain('Product news and tips');
    expect(html).toContain('Log out');
  });

  it('renders the privacy tab with the delete warning', () => {
    const html = render(<SettingsPage />, {
      path: '/settings',
      entry: '/settings?tab=privacy',
      seed: (qc) => qc.setQueryData(queryKeys.me, makeMe(plan('advanced'))),
    });
    expect(html).toContain('Download my data');
    expect(html).toContain('Delete my account');
    expect(html).toContain('Their subscriptions are cancelled right away');
    expect(html).toContain('handed to the longest-standing admin');
    expect(html).not.toContain('Cancel your subscription first');
  });

  it('shows file storage used against the plan limit on the workspace tab', () => {
    const p = plan('advanced');
    const html = render(<SettingsPage />, {
      path: '/settings',
      entry: '/settings?tab=workspace',
      seed: (qc) =>
        qc.setQueryData(
          queryKeys.me,
          makeMe(p, {
            usage: { dynamicCodes: 2, staticCodes: 1, scansThisMonth: 12, seats: 1, domains: 0, storageBytes: 300 * 1024 * 1024 },
          }),
        ),
    });
    expect(html).toContain('File storage');
    expect(html).toContain('300 MB of 1 GB used');
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="29"/);
  });

  it('explains exactly what deleting the account does', () => {
    const html = renderToString(
      <DeletionSummary
        preview={{
          workspacesDeleted: [{ id: 'o1', name: 'Solo & Co', codes: 12 }],
          workspacesTransferred: [{ id: 'o2', name: 'Team', newOwnerEmail: 'bea@example.com' }],
          subscriptionsCancelled: 1,
        }}
      />,
    ).replaceAll('<!-- -->', '');
    expect(html).toContain('This workspace is deleted');
    expect(html).toContain('Solo &amp; Co');
    expect(html).toContain('12 QR codes');
    expect(html).toContain('Its subscription is cancelled right away');
    expect(html).toContain('This workspace gets a new owner');
    expect(html).toContain('bea@example.com');

    const none = renderToString(
      <DeletionSummary preview={{ workspacesDeleted: [], workspacesTransferred: [], subscriptionsCancelled: 0 }} />,
    ).replaceAll('&#x27;', "'");
    expect(none).toContain(
      "You don't own a workspace on your own, so no workspace is deleted or handed over. You are only removed from the workspaces you are in.",
    );
    expect(none).not.toContain('keeps working');
    expect(none).not.toContain('cancelled');
  });

  it('lists templates', () => {
    const html = render(<SettingsPage />, {
      path: '/settings',
      entry: '/settings?tab=templates',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.templates, {
          items: [{ id: 't1', name: 'Green brand', design: DEFAULT_DESIGN, createdAt: NOW - DAY }],
          total: 1,
        });
      },
    });
    expect(html).toContain('Green brand');
    expect(html).toContain('Delete template Green brand');
  });
});

describe('SupportPage', () => {
  it('lists tickets with their status and links to help', () => {
    const tickets: ListTicketsResponse = {
      items: [
        {
          id: 't1',
          topic: 'scanning',
          status: 'pending',
          priority: 'normal',
          preview: 'My code opens the wrong page',
          createdAt: NOW - DAY,
          updatedAt: NOW - 3600_000,
        },
      ],
      total: 1,
    };
    const html = render(<SupportPage />, {
      path: '/support',
      entry: '/support',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData([...queryKeys.tickets, { page: 1 }], tickets);
      },
    });
    expect(html).toContain('href="/help"');
    expect(html).toContain('href="/help/contact"');
    expect(html).toContain('My code opens the wrong page');
    expect(html).toContain('Waiting for you');
    expect(html).toContain('href="/support/t1"');
  });

  it('shows one ticket as a conversation with a reply box', () => {
    const detail: TicketDetail = {
      id: 't1abcdef99',
      topic: 'billing',
      status: 'closed',
      priority: 'normal',
      preview: 'Invoice',
      createdAt: NOW - 2 * DAY,
      updatedAt: NOW - DAY,
      name: 'Ann',
      email: 'ann@example.com',
      codeLink: null,
      message: 'Where is my <b>invoice</b>?',
      attachmentUrl: null,
      messages: [
        { id: 'm1', author: 'customer', body: 'Where is my <b>invoice</b>?', createdAt: NOW - 2 * DAY },
        { id: 'm2', author: 'staff', body: 'In the billing portal.', createdAt: NOW - DAY },
      ],
    };
    const html = render(<SupportTicketPage />, {
      path: '/support/:id',
      entry: '/support/t1abcdef99',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData([...queryKeys.tickets, 'detail', 't1abcdef99'], detail);
      },
    });
    expect(html).toContain('Billing &amp; plans');
    expect(html).toContain('Closed');
    expect(html).toContain('Where is my &lt;b&gt;invoice&lt;/b&gt;?');
    expect(html).not.toContain('<b>invoice</b>');
    expect(html).toContain('Support team');
    expect(html).toContain('In the billing portal.');
    expect(html).toContain('Writing here opens it again.');
    expect(html).toContain('Send message');
    expect(html).toContain('Reference #t1abcdef');
    // the original message is not shown twice
    expect(ticketThread(detail)).toHaveLength(2);
    expect(ticketThread({ ...detail, messages: [detail.messages[1]] }).map((m) => m.id)).toEqual(['original', 'm2']);
  });
});

// ───────────────────────── admin ─────────────────────────

describe('AdminPage', () => {
  const stats: AdminStats = {
    users: 12,
    orgs: 10,
    payingOrgs: { starter: 1, advanced: 2, professional: 1 },
    trialingOrgs: 4,
    mrrCents: 12345,
    codes: { total: 50, dynamic: 30, static: 20 },
    scans30d: 999,
    openTickets: 3,
  };

  it('renders the overview', () => {
    const html = render(<AdminPage />, {
      path: '/admin/*',
      entry: '/admin',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.admin('stats'), stats);
      },
    });
    expect(html).toContain('Monthly revenue (estimate)');
    expect(html).toContain('$123.45');
    expect(html).toContain('Blocked domains');
    expect(html).toContain('Refresh');
  });

  it('never polls /admin/stats (each call counts whole tables) and refreshes on demand (COST-8)', () => {
    const options = adminStatsQuery();
    expect(options).not.toHaveProperty('refetchInterval');
    expect(options.refetchOnWindowFocus).toBe(false);
    expect(options.staleTime).toBeGreaterThanOrEqual(10 * 60_000);
    expect(ADMIN_STATS_STALE_MS).toBe(options.staleTime);
    expect(options.queryKey).toEqual(queryKeys.admin('stats'));
  });

  it('renders a workspace with override and trial controls', () => {
    const detail: AdminOrgDetail = {
      id: 'o9',
      name: 'Beta Cafe',
      ownerEmail: 'owner@beta.example',
      plan: 'advanced',
      planSource: 'trial',
      planOverride: null,
      trialEndsAt: NOW + 2 * DAY,
      members: 1,
      codes: 1,
      createdAt: NOW - 5 * DAY,
      usage: { dynamicCodes: 1, staticCodes: 0, scansThisMonth: 3, seats: 1, domains: 0, storageBytes: 0 },
      subscription: null,
      polarCustomerId: null,
      memberList: [
        { userId: 'u9', email: 'owner@beta.example', name: null, role: 'owner', createdAt: NOW - 5 * DAY },
      ],
      recentCodes: [],
    };
    const html = render(<AdminPage />, {
      path: '/admin/*',
      entry: '/admin/orgs/o9',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.admin('org', 'o9'), detail);
      },
    });
    expect(html).toContain('Beta Cafe');
    expect(html).toContain('Plan override');
    expect(html).toContain('Extend by 7 days');
  });

  it('renders a ticket thread as text only', () => {
    const t: AdminTicketDetail = {
      id: 'tk1',
      topic: 'abuse',
      status: 'open',
      priority: 'high',
      preview: 'x',
      createdAt: NOW - DAY,
      updatedAt: NOW,
      name: 'Eve',
      email: 'eve@example.com',
      codeLink: 'javascript:alert(1)',
      message: '<img src=x onerror=alert(1)> phishing',
      attachmentUrl: 'https://api.example/f/o/x/shot.png',
      messages: [{ id: 'm1', author: 'staff', body: 'Thanks, looking.', createdAt: NOW }],
      orgId: null,
      userId: null,
      emailVerified: false,
    };
    const html = render(<AdminPage />, {
      path: '/admin/*',
      entry: '/admin/tickets/tk1',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.admin('ticket', 'tk1'), t);
      },
    });
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt; phishing');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('Open attachment');
    expect(html).toContain('Thanks, looking.');
    expect(html).toContain('Send reply');
    // typed into the public form: staff are warned the address is unverified
    expect(html).toContain('Email not verified');
    expect(html).toContain('Sent from the public form');

    const signedIn = render(<AdminPage />, {
      path: '/admin/*',
      entry: '/admin/tickets/tk1',
      seed: (qc) => {
        qc.setQueryData(queryKeys.me, makeMe());
        qc.setQueryData(queryKeys.admin('ticket', 'tk1'), { ...t, userId: 'u42', orgId: 'o42', emailVerified: true });
      },
    });
    expect(signedIn).toContain('Signed-in account');
    expect(signedIn).toContain('u42');
    expect(signedIn).toContain('/admin/orgs/o42');
    expect(signedIn).not.toContain('Email not verified');
  });
});
