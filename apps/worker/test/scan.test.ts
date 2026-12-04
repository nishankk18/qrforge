/**
 * Scan path integration tests (real Miniflare D1): host routing, redirects + scan recording, status pages, password
 * flow, smart rules, plan limits, bots, preview mode, hosted pages, downloads, feedback, custom domains, caching.
 */
import {
  QR_TYPE_IDS,
  QR_TYPE_SAMPLES,
  isHostedType,
  monthKey,
  parseContent,
  type PlanId,
} from '@qrforge/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { pbkdf2Hash } from '../src/lib/crypto';
import type { ScanRow } from '../src/lib/db';
import { invalidateCodeCache, invalidateOrgPlanCache } from '../src/scan/cache';
import { call, createTestEnv, insertCode, loginAs, resetDb, type CallOptions, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
});
afterAll(async () => {
  await env?.dispose();
});
beforeEach(async () => {
  await resetDb(env);
});

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.71 Mobile Safari/537.36';
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

let userSeq = 0;
async function owner(plan: PlanId | 'trial' | 'expired' = 'professional') {
  userSeq += 1;
  return loginAs(env, `owner${userSeq}@example.com`, { plan });
}

/** GET /<slug> as a phone (overridable) and wait for background scan recording. */
async function visit(path: string, opts: CallOptions = {}, useEnv: Env = env) {
  const res = await call(
    useEnv,
    opts.body !== undefined ? 'POST' : 'GET',
    path.startsWith('http') ? path : `/${path}`,
    {
      ...opts,
      headers: { 'User-Agent': IPHONE, ...opts.headers },
    },
  );
  await res.flush();
  return res;
}

async function scansOf(codeId: string): Promise<ScanRow[]> {
  const r = await env.DB.prepare('SELECT * FROM scans WHERE code_id = ? ORDER BY id')
    .bind(codeId)
    .all<ScanRow>();
  return r.results;
}

async function codeRow(id: string) {
  return env.DB.prepare('SELECT scan_count, last_scan_at FROM qr_codes WHERE id = ?')
    .bind(id)
    .first<{ scan_count: number; last_scan_at: number | null }>();
}

async function usage(orgId: string): Promise<number> {
  const r = await env.DB.prepare('SELECT scans FROM usage_monthly WHERE org_id = ? AND month = ?')
    .bind(orgId, monthKey())
    .first<{ scans: number }>();
  return r?.scans ?? 0;
}

// ───────────────────────── routing ─────────────────────────

describe('routing', () => {
  it('GET / on the short host → 302 APP_URL; unknown paths → HTML 404', async () => {
    const root = await call(env, 'GET', '/');
    expect(root.status).toBe(302);
    expect(root.headers.get('Location')).toBe('http://localhost:4321');

    for (const path of ['/a/b/c', '/favicon.ico', '/has space', '/x'.repeat(40)]) {
      const res = await call(env, 'GET', path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('Content-Type')).toContain('text/html');
    }
    const post = await call(env, 'POST', '/abcdefg', { body: 'x=1', headers: FORM });
    expect(post.status).toBe(404);
    expect(await post.text()).toContain('We can&#39;t find this QR code');
  });

  it('serves robots.txt disallowing crawlers', async () => {
    const res = await call(env, 'GET', '/robots.txt');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('User-agent: *\nDisallow: /\n');
  });

  it('accepts a trailing slash', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    const res = await visit(`${code.slug}/`);
    expect(res.status).toBe(302);
  });

  it('in production the API host never serves landing pages', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    const prod = {
      ...env,
      ENVIRONMENT: 'production',
      API_URL: 'https://api.qrforge.example',
      SHORT_URL: 'https://q.qrforge.example',
    } as Env;
    expect((await visit(`https://q.qrforge.example/${code.slug}`, {}, prod)).status).toBe(302);
    expect((await visit(`https://api.qrforge.example/${code.slug}`, {}, prod)).status).toBe(404);
    const apiRoot = await call(prod, 'GET', 'https://api.qrforge.example/');
    expect(apiRoot.status).toBe(302);
    expect(apiRoot.headers.get('Location')).toBe('http://localhost:4321');
  });
});

// ───────────────────────── redirects & recording ─────────────────────────

