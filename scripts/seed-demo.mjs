#!/usr/bin/env node
// Seeds a LOCAL demo workspace so the dashboard has something to explore.
//
//   npm run dev              (in another terminal: worker :8787 + web :4321)
//   node scripts/seed-demo.mjs [--email you@example.com] [--no-history] [--expired]
//
//   --expired  After seeding, ends the workspace's plan (trial ended 10 days ago, no override) so you can see what an
//              expired workspace looks like: the "Your plan has ended" lock screen, 402 plan_expired on locked API
//              routes and the "This QR code has expired" scan page. Use a non-admin address, e.g.
//              `node scripts/seed-demo.mjs --email expired-demo@example.com --expired`.
//
// What it does:
//   1. Signs in through the real magic-link flow (dev mode returns the link instead of emailing it).
//   2. Creates folders and 10 sample codes through the API (so validation, slugs and limits all apply).
//   3. If the local scans table is empty, writes 30 days of scan history (raw rows + the daily rollups the
//      analytics read for past days) and some feedback ratings straight into the local D1 database.
//   4. Scans a few codes for real so "today" has live data too.
// Development only: it refuses to run against anything that is not localhost.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const API = process.env.API_URL ?? 'http://localhost:8787';
const APP = process.env.APP_URL ?? 'http://localhost:4321';
// admin@example.com is in ADMIN_EMAILS in apps/worker/.dev.vars, so the demo account also sees the admin panel.
const EMAIL = argValue('--email', 'admin@example.com');
const WITH_HISTORY = !args.includes('--no-history');
const EXPIRE = args.includes('--expired');

for (const u of [API, APP]) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u)) {
    console.error(`Refusing to seed ${u}: this script is for local development only.`);
    process.exit(1);
  }
}

// ───────────────────────── HTTP helpers ─────────────────────────
let cookie = '';
async function api(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Origin: APP,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const msg = data?.error ? `${data.error.code}: ${data.error.message} ${JSON.stringify(data.error.fields ?? '')}` : text;
    throw new Error(`${method} ${path} → ${res.status} ${msg}`);
  }
  return data;
}

