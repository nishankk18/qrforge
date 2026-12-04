#!/usr/bin/env node
/**
 * Post-build checks for the public site (everything in apps/web/dist except the /app SPA):
 *   node apps/web/scripts/check-dist.mjs        (after `npm run build -w @qrforge/web`)
 *
 * - required files exist (.htaccess, robots.txt, sitemap, manifest, icons, 404, Pagefind bundle)
 * - every internal link / asset reference resolves to a file in dist
 * - each page has a <title>, meta description, one <h1>, canonical (unless noindex) and valid JSON-LD
 * - no emoji in page text
 * - reports the JavaScript each page ships (marketing pages must stay light)
 * Exits with code 1 when something is wrong.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../dist');
const problems = [];
const warn = (msg) => problems.push(msg);

if (!fs.existsSync(dist)) {
  console.error('dist/ not found. Run `npm run build -w @qrforge/web` first.');
  process.exit(1);
}

const required = [
  'index.html',
  '404.html',
  '.htaccess',
  'robots.txt',
  'sitemap-index.xml',
  'site.webmanifest',
  'favicon.svg',
  'favicon.ico',
  'og.png',
  'icon-192.png',
  'icon-512.png',
  'apple-touch-icon.png',
  'pricing/index.html',
  'features/index.html',
  'qr-types/index.html',
  'help/index.html',
  'help/contact/index.html',
  'legal/privacy/index.html',
  'legal/terms/index.html',
  'legal/dpa/index.html',
  'legal/acceptable-use/index.html',
];
for (const f of required) if (!fs.existsSync(path.join(dist, f))) warn(`missing ${f}`);
if (!fs.existsSync(path.join(dist, 'pagefind/pagefind-ui.js'))) {
  console.warn('note: dist/pagefind/pagefind-ui.js is missing (search falls back to titles only)');
}

/** All .html files outside /app. */
function htmlFiles(dir, rel = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (r === 'app' || r === '_astro' || r === 'pagefind') continue;
      out.push(...htmlFiles(path.join(dir, entry.name), r));
    } else if (entry.name.endsWith('.html')) out.push(r);
  }
  return out;
}

function resolves(ref) {
  const clean = decodeURIComponent(ref.split('#')[0].split('?')[0]);
  if (clean === '' || clean === '/') return fs.existsSync(path.join(dist, 'index.html'));
  // the dashboard SPA handles everything under /app (via .htaccess)
  if (clean === '/app' || clean.startsWith('/app/')) return fs.existsSync(path.join(dist, 'app/index.html'));
  const p = path.join(dist, clean);
  if (clean.endsWith('/')) return fs.existsSync(path.join(p, 'index.html'));
  return fs.existsSync(p) || fs.existsSync(path.join(p, 'index.html'));
}

// emoji & pictographs (text only; SVG paths never contain these code points)
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
const pages = htmlFiles(dist);
const jsReport = [];

for (const rel of pages) {
  const html = fs.readFileSync(path.join(dist, rel), 'utf8');
  const where = `/${rel}`;

  for (const m of html.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)) {
    const ref = m[1].replace(/&amp;/g, '&');
    if (ref.startsWith('//')) continue;
    if (!resolves(ref)) warn(`${where}: broken link ${ref}`);
  }

  if (!/<title>[^<]+<\/title>/.test(html)) warn(`${where}: missing <title>`);
  if (!/<meta name="description" content="[^"]+"/.test(html)) warn(`${where}: missing meta description`);
  const noindex = /<meta name="robots" content="noindex/.test(html);
  if (!noindex && !/<link rel="canonical" href="https?:\/\/[^"]+"/.test(html))
    warn(`${where}: missing canonical`);
  const h1s = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1s !== 1) warn(`${where}: expected one <h1>, found ${h1s}`);
  if (!/<html lang="en"/.test(html)) warn(`${where}: missing lang`);
  if (!/href="#main"/.test(html) || !/id="main"/.test(html)) warn(`${where}: missing skip link target`);

  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(m[1]);
      for (const item of Array.isArray(data) ? data : [data]) {
        if (item['@context'] !== 'https://schema.org' || !item['@type'])
          warn(`${where}: JSON-LD without @context/@type`);
      }
    } catch (err) {
      warn(`${where}: invalid JSON-LD (${err.message})`);
    }
  }

  // Drop script and style elements before the emoji check: tag names in any case, and end tags with
  // spaces or (ignored) attributes, which browsers accept (</script >, </SCRIPT foo>).
  const text = html
    .replace(/<script(?:[\s/][^>]*)?>[\s\S]*?<\/script(?:[\s/][^>]*)?>/gi, ' ')
    .replace(/<style(?:[\s/][^>]*)?>[\s\S]*?<\/style(?:[\s/][^>]*)?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  if (EMOJI.test(text)) warn(`${where}: contains emoji`);

  let js = 0;
  for (const m of html.matchAll(
    /<script(?![^>]*type="application\/(?:ld\+)?json")[^>]*>([\s\S]*?)<\/script>/g,
  ))
    js += m[1].length;
  for (const m of html.matchAll(/<script[^>]*\ssrc="(\/[^"]+)"/g)) {
    const f = path.join(dist, m[1]);
    if (fs.existsSync(f)) js += fs.statSync(f).size;
  }
  jsReport.push([where, js]);
}

console.log(`checked ${pages.length} pages`);
const heavy = jsReport.filter(([, js]) => js > 20_000);
for (const [where, js] of heavy)
  warn(`${where}: ships ${(js / 1024).toFixed(1)} KB of JavaScript (limit 20 KB)`);
const maxJs = Math.max(...jsReport.map(([, js]) => js));
console.log(`largest page JavaScript: ${(maxJs / 1024).toFixed(1)} KB (before gzip)`);

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log('all checks passed');