describe('redirect + scan recording', () => {
  it('302s to the destination with no-store and records a full scan row', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, { orgId, content: { url: 'https://example.com/spring' } });
    const res = await visit(code.slug!, {
      cf: { country: 'DE', region: 'Berlin', city: 'Berlin' },
      headers: { 'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8', 'CF-Connecting-IP': '203.0.113.5' },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://example.com/spring');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer-when-downgrade');

    const rows = await scansOf(code.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      org_id: orgId,
      country: 'DE',
      region: 'Berlin',
      city: 'Berlin',
      device: 'mobile',
      os: 'iOS',
      browser: 'Safari',
      lang: 'de',
      is_unique: 1,
      variant: 'default',
    });
    expect(rows[0].visitor).toMatch(/^[0-9a-f]{16}$/);
    const row = await codeRow(code.id);
    expect(row?.scan_count).toBe(1);
    expect(row?.last_scan_at).toBeGreaterThan(Date.now() - 60_000);
    expect(await usage(orgId)).toBe(1);
  });

  it('marks repeat scans by the same visitor on the same day as not unique', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    await visit(code.slug!);
    await visit(code.slug!);
    await visit(code.slug!, { headers: { 'CF-Connecting-IP': '198.51.100.7' } });
    await visit(code.slug!, { headers: { 'User-Agent': ANDROID } });
    expect((await scansOf(code.id)).map((s) => s.is_unique)).toEqual([1, 0, 1, 1]);
    expect((await codeRow(code.id))?.scan_count).toBe(4);
  });

  it('does not record bots, link previews, HEAD requests or prefetches', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    for (const ua of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'WhatsApp/2.23.20.0 A',
      'facebookexternalhit/1.1',
      'curl/8.4.0',
    ]) {
      const res = await visit(code.slug!, { headers: { 'User-Agent': ua } });
      expect(res.status).toBe(302); // bots still get redirected
    }
    const head = await call(env, 'HEAD', `/${code.slug}`, { headers: { 'User-Agent': IPHONE } });
    await head.flush();
    expect(head.status).toBe(302);
    await visit(code.slug!, { headers: { 'Sec-Purpose': 'prefetch' } });
    expect(await scansOf(code.id)).toHaveLength(0);
    expect((await codeRow(code.id))?.scan_count).toBe(0);
    expect(await usage(orgId)).toBe(0);
  });

  it('adds UTM params only when the plan has utmPixels', async () => {
    const adv = await owner('advanced');
    const code = await insertCode(env, {
      orgId: adv.orgId,
      content: { url: 'https://example.com/p?x=1' },
      utm: { source: 'flyer', medium: 'print', campaign: 'spring sale' },
    });
    expect((await visit(code.slug!)).headers.get('Location')).toBe(
      'https://example.com/p?x=1&utm_source=flyer&utm_medium=print&utm_campaign=spring+sale',
    );
    const starter = await owner('starter');
    const plain = await insertCode(env, { orgId: starter.orgId, utm: { source: 'flyer' } });
    expect((await visit(plain.slug!)).headers.get('Location')).toBe('https://example.com/');
  });

  it('redirects every non-hosted type to its target', async () => {
    const { orgId } = await owner();
    const cases: [string, unknown, RegExp][] = [
      ['email', QR_TYPE_SAMPLES.email, /^mailto:hello@example\.com\?subject=Table%20booking/],
      ['sms', QR_TYPE_SAMPLES.sms, /^sms:\+15550100200\?body=JOIN$/],
      ['phone', QR_TYPE_SAMPLES.phone, /^tel:\+15550100200$/],
      ['whatsapp', QR_TYPE_SAMPLES.whatsapp, /^https:\/\/wa\.me\/15550100200\?text=/],
      [
        'location',
        QR_TYPE_SAMPLES.location,
        /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Market/,
      ],
    ];
    for (const [type, content, expected] of cases) {
      const code = await insertCode(env, {
        orgId,
        type: type as never,
        content: parseContent(type as never, content),
      });
      const res = await visit(code.slug!);
      expect(res.status, type).toBe(302);
      expect(res.headers.get('Location'), type).toMatch(expected);
    }
  });

  it('serves a pixel interstitial (≤ 300 ms) for redirects with tracking pixels', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      pixels: { metaPixelId: '1234567', googleTagId: 'G-ABC1234' },
    });
    const res = await visit(code.slug!);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('location.replace("https://example.com/")},300)');
    expect(html).toContain('fbq(\'init\',"1234567")');
    expect(res.headers.get('Content-Security-Policy')).toContain('https://connect.facebook.net');
    expect(res.headers.get('Content-Security-Policy')).toContain('https://www.googletagmanager.com');
    expect(await scansOf(code.id)).toHaveLength(1);

    const starter = await owner('starter');
    const noPixels = await insertCode(env, { orgId: starter.orgId, pixels: { metaPixelId: '1234567' } });
    expect((await visit(noPixels.slug!)).status).toBe(302);
  });
});

// ───────────────────────── plan limits ─────────────────────────