async function signIn() {
  const r = await api('POST', '/api/auth/magic-link', { email: EMAIL, redirect: '/app' });
  if (!r?.devLink) throw new Error('No devLink returned. Is the worker running with ENVIRONMENT=development?');
  const token = new URL(r.devLink).searchParams.get('token');
  const res = await fetch(`${API}/api/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(API).origin },
    body: new URLSearchParams({ token }),
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
  const session = set.map((c) => c.split(';')[0]).find((c) => c.startsWith('qf_session'));
  if (!session) throw new Error(`Sign-in failed (HTTP ${res.status}).`);
  cookie = session;
}

// ───────────────────────── sample content ─────────────────────────
const design = (over = {}) => ({
  fg: '#17171B',
  bg: '#FFFFFF',
  dotStyle: 'rounded',
  eyeFrameStyle: 'rounded',
  eyeDotStyle: 'rounded',
  frame: { style: 'none', text: 'SCAN ME', color: '#17171B', textColor: '#FFFFFF' },
  ecc: 'M',
  margin: 4,
  ...over,
});

const CODES = [
  { key: 'menu', weight: 30, folder: 'Restaurant', body: {
    name: 'Spring menu · table cards', type: 'menu', mode: 'dynamic',
    design: design({ eyeColor: '#1F6F50', frame: { style: 'caption', text: 'SCAN FOR MENU', color: '#1F6F50', textColor: '#FFFFFF' } }),
    content: { businessName: 'Casa Verde', title: 'Spring menu', hours: 'Daily 12:00–22:00', currency: '$', theme: '#1F6F50',
      sections: [
        { name: 'Starters', items: [
          { name: 'Pea & mint soup', description: 'Crème fraîche, sourdough croutons', price: '8.50', tags: ['vegetarian'] },
          { name: 'Burrata', description: 'Heirloom tomatoes, basil oil', price: '12.00' },
        ] },
        { name: 'Mains', items: [
          { name: 'Wild mushroom risotto', description: 'Aged parmesan, thyme', price: '18.50', tags: ['vegetarian'] },
          { name: 'Grilled sea bass', description: 'Lemon butter, new potatoes', price: '24.00' },
        ] },
        { name: 'Desserts', items: [{ name: 'Olive oil cake', description: 'Blood orange, mascarpone', price: '9.00' }] },
      ] } } },
  { key: 'feedback', weight: 8, folder: 'Restaurant', body: {
    name: 'Table feedback card', type: 'feedback', mode: 'dynamic', design: design({ fg: '#2B4C9B' }),
    content: { businessName: 'Casa Verde', question: 'How was your meal today?', thankYou: 'Thank you. See you again soon.', askEmail: true, theme: '#2B4C9B' } } },
  { key: 'wifi', weight: 0, folder: 'Restaurant', body: {
    name: 'Guest WiFi', type: 'wifi', mode: 'static', design: design({ dotStyle: 'dots' }),
    content: { ssid: 'CasaVerde-Guest', password: 'welcome-guest', encryption: 'WPA' } } },
  { key: 'coupon', weight: 14, folder: 'Print', body: {
    name: 'Flyer · 20% off', type: 'coupon', mode: 'dynamic',
    design: design({ fg: '#8A3B12', frame: { style: 'card', text: 'SAVE 20%', color: '#8A3B12', textColor: '#FFFFFF' } }),
    content: { businessName: 'Casa Verde', headline: '20% off your next visit', description: 'Show this code when you order.', code: 'SPRING20', terms: 'One per table. Not valid with other offers.', theme: '#8A3B12' } } },
  { key: 'vcard', weight: 9, folder: 'Print', body: {
    name: 'Business card · Alex Morgan', type: 'vcard', mode: 'dynamic', design: design({ dotStyle: 'classy' }),
    content: { firstName: 'Alex', lastName: 'Morgan', org: 'Casa Verde', title: 'Owner',
      phones: [{ label: 'Mobile', number: '+1 555 010 2030' }], emails: [{ label: 'Work', email: 'alex@example.com' }],
      website: 'https://example.com', address: { city: 'Austin', region: 'TX', country: 'USA' } } } },
  { key: 'site', weight: 16, folder: 'Marketing', body: {
    name: 'Website · homepage', type: 'url', mode: 'dynamic', design: design({ dotStyle: 'extra-rounded', eyeColor: '#1F6F50' }),
    content: { url: 'https://example.com' }, utm: { source: 'qr', medium: 'print', campaign: 'spring' } } },
  { key: 'links', weight: 11, folder: 'Marketing', body: {
    name: 'Link in bio', type: 'links', mode: 'dynamic', design: design({ fg: '#6B2F7A' }),
    content: { title: 'Casa Verde', bio: 'Seasonal kitchen in Austin, TX.', theme: '#6B2F7A',
      links: [{ label: 'Book a table', url: 'https://example.com/book' }, { label: 'Our menu', url: 'https://example.com/menu' }, { label: 'Instagram', url: 'https://instagram.com/example' }] } } },
  { key: 'event', weight: 6, folder: 'Marketing', body: {
    name: 'Summer launch party', type: 'event', mode: 'dynamic', design: design({ frame: { style: 'badge', text: 'RSVP', color: '#17171B', textColor: '#FFFFFF' } }),
    content: { title: 'Summer menu launch', start: '2026-10-17T19:00', end: '2026-10-17T23:00', tz: 'America/Chicago', location: 'Casa Verde, Austin', description: 'Live music and tasting plates.', theme: '#1F6F50' } } },
  { key: 'app', weight: 6, folder: null, body: {
    name: 'Get the app', type: 'appstore', mode: 'dynamic', design: design(),
    content: { appName: 'Casa Verde', description: 'Order ahead and skip the line.', iosUrl: 'https://apps.apple.com/app/id000000000', androidUrl: 'https://play.google.com/store/apps/details?id=com.example.casaverde', fallbackUrl: 'https://example.com/app' } } },
  // Link types (url, email, sms, phone, location, whatsapp) are dynamic-only since 2026-09-27.
  { key: 'phone', weight: 3, folder: null, body: {
    name: 'Call for reservations', type: 'phone', mode: 'dynamic', design: design({ dotStyle: 'square', eyeFrameStyle: 'square', eyeDotStyle: 'square' }),
    content: { number: '+1 555 010 2030' } } },
];

// ───────────────────────── scan history generator ─────────────────────────
const DAY = 86_400_000;
const HOUR = 3_600_000;
let seed = 20260926;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (pairs) => {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1][0];
};
const PLACES = [
  [['US', 'Texas', 'Austin'], 40], [['US', 'New York', 'New York'], 12], [['US', 'California', 'San Francisco'], 6],
  [['GB', 'England', 'London'], 8], [['DE', 'Berlin', 'Berlin'], 5], [['IN', 'Maharashtra', 'Mumbai'], 6],
  [['IN', 'Karnataka', 'Bengaluru'], 4], [['CA', 'Ontario', 'Toronto'], 6], [['FR', 'Île-de-France', 'Paris'], 4],
  [['MX', 'Nuevo León', 'Monterrey'], 5], [['AU', 'New South Wales', 'Sydney'], 4],
];
const TECH = [
  [['mobile', 'iOS', 'Safari'], 46], [['mobile', 'Android', 'Chrome'], 30], [['mobile', 'Android', 'Samsung Internet'], 8],
  [['mobile', 'iOS', 'Chrome'], 4], [['tablet', 'iOS', 'Safari'], 4], [['desktop', 'Windows', 'Chrome'], 4],
  [['desktop', 'macOS', 'Safari'], 2], [['desktop', 'Windows', 'Edge'], 2],
];
const LANGS = { US: [['en', 90], ['es', 10]], GB: [['en', 1]], DE: [['de', 85], ['en', 15]], IN: [['en', 60], ['hi', 40]],
  CA: [['en', 80], ['fr', 20]], FR: [['fr', 1]], MX: [['es', 1]], AU: [['en', 1]] };
// Busy at lunch and dinner (UTC hours shifted for a US-central audience).
const HOURS = Array.from({ length: 24 }, (_, h) => [h, [17, 18, 19].includes(h) ? 9 : [0, 1, 2, 3].includes(h) ? 11 : [4, 5, 6, 7, 8, 9, 10].includes(h) ? 1 : 3]);

function generateScans(codes, orgId, now) {
  const todayStart = Math.floor(now / DAY) * DAY;
  const rows = [];
  for (let d = 30; d >= 1; d--) {
    const dayStart = todayStart - d * DAY;
    const weekday = new Date(dayStart).getUTCDay();
    const trend = 0.6 + (30 - d) / 30; // growing over the month
    const weekend = weekday === 5 || weekday === 6 ? 1.6 : 1;
    for (const c of codes) {
      if (!c.weight) continue;
      const n = Math.round(c.weight * trend * weekend * (0.7 + rnd() * 0.6));
      const visitors = [];
      for (let i = 0; i < n; i++) {
        const [country, region, city] = pick(PLACES);
        const [device, os, browser] = pick(TECH);
        const repeat = visitors.length > 2 && rnd() < 0.22;
        const visitor = repeat ? visitors[Math.floor(rnd() * visitors.length)] : Math.floor(rnd() * 2 ** 52).toString(16).padStart(16, '0').slice(0, 16);
        if (!repeat) visitors.push(visitor);
        rows.push({
          code_id: c.id, org_id: orgId, ts: dayStart + pick(HOURS) * HOUR + Math.floor(rnd() * HOUR),
          country, region, city, device, os, browser, lang: pick(LANGS[country] ?? [['en', 1]]),
          visitor, is_unique: repeat ? 0 : 1,
        });
      }
    }
  }
  rows.sort((a, b) => a.ts - b.ts);
  return rows;
}

const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`);

function buildSql(rows, codes, orgId, now) {
  const todayStart = Math.floor(now / DAY) * DAY;
  const lines = [];
  rows.forEach((r, i) => {
    lines.push(`INSERT INTO scans (id, code_id, org_id, ts, country, region, city, device, os, browser, lang, visitor, is_unique, variant) VALUES (${i + 1}, ${q(r.code_id)}, ${q(r.org_id)}, ${r.ts}, ${q(r.country)}, ${q(r.region)}, ${q(r.city)}, ${q(r.device)}, ${q(r.os)}, ${q(r.browser)}, ${q(r.lang)}, ${q(r.visitor)}, ${r.is_unique}, 'default');`);
  });
  // Daily rollups (same shape the cron writes: see apps/worker/src/lib/rollup.ts).
  const SEP = '\u001f';
  const daily = new Map();
  for (const r of rows) {
    const day = Math.floor(r.ts / DAY);
    const k = `${r.code_id}|${day}`;
    const e = daily.get(k) ?? { code_id: r.code_id, day, total: 0, uniq: 0, hours: {}, geo: {}, tech: {} };
    e.total++;
    e.uniq += r.is_unique;
    const hr = String(Math.floor(r.ts / HOUR) % 24);
    e.hours[hr] = (e.hours[hr] ?? 0) + 1;
    const g = `${r.country}${SEP}${r.city}`;
    e.geo[g] = (e.geo[g] ?? 0) + 1;
    const t = [r.device, r.os, r.browser, r.lang].join(SEP);
    e.tech[t] = (e.tech[t] ?? 0) + 1;
    daily.set(k, e);
  }
  for (const e of daily.values()) {
    lines.push(`INSERT INTO scan_daily (code_id, org_id, day, total, uniq, hours, geo, tech) VALUES (${q(e.code_id)}, ${q(orgId)}, ${e.day}, ${e.total}, ${e.uniq}, ${q(JSON.stringify(e.hours))}, ${q(JSON.stringify(e.geo))}, ${q(JSON.stringify(e.tech))});`);
  }
  // Everything up to the last seeded id is rolled up; raw reads start at today.
  lines.push(`INSERT INTO cron_state (key, value, updated_at) VALUES ('scan_rollup', ${q(JSON.stringify({ id: rows.length, ts: todayStart }))}, ${now}) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`);
  // Per-code counters and this month's usage.
  const month = new Date(now).toISOString().slice(0, 7);
  const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
  for (const c of codes) {
    const mine = rows.filter((r) => r.code_id === c.id);
    if (!mine.length) continue;
    lines.push(`UPDATE qr_codes SET scan_count = scan_count + ${mine.length}, last_scan_at = ${mine[mine.length - 1].ts} WHERE id = ${q(c.id)};`);
  }
  const thisMonth = rows.filter((r) => r.ts >= monthStart).length;
  lines.push(`INSERT INTO usage_monthly (org_id, month, scans) VALUES (${q(orgId)}, ${q(month)}, ${thisMonth}) ON CONFLICT (org_id, month) DO UPDATE SET scans = scans + excluded.scans;`);
  // Feedback ratings for the feedback card.
  const fb = codes.find((c) => c.key === 'feedback');
  const comments = ['Lovely risotto.', 'Great service, a bit loud.', 'Best sea bass in town.', null, 'Dessert was the highlight.', null, 'Slow at peak time.', 'Will come back.'];
  for (let i = 0; i < 14; i++) {
    const rating = pick([[5, 50], [4, 30], [3, 12], [2, 5], [1, 3]]);
    const id = 'seedfb' + String(i).padStart(15, '0');
    lines.push(`INSERT OR IGNORE INTO feedback (id, code_id, org_id, rating, comment, email, created_at) VALUES (${q(id)}, ${q(fb.id)}, ${q(orgId)}, ${rating}, ${q(comments[i % comments.length])}, NULL, ${now - Math.floor(rnd() * 28 * DAY)});`);
  }
  return lines.join('\n') + '\n';
}

function d1(argsList) {
  return execFileSync(process.execPath, [join(root, 'scripts/long-paths.mjs'), 'wrangler', 'd1', 'execute', 'qrforge', '--local', ...argsList], {
    cwd: join(root, 'apps/worker'),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function scanCount() {
  const out = d1(['--command', 'SELECT COUNT(*) AS n FROM scans', '--json']);
  const json = out.slice(out.indexOf('\n[') >= 0 ? out.indexOf('\n[') + 1 : out.indexOf('['));
  return JSON.parse(json)[0].results[0].n;
}

// ───────────────────────── main ─────────────────────────
async function main() {
  await signIn();
  let me = await api('GET', '/api/me');
  const orgId = me.org.id;
  console.log(`Signed in as ${me.user.email} (workspace "${me.org.name}")`);

  if (EXPIRE && me.user.isAdmin) {
    console.error(`${me.user.email} is an admin, so its workspace gets an admin override. Use --expired with another address.`);
    process.exit(1);
  }
  if (EXPIRE && me.plan.plan === 'none') {
    console.log(`The plan of "${me.org.name}" has already ended. Sign in at ${APP}/app/login with ${EMAIL} to see the lock screen.`);
    return;
  }

  if (me.user.isAdmin && me.plan.plan !== 'professional') {
    await api('PATCH', `/api/admin/orgs/${orgId}`, { planOverride: 'professional' });
    console.log('Workspace set to Professional (admin override) so every feature can be tried.');
  } else if (me.plan.plan === 'none') {
    // An expired workspace is locked (402 plan_expired on every workspace endpoint except billing).
    console.error(
      `The plan of "${me.org.name}" has ended, so the workspace is locked. Seed as an address listed in ADMIN_EMAILS ` +
        '(the script then sets an admin override), or give the workspace a plan in Admin first.',
    );
    process.exit(1);
  }

  const existing = await api('GET', '/api/codes', undefined).catch(() => ({ total: 0 }));
  if (existing.total > 0) {
    console.log(`This workspace already has ${existing.total} codes. Nothing to seed.`);
    if (EXPIRE) expireWorkspace(orgId);
    return;
  }

  const folders = {};
  for (const name of ['Restaurant', 'Print', 'Marketing']) {
    const f = await api('POST', '/api/folders', { name });
    folders[name] = f.id;
  }

  const created = [];
  for (const c of CODES) {
    const body = { ...c.body, ...(c.folder ? { folderId: folders[c.folder] } : {}) };
    const code = await api('POST', '/api/codes', body);
    created.push({ ...c, id: code.id, slug: code.slug, shortUrl: code.shortUrl });
    console.log(`  created ${code.mode.padEnd(7)} ${code.type.padEnd(9)} ${code.name}${code.shortUrl ? '  ' + code.shortUrl : ''}`);
  }

  if (WITH_HISTORY) {
    if (scanCount() === 0) {
      const now = Date.now();
      const rows = generateScans(created, orgId, now);
      const dir = mkdtempSync(join(tmpdir(), 'qrforge-seed-'));
      const file = join(dir, 'seed.sql');
      writeFileSync(file, buildSql(rows, created, orgId, now));
      d1(['--file', file, '--yes']);
      console.log(`  wrote ${rows.length} scans over the last 30 days, daily rollups and 14 feedback ratings`);
    } else {
      console.log('  the local scans table is not empty, so no history was written (live scans still work)');
    }
  }

  // A few real scans through the redirect path so "today" has live data.
  const phones = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  ];
  let live = 0;
  for (const c of created.filter((x) => x.shortUrl && x.weight >= 10)) {
    for (const ua of phones) {
      try {
        await fetch(c.shortUrl, { headers: { 'User-Agent': ua, 'Accept-Language': 'en-US' }, redirect: 'manual' });
        live++;
      } catch (err) {
        console.warn(`  live scan of ${c.shortUrl} failed (${err.cause?.code ?? err.message}); skipping`);
      }
    }
  }
  if (live) console.log(`  made ${live} live scans for today`);

  if (EXPIRE) expireWorkspace(orgId);

  me = await api('GET', '/api/me');
  console.log(`\nDone. Plan: ${me.plan.plan}. Codes: ${me.usage.dynamicCodes} dynamic, ${me.usage.staticCodes} static.`);
  console.log(`Sign in at ${APP}/app/login with ${EMAIL} and press "Open sign-in link".`);
}

/** Ends the workspace's plan: trial over 10 days ago, no admin override (the API evaluates the plan on every request). */
function expireWorkspace(orgId) {
  if (!/^[A-Za-z0-9_-]+$/.test(orgId)) throw new Error(`Unexpected workspace id ${orgId}`);
  const trialEnded = Date.now() - 10 * DAY;
  d1(['--command', `UPDATE orgs SET trial_ends_at = ${trialEnded}, plan_override = NULL WHERE id = '${orgId}'`]);
  console.log('  ended the workspace plan (trial ended 10 days ago): the dashboard is locked and dynamic codes show the expired page');
  console.log('  scan pages may take up to 60 s to switch, because plans are cached at the edge for that long');
}

main().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
