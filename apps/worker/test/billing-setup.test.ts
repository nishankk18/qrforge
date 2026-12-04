/** scripts/polar-setup.mjs — catalog parsing and idempotent product sync (Polar API mocked, no network). */
import { BRAND, PLANS } from '@qrforge/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain .mjs script without type declarations
import * as setup from '../scripts/polar-setup.mjs';

interface Wanted {
  plan: string;
  interval: 'month' | 'year';
  envKey: string;
  name: string;
  description: string;
  priceCents: number;
}
interface SetupModule {
  parseDevVars(text: string): Record<string, string>;
  readCatalog(): { brand: string; plans: Record<string, { name: string; prices: { month: number; year: number } }> };
  desiredProducts(catalog: ReturnType<SetupModule['readCatalog']>): Wanted[];
  syncProducts(
    settings: { token: string; base: string },
    wanted: Wanted[],
    opts?: { dryRun?: boolean; log?: (line: string) => void },
  ): Promise<(Wanted & { id: string | null })[]>;
}
const s = setup as SetupModule;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('polar-setup catalog', () => {
  it('reads brand, plan names and prices from packages/shared (single source of truth)', () => {
    const catalog = s.readCatalog();
    expect(catalog.brand).toBe(BRAND.name);
    for (const id of ['starter', 'advanced', 'professional'] as const) {
      expect(catalog.plans[id]).toEqual({
        name: PLANS[id].name,
        prices: { month: PLANS[id].prices.month, year: PLANS[id].prices.year },
      });
    }
  });

  it('describes the 6 recurring products and their env keys', () => {
    const wanted = s.desiredProducts(s.readCatalog());
    expect(wanted.map((w) => [w.name, w.envKey, w.priceCents])).toEqual([
      [`${BRAND.name} Starter (Monthly)`, 'POLAR_PRODUCT_STARTER_MONTH', 999],
      [`${BRAND.name} Starter (Yearly)`, 'POLAR_PRODUCT_STARTER_YEAR', 9588],
      [`${BRAND.name} Advanced (Monthly)`, 'POLAR_PRODUCT_ADVANCED_MONTH', 1999],
      [`${BRAND.name} Advanced (Yearly)`, 'POLAR_PRODUCT_ADVANCED_YEAR', 19188],
      [`${BRAND.name} Professional (Monthly)`, 'POLAR_PRODUCT_PROFESSIONAL_MONTH', 3599],
      [`${BRAND.name} Professional (Yearly)`, 'POLAR_PRODUCT_PROFESSIONAL_YEAR', 34788],
    ]);
  });

  it('parses .dev.vars files', () => {
    expect(
      s.parseDevVars('# comment\nPOLAR_ACCESS_TOKEN="polar_oat_x"\r\nPOLAR_SERVER=sandbox\nEMPTY=\nbad line\n'),
    ).toEqual({ POLAR_ACCESS_TOKEN: 'polar_oat_x', POLAR_SERVER: 'sandbox', EMPTY: '' });
  });
});

describe('polar-setup syncProducts', () => {
  const settings = { token: 'polar_oat_test', base: 'https://sandbox-api.polar.sh' };

  function mockPolar(existing: unknown[]) {
    const calls: { method: string; url: string; auth: string | null; body: Record<string, unknown> | null }[] = [];
    let n = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({
        method,
        url,
        auth: new Headers(init?.headers).get('Authorization'),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (!url.startsWith('https://sandbox-api.polar.sh/')) throw new Error(`unexpected fetch ${url}`);
      if (method === 'GET') {
        return new Response(JSON.stringify({ items: existing, pagination: { total_count: existing.length, max_page: 1 } }));
      }
      return new Response(JSON.stringify({ id: `prod_new_${++n}` }), { status: 201 });
    });
    return calls;
  }

  it('creates only the missing products and reuses existing ones by name', async () => {
    const wanted = s.desiredProducts(s.readCatalog());
    const calls = mockPolar([
      {
        id: 'prod_existing',
        name: `${BRAND.name} Starter (Monthly)`,
        is_recurring: true,
        recurring_interval: 'month',
        prices: [{ amount_type: 'fixed', price_amount: 999, price_currency: 'usd', is_archived: false }],
      },
    ]);
    const lines: string[] = [];
    const results = await s.syncProducts(settings, wanted, { log: (l) => lines.push(l) });

    expect(calls[0]).toMatchObject({ method: 'GET', auth: 'Bearer polar_oat_test' });
    expect(calls[0].url).toContain('/v1/products/?is_archived=false');
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(5);
    expect(posts.every((p) => p.url === 'https://sandbox-api.polar.sh/v1/products/')).toBe(true);
    expect(posts[0].body).toEqual({
      name: `${BRAND.name} Starter (Yearly)`,
      description: expect.any(String),
      recurring_interval: 'year',
      prices: [{ amount_type: 'fixed', price_amount: 9588, price_currency: 'usd' }],
      metadata: { plan: 'starter', interval: 'year' },
    });
    // no trial fields are ever sent
    expect(posts.some((p) => Object.keys(p.body ?? {}).some((k) => k.startsWith('trial')))).toBe(false);
    expect(results.map((r) => r.id)).toEqual([
      'prod_existing',
      'prod_new_1',
      'prod_new_2',
      'prod_new_3',
      'prod_new_4',
      'prod_new_5',
    ]);
    expect(lines.filter((l) => l.includes('⚠'))).toEqual([]);
  });

  it('dry run never creates anything and flags mismatching existing products', async () => {
    const wanted = s.desiredProducts(s.readCatalog());
    const calls = mockPolar([
      {
        id: 'prod_wrong',
        name: `${BRAND.name} Advanced (Yearly)`,
        is_recurring: true,
        recurring_interval: 'month',
        prices: [{ amount_type: 'fixed', price_amount: 100, price_currency: 'usd' }],
      },
    ]);
    const lines: string[] = [];
    const results = await s.syncProducts(settings, wanted, { dryRun: true, log: (l) => lines.push(l) });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    expect(results.filter((r) => r.id === null)).toHaveLength(5);
    const warning = lines.find((l) => l.includes('prod_wrong'));
    expect(warning).toMatch(/interval is month, expected year/);
    expect(warning).toMatch(/price is 100 cents, expected 19188/);
  });
});