describe('Starter monthly scan limit', () => {
  it('keeps redirecting but stops inserting scans once over the limit', async () => {
    const { orgId } = await owner('starter');
    const code = await insertCode(env, { orgId });
    await env.DB.prepare('INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, ?, ?)')
      .bind(orgId, monthKey(), 9_999)
      .run();

    const first = await visit(code.slug!); // scan #10,000 → stored
    expect(first.status).toBe(302);
    expect(await scansOf(code.id)).toHaveLength(1);

    const second = await visit(code.slug!); // scan #10,001 → redirect only
    expect(second.status).toBe(302);
    expect(second.headers.get('Location')).toBe('https://example.com/');
    expect(await scansOf(code.id)).toHaveLength(1);
    expect(await usage(orgId)).toBe(10_001); // usage_monthly always counts
    expect((await codeRow(code.id))?.scan_count).toBe(2);
  });

  it('unlimited plans always insert', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, { orgId });
    await env.DB.prepare('INSERT INTO usage_monthly (org_id, month, scans) VALUES (?, ?, ?)')
      .bind(orgId, monthKey(), 50_000)
      .run();
    await visit(code.slug!);
    expect(await scansOf(code.id)).toHaveLength(1);
  });
});

// ───────────────────────── status pages ─────────────────────────

describe('status pages', () => {
  it('missing and trashed codes → friendly 404', async () => {
    const { orgId } = await owner();
    const trashed = await insertCode(env, { orgId, deletedAt: Date.now() });
    for (const slug of ['NoSuch1', trashed.slug!]) {
      const res = await visit(slug);
      expect(res.status).toBe(404);
      expect(await res.text()).toContain('We can&#39;t find this QR code');
    }
    expect(await scansOf(trashed.id)).toHaveLength(0);
  });

  it('blocked → 410 unavailable page (even when also trashed)', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId, status: 'blocked', deletedAt: Date.now() });
    const res = await visit(code.slug!);
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(html).toContain('This page is unavailable');
    expect(html).toContain('Think this is a mistake?');
    expect(await scansOf(code.id)).toHaveLength(0);
  });

  it('plan none → 410 expired page with the renew card (no scan recorded)', async () => {
    const { orgId } = await owner('expired');
    const code = await insertCode(env, { orgId });
    const res = await visit(code.slug!);
    expect(res.status).toBe(410);
    const html = await res.text();
    expect(html).toContain('This QR code has expired');
    expect(html).toContain('<strong>Is this your code?</strong> Renew your plan to switch it back on.');
    expect(html).toContain('href="http://localhost:4321/app/billing">Renew plan</a>');
    expect(await scansOf(code.id)).toHaveLength(0);
  });

  it('status paused → 503 paused page', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId, status: 'paused' });
    const res = await visit(code.slug!);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('The owner has turned this code off for now.');
  });

  it('expiry date and scan limit → 410 expired page', async () => {
    const { orgId } = await owner();
    const expired = await insertCode(env, { orgId, rules: { expiresAt: Date.now() - 1000 } });
    const res = await visit(expired.slug!);
    expect(res.status).toBe(410);
    expect(await res.text()).toContain('This QR code has expired');

    const future = await insertCode(env, { orgId, rules: { expiresAt: Date.now() + 60_000 } });
    expect((await visit(future.slug!)).status).toBe(302);

    // Scan limit 2: the row gets cached on the first scan, the limit still uses the fresh count.
    const limited = await insertCode(env, { orgId, rules: { scanLimit: 2 } });
    expect((await visit(limited.slug!)).status).toBe(302);
    expect((await visit(limited.slug!)).status).toBe(302);
    const third = await visit(limited.slug!);
    expect(third.status).toBe(410);
    expect(await third.text()).toContain('scanned as many times as its owner allowed');
    expect(await scansOf(limited.id)).toHaveLength(2);
  });

  it('a misconfigured code shows an error page instead of crashing', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId, type: 'wifi', content: QR_TYPE_SAMPLES.wifi });
    const res = await visit(code.slug!);
    expect(res.status).toBe(500);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(await res.text()).toContain('Something went wrong');
  });

  it('every page carries the security headers', async () => {
    const res = await visit('NoSuch1');
    const csp = res.headers.get('Content-Security-Policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('Permissions-Policy')).toContain('camera=()');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    // nonce in header == nonce on the style tag, fresh per response
    const nonce = csp.match(/'nonce-([^']+)'/)![1];
    expect(await res.text()).toContain(`<style nonce="${nonce}">`);
    const again = await visit('NoSuch1');
    expect(again.headers.get('Content-Security-Policy')).not.toContain(nonce);
  });
});

// ───────────────────────── password ─────────────────────────

describe('password flow', () => {
  async function protectedCode() {
    const { orgId, cookie } = await owner('advanced');
    const hash = await pbkdf2Hash('open-sesame');
    const code = await insertCode(env, {
      orgId,
      rules: { passwordHash: hash },
      content: { url: 'https://secret.example/' },
    });
    return { code, orgId, cookie, hash };
  }

  it('shows the password page, rejects wrong passwords, sets a scoped cookie on success', async () => {
    const { code } = await protectedCode();
    const page = await visit(code.slug!);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('This page is protected');
    expect(html).toContain(`action="/${code.slug}/unlock"`);
    expect(await scansOf(code.id)).toHaveLength(0);

    const wrong = await visit(`${code.slug}/unlock`, { body: 'password=nope', headers: FORM });
    expect(wrong.status).toBe(403);
    expect(await wrong.text()).toContain('That password isn&#39;t right. Try again.');
    expect(wrong.setCookies).toHaveLength(0);

    const empty = await visit(`${code.slug}/unlock`, { body: 'password=', headers: FORM });
    expect(empty.status).toBe(400);

    const right = await visit(`${code.slug}/unlock`, { body: 'password=open-sesame', headers: FORM });
    expect(right.status).toBe(303);
    expect(right.headers.get('Location')).toBe(`/${code.slug}`);
    const setCookie = right.setCookies.find((c) => c.startsWith('qf_unlock='))!;
    expect(setCookie).toContain(`Path=/${code.slug}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).not.toContain('Secure'); // plain http in dev
    expect(setCookie).not.toMatch(/Domain=/i);

    const cookie = setCookie.split(';')[0];
    const unlocked = await visit(code.slug!, { headers: { Cookie: cookie } });
    expect(unlocked.status).toBe(302);
    expect(unlocked.headers.get('Location')).toBe('https://secret.example/');
    expect(await scansOf(code.id)).toHaveLength(1);
  });

  it('a cookie for one code does not open another, and a new password locks everyone out', async () => {
    const { code, orgId } = await protectedCode();
    const other = await insertCode(env, { orgId, rules: { passwordHash: await pbkdf2Hash('open-sesame') } });
    const right = await visit(`${code.slug}/unlock`, { body: 'password=open-sesame', headers: FORM });
    const cookie = right.setCookies[0].split(';')[0];
    expect((await visit(other.slug!, { headers: { Cookie: cookie } })).status).toBe(200); // password page

    await env.DB.prepare('UPDATE qr_codes SET rules = ? WHERE id = ?')
      .bind(JSON.stringify({ passwordHash: await pbkdf2Hash('new-password') }), code.id)
      .run();
    await invalidateCodeCache(env, { slug: code.slug });
    const res = await visit(code.slug!, { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('This page is protected');
  });

  it('sets Secure on https hosts', async () => {
    const { code } = await protectedCode();
    const prod = { ...env, SHORT_URL: 'https://q.qrforge.example' } as Env;
    const res = await visit(
      `https://q.qrforge.example/${code.slug}/unlock`,
      { body: 'password=open-sesame', headers: FORM },
      prod,
    );
    expect(res.status).toBe(303);
    expect(res.setCookies[0]).toContain('Secure');
  });

  it('is rate limited (RL_PUBLIC)', async () => {
    const { code } = await protectedCode();
    const limited = { ...env, RL_PUBLIC: { limit: async () => ({ success: false }) } } as Env;
    const res = await visit(`${code.slug}/unlock`, { body: 'password=open-sesame', headers: FORM }, limited);
    expect(res.status).toBe(429);
    expect(await res.text()).toContain('Too many tries.');
    expect(res.setCookies).toHaveLength(0);
  });

  it('protects downloads too', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'vcard',
      content: parseContent('vcard', QR_TYPE_SAMPLES.vcard),
      rules: { passwordHash: await pbkdf2Hash('open-sesame') },
    });
    const res = await visit(`${code.slug}/contact.vcf`);
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe(`/${code.slug}`);
  });
});

// ───────────────────────── smart rules ─────────────────────────

describe('smart redirects (Professional)', () => {
  it('geo rule uses request.cf.country and records the variant', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, {
      orgId,
      rules: { geo: [{ countries: ['DE', 'AT'], url: 'https://de.example/' }] },
    });
    const de = await visit(code.slug!, { cf: { country: 'AT' } });
    expect(de.headers.get('Location')).toBe('https://de.example/');
    const us = await visit(code.slug!, { cf: { country: 'US' } });
    expect(us.headers.get('Location')).toBe('https://example.com/');
    expect((await scansOf(code.id)).map((s) => s.variant)).toEqual(['geo:0', 'default']);
  });

  it('device rule by User-Agent', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, {
      orgId,
      rules: {
        device: {
          ios: 'https://ios.example/',
          android: 'https://android.example/',
          desktop: 'https://desk.example/',
        },
      },
    });
    expect((await visit(code.slug!)).headers.get('Location')).toBe('https://ios.example/');
    expect((await visit(code.slug!, { headers: { 'User-Agent': ANDROID } })).headers.get('Location')).toBe(
      'https://android.example/',
    );
    expect((await visit(code.slug!, { headers: { 'User-Agent': DESKTOP } })).headers.get('Location')).toBe(
      'https://desk.example/',
    );
  });

  it('language rule by Accept-Language', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, {
      orgId,
      rules: { lang: [{ langs: ['de'], url: 'https://de.example/' }] },
    });
    expect(
      (await visit(code.slug!, { headers: { 'Accept-Language': 'de-CH,de;q=0.9' } })).headers.get('Location'),
    ).toBe('https://de.example/');
    expect((await visit(code.slug!, { headers: { 'Accept-Language': 'fr' } })).headers.get('Location')).toBe(
      'https://example.com/',
    );
  });

  it('schedule rule in an IANA time zone, ahead of other rules', async () => {
    const { orgId } = await owner('professional');
    const today = new Date().getUTCDay();
    const code = await insertCode(env, {
      orgId,
      rules: {
        schedule: {
          tz: 'UTC',
          windows: [{ days: [today], start: '00:00', end: '00:00', url: 'https://now.example/' }],
        },
        geo: [{ countries: ['DE'], url: 'https://de.example/' }],
      },
    });
    const res = await visit(code.slug!, { cf: { country: 'DE' } });
    expect(res.headers.get('Location')).toBe('https://now.example/');
    const off = await insertCode(env, {
      orgId,
      rules: {
        schedule: {
          tz: 'Europe/Berlin',
          windows: [{ days: [(today + 3) % 7], start: '00:00', end: '00:00', url: 'https://later.example/' }],
        },
      },
    });
    expect((await visit(off.slug!)).headers.get('Location')).toBe('https://example.com/');
  });

  it('A/B split: weighted random, both variants served and recorded', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, {
      orgId,
      rules: {
        ab: {
          variants: [
            { url: 'https://a.example/', weight: 1 },
            { url: 'https://b.example/', weight: 1 },
          ],
        },
      },
    });
    const seen: Record<string, number> = {};
    for (let i = 0; i < 60; i++) {
      const loc = (await visit(code.slug!)).headers.get('Location')!;
      seen[loc] = (seen[loc] ?? 0) + 1;
    }
    expect(Object.keys(seen).sort()).toEqual(['https://a.example/', 'https://b.example/']);
    expect(seen['https://a.example/']).toBeGreaterThan(10);
    expect(seen['https://b.example/']).toBeGreaterThan(10);
    const variants = new Set((await scansOf(code.id)).map((s) => s.variant));
    expect(variants).toEqual(new Set(['ab:0', 'ab:1']));
  });

  it('rules are ignored without the smartRedirects feature, and for hosted types', async () => {
    const adv = await owner('advanced');
    const code = await insertCode(env, {
      orgId: adv.orgId,
      rules: { geo: [{ countries: ['DE'], url: 'https://de.example/' }] },
    });
    expect((await visit(code.slug!, { cf: { country: 'DE' } })).headers.get('Location')).toBe(
      'https://example.com/',
    );

    const pro = await owner('professional');
    const hosted = await insertCode(env, {
      orgId: pro.orgId,
      type: 'text',
      content: { text: 'Hello' },
      rules: { geo: [{ countries: ['DE'], url: 'https://de.example/' }] },
    });
    expect((await visit(hosted.slug!, { cf: { country: 'DE' } })).status).toBe(200);
  });
});

// ───────────────────────── hosted pages & downloads ─────────────────────────

describe('hosted landing pages', () => {
  it.each(QR_TYPE_IDS.filter((t) => isHostedType(t) && t !== 'appstore'))(
    '%s renders and records a page view',
    async (type) => {
      const { orgId } = await owner('advanced');
      const code = await insertCode(env, { orgId, type, content: parseContent(type, QR_TYPE_SAMPLES[type]) });
      const res = await visit(code.slug!);
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
      const html = await res.text();
      expect(html).toContain('<!doctype html>');
      expect(html).not.toContain('Made with QRForge'); // advanced = removeBranding
      expect(html).toContain('Report this page');
      expect((await scansOf(code.id)).map((s) => s.variant)).toEqual(['page']);
    },
  );

  it('escapes <script> from stored content and shows branding on Starter', async () => {
    const { orgId } = await owner('starter');
    const code = await insertCode(env, {
      orgId,
      type: 'text',
      content: { text: '<script>alert(1)</script>', theme: '#8A3B12' },
    });
    const html = await (await visit(code.slug!)).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('--t:#8A3B12');
    expect(html).toContain('Made with QRForge');
  });

  it('app stores: redirect by OS, landing page with both buttons otherwise', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'appstore',
      content: parseContent('appstore', QR_TYPE_SAMPLES.appstore),
    });
    const ios = await visit(code.slug!);
    expect(ios.status).toBe(302);
    expect(ios.headers.get('Location')).toBe('https://apps.apple.com/app/id123456789');
    const android = await visit(code.slug!, { headers: { 'User-Agent': ANDROID } });
    expect(android.headers.get('Location')).toBe(
      'https://play.google.com/store/apps/details?id=com.example.aurora',
    );
    const desktop = await visit(code.slug!, { headers: { 'User-Agent': DESKTOP } });
    expect(desktop.status).toBe(200);
    const html = await desktop.text();
    expect(html).toContain('Download on the App Store');
    expect(html).toContain('Get it on Google Play');
    expect((await scansOf(code.id)).map((s) => s.variant)).toEqual(['ios', 'android', 'page']);

    const withFallback = await insertCode(env, {
      orgId,
      type: 'appstore',
      content: parseContent('appstore', {
        ...QR_TYPE_SAMPLES.appstore,
        fallbackUrl: 'https://aurora.example/app',
      }),
    });
    expect(
      (await visit(withFallback.slug!, { headers: { 'User-Agent': DESKTOP } })).headers.get('Location'),
    ).toBe('https://aurora.example/app');
  });

  it('GET /:slug/contact.vcf returns a vCard 3.0 with the photo URL (no scan recorded)', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'vcard',
      content: parseContent('vcard', {
        ...QR_TYPE_SAMPLES.vcard,
        photoKey: `o/${orgId}/photo.jpg`,
        note: 'n'.repeat(120),
      }),
    });
    const res = await visit(`${code.slug}/contact.vcf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/vcard; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="ann-kowalski.vcf"');
    const body = await res.text();
    expect(body.startsWith('BEGIN:VCARD\r\nVERSION:3.0\r\nN:Kowalski;Ann;;;\r\nFN:Ann Kowalski\r\n')).toBe(
      true,
    );
    expect(body).toContain('TEL;TYPE=CELL:+15550100200');
    expect(body).toContain('EMAIL;TYPE=INTERNET,WORK:ann@example.com');
    expect(body.replace(/\r\n /g, '')).toContain(
      `PHOTO;VALUE=URI:http://localhost:8787/f/o/${orgId}/photo.jpg`,
    );
    expect(body.endsWith('END:VCARD\r\n')).toBe(true);
    for (const line of body.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(await scansOf(code.id)).toHaveLength(0);

    const notVcard = await insertCode(env, { orgId });
    expect((await visit(`${notVcard.slug}/contact.vcf`)).status).toBe(404);
  });

  it('GET /:slug/event.ics returns a VCALENDAR with UID, DTSTAMP and UTC times', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'event',
      content: parseContent('event', { ...QR_TYPE_SAMPLES.event, tz: 'Europe/Berlin' }),
    });
    const res = await visit(`${code.slug}/event.ics`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/calendar; charset=utf-8');
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="summer-fest.ics"');
    const body = await res.text();
    expect(body.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(body).toContain(`UID:${code.id}@qrforge.example`);
    expect(body).toMatch(/DTSTAMP:\d{8}T\d{6}Z/);
    expect(body).toContain('DTSTART:20260718T160000Z');
    expect(body).toContain('DTEND:20260718T210000Z');
    expect(body).toContain('SUMMARY:Summer fest');
    expect(body).toContain('LOCATION:Market Square');
    expect(body.endsWith('END:VCALENDAR\r\n')).toBe(true);

    const paused = await insertCode(env, {
      orgId,
      type: 'event',
      status: 'paused',
      content: parseContent('event', QR_TYPE_SAMPLES.event),
    });
    expect((await visit(`${paused.slug}/event.ics`)).status).toBe(503);
  });
});

describe('feedback form', () => {
  async function feedbackCode(askEmail = true) {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'feedback',
      content: parseContent('feedback', { ...QR_TYPE_SAMPLES.feedback, askEmail, thankYou: 'Thanks a lot' }),
    });
    return { orgId, code };
  }
  async function feedbackRows(codeId: string) {
    return (
      await env.DB.prepare('SELECT rating, comment, email, org_id FROM feedback WHERE code_id = ?')
        .bind(codeId)
        .all()
    ).results;
  }

  it('stores a rating and shows the thank-you state', async () => {
    const { orgId, code } = await feedbackCode();
    const res = await visit(`${code.slug}/feedback`, {
      body: 'rating=4&comment=Great+coffee&email=Guest%40Example.com&website=',
      headers: FORM,
    });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('<h1>Thanks a lot</h1>');
    expect(await feedbackRows(code.id)).toEqual([
      { rating: 4, comment: 'Great coffee', email: 'guest@example.com', org_id: orgId },
    ]);
  });

  it('ignores the email when the code does not ask for it', async () => {
    const { code } = await feedbackCode(false);
    await visit(`${code.slug}/feedback`, { body: 'rating=5&email=guest%40example.com', headers: FORM });
    expect(await feedbackRows(code.id)).toEqual([
      expect.objectContaining({ rating: 5, email: null, comment: null }),
    ]);
  });

  it('honeypot: pretends success, stores nothing', async () => {
    const { code } = await feedbackCode();
    const res = await visit(`${code.slug}/feedback`, {
      body: 'rating=5&website=http%3A%2F%2Fspam.example',
      headers: FORM,
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Thanks a lot');
    expect(await feedbackRows(code.id)).toHaveLength(0);
  });

  it('validation errors re-render the form (400) and keep the input', async () => {
    const { code } = await feedbackCode();
    const noRating = await visit(`${code.slug}/feedback`, { body: 'comment=%3Cb%3Ehi', headers: FORM });
    expect(noRating.status).toBe(400);
    const html = await noRating.text();
    expect(html).toContain('Pick a star rating.');
    expect(html).toContain('&lt;b&gt;hi</textarea>');
    const badEmail = await visit(`${code.slug}/feedback`, { body: 'rating=3&email=nope', headers: FORM });
    expect(badEmail.status).toBe(400);
    expect(await badEmail.text()).toContain('Enter a valid email address');
    const wrongType = await visit(`${code.slug}/feedback`, {
      body: '{"rating":5}',
      headers: { 'Content-Type': 'application/json' },
    });
    expect(wrongType.status).toBe(400);
    expect(await feedbackRows(code.id)).toHaveLength(0);
  });

  it('only accepts feedback for feedback codes', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    expect((await visit(`${code.slug}/feedback`, { body: 'rating=5', headers: FORM })).status).toBe(404);
  });
});

// ───────────────────────── preview mode ─────────────────────────

describe('preview mode (?preview=1)', () => {
  it('redirect codes show a card instead of redirecting; nothing is recorded; framable by APP_URL', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, {
      orgId,
      rules: { geo: [{ countries: ['DE'], url: 'https://de.example/' }] },
    });
    const res = await visit(`${code.slug}?preview=1`, { cf: { country: 'DE' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toContain('frame-ancestors http://localhost:4321');
    expect(res.headers.get('X-Frame-Options')).toBeNull();
    const html = await res.text();
    expect(html).toContain('This code opens a link');
    expect(html).toContain('https://example.com');
    expect(html).toContain('Smart rules can send some visitors elsewhere (country).');
    expect(await scansOf(code.id)).toHaveLength(0);
    expect((await codeRow(code.id))?.scan_count).toBe(0);
    expect(await usage(orgId)).toBe(0);
  });

  it('hosted pages render without recording or pixels', async () => {
    const { orgId } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'links',
      content: parseContent('links', QR_TYPE_SAMPLES.links),
      pixels: { metaPixelId: '1234567' },
    });
    const res = await visit(`${code.slug}?preview=1`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Book a table');
    expect(html).not.toContain('fbq(');
    expect(await scansOf(code.id)).toHaveLength(0);
  });

  it('password: members see the page with a note; everyone else sees the password page', async () => {
    const { orgId, cookie } = await owner('advanced');
    const code = await insertCode(env, {
      orgId,
      type: 'links',
      content: parseContent('links', QR_TYPE_SAMPLES.links),
      rules: { passwordHash: await pbkdf2Hash('open-sesame') },
    });
    const anon = await visit(`${code.slug}?preview=1`);
    expect(anon.status).toBe(200);
    expect(await anon.text()).toContain('This page is protected');
    expect(anon.headers.get('Content-Security-Policy')).toContain('frame-ancestors http://localhost:4321');

    const stranger = await owner('advanced');
    const strangerRes = await visit(`${code.slug}?preview=1`, { cookie: stranger.cookie });
    expect(await strangerRes.text()).toContain('This page is protected');

    const member = await visit(`${code.slug}?preview=1`, { cookie });
    const html = await member.text();
    expect(html).toContain('Book a table');
    expect(html).toContain('<strong>Preview.</strong> Visitors must enter the password first.');
    expect(await scansOf(code.id)).toHaveLength(0);
  });

  it('plan ended: members get the same expired page as everyone (framable in the dashboard, no bypass)', async () => {
    const { orgId, cookie } = await owner('expired');
    const code = await insertCode(env, { orgId, type: 'text', content: { text: 'Hello there' } });
    const member = await visit(`${code.slug}?preview=1`, { cookie });
    expect(member.status).toBe(410);
    const html = await member.text();
    expect(html).not.toContain('Hello there');
    expect(html).toContain('This QR code has expired');
    expect(member.headers.get('Content-Security-Policy')).toContain('frame-ancestors http://localhost:4321');
    const anon = await visit(`${code.slug}?preview=1`);
    expect(anon.status).toBe(410);
  });

  it('only for existing codes: unknown slugs are a normal, unframable 404', async () => {
    const res = await visit('NoSuch1?preview=1');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });
});

// ───────────────────────── custom domains ─────────────────────────

describe('custom domain routing', () => {
  async function domain(orgId: string, hostname: string, status = 'active') {
    const now = Date.now();
    const id = `dom_${hostname}`;
    await env.DB.prepare(
      'INSERT INTO domains (id, org_id, hostname, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
      .bind(id, orgId, hostname, status, now, now)
      .run();
    return id;
  }

  it('resolves slugs within the domain org only, and only for active domains', async () => {
    const acme = await owner('professional');
    const domainId = await domain(acme.orgId, 'go.acme.test');
    const code = await insertCode(env, {
      orgId: acme.orgId,
      domainId,
      content: { url: 'https://acme.example/x' },
    });

    const res = await visit(`https://go.acme.test/${code.slug}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://acme.example/x');
    expect(await scansOf(code.id)).toHaveLength(1);
    // host names are case-insensitive
    expect((await visit(`https://GO.ACME.test/${code.slug}`)).status).toBe(302);
    // the same code also works on the default short host
    expect((await visit(code.slug!)).status).toBe(302);

    const other = await owner('professional');
    const foreign = await insertCode(env, { orgId: other.orgId });
    expect((await visit(`https://go.acme.test/${foreign.slug}`)).status).toBe(404);

    await domain(other.orgId, 'pending.other.test', 'pending');
    expect((await visit(`https://pending.other.test/${foreign.slug}`)).status).toBe(404);
    expect((await visit(`https://unknown.test/${foreign.slug}`)).status).toBe(404);
  });

  it('GET / on a custom domain is a 404 page (not a redirect to the app)', async () => {
    const acme = await owner('professional');
    await domain(acme.orgId, 'go.acme.test');
    const res = await call(env, 'GET', 'https://go.acme.test/');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('text/html');
  });

  it('report links use the host the code was scanned on', async () => {
    const acme = await owner('starter');
    const domainId = await domain(acme.orgId, 'go.acme.test');
    const code = await insertCode(env, {
      orgId: acme.orgId,
      domainId,
      type: 'text',
      content: { text: 'hi' },
    });
    const html = await (await visit(`https://go.acme.test/${code.slug}`)).text();
    expect(html).toContain(`code=https%3A%2F%2Fgo.acme.test%2F${code.slug}`);
  });
});

// ───────────────────────── cache ─────────────────────────

describe('edge cache', () => {
  it('serves the cached row until invalidateCodeCache', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId, content: { url: 'https://a.example/' } });
    expect((await visit(code.slug!)).headers.get('Location')).toBe('https://a.example/');
    await env.DB.prepare('UPDATE qr_codes SET content = ? WHERE id = ?')
      .bind(JSON.stringify({ url: 'https://b.example/' }), code.id)
      .run();
    expect((await visit(code.slug!)).headers.get('Location')).toBe('https://a.example/'); // cached (60 s)
    await invalidateCodeCache(env, { slug: code.slug });
    expect((await visit(code.slug!)).headers.get('Location')).toBe('https://b.example/');
  });

  it('pause / trash take effect after invalidation', async () => {
    const { orgId } = await owner();
    const code = await insertCode(env, { orgId });
    await visit(code.slug!);
    await env.DB.prepare("UPDATE qr_codes SET status = 'paused' WHERE id = ?").bind(code.id).run();
    await invalidateCodeCache(env, { slug: code.slug, domainHostname: null });
    expect((await visit(code.slug!)).status).toBe(503);
    await env.DB.prepare("UPDATE qr_codes SET status = 'active', deleted_at = ? WHERE id = ?")
      .bind(Date.now(), code.id)
      .run();
    await invalidateCodeCache(env, { slug: code.slug });
    expect((await visit(code.slug!)).status).toBe(404);
  });

  it('clears custom-domain entries of the owning org too', async () => {
    const acme = await owner('professional');
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO domains (id, org_id, hostname, status, created_at, updated_at) VALUES ('d1', ?, 'go.acme.test', 'active', ?, ?)",
    )
      .bind(acme.orgId, now, now)
      .run();
    // code NOT assigned to the domain, but reachable through it (same org)
    const code = await insertCode(env, { orgId: acme.orgId, content: { url: 'https://a.example/' } });
    expect((await visit(`https://go.acme.test/${code.slug}`)).headers.get('Location')).toBe(
      'https://a.example/',
    );
    await env.DB.prepare('UPDATE qr_codes SET content = ? WHERE id = ?')
      .bind(JSON.stringify({ url: 'https://b.example/' }), code.id)
      .run();
    await invalidateCodeCache(env, { slug: code.slug });
    expect((await visit(`https://go.acme.test/${code.slug}`)).headers.get('Location')).toBe(
      'https://b.example/',
    );
  });

  it('caches the org plan until invalidateOrgPlanCache', async () => {
    const { orgId } = await owner('professional');
    const code = await insertCode(env, { orgId });
    expect((await visit(code.slug!)).status).toBe(302);
    await env.DB.prepare("UPDATE subscriptions SET status = 'revoked' WHERE org_id = ?").bind(orgId).run();
    expect((await visit(code.slug!)).status).toBe(302); // cached plan
    await invalidateOrgPlanCache(env, orgId);
    expect((await visit(code.slug!)).status).toBe(410); // plan ended → expired page
  });

  it('invalidateCodeCache ignores codes without a slug', async () => {
    await expect(invalidateCodeCache(env, { slug: null })).resolves.toBeUndefined();
  });
});
