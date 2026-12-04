#!/usr/bin/env node
/**
 * Creates the 6 recurring Polar products (USD, no trial) and prints the POLAR_PRODUCT_* env lines (SPEC §9, §13).
 *
 *   node apps/worker/scripts/polar-setup.mjs              # create what is missing
 *   node apps/worker/scripts/polar-setup.mjs --dry-run    # show what would happen, change nothing
 *   node apps/worker/scripts/polar-setup.mjs --server=production --api-url=https://api.example.com
 *
 * Settings (flags win over env, env wins over apps/worker/.dev.vars):
 *   POLAR_ACCESS_TOKEN   organization access token (required unless --dry-run)
 *   POLAR_SERVER         sandbox | production (default: sandbox — tokens only work on the server they were made on)
 *   API_URL              worker API origin, used to print the webhook URL
 *
 * Prices and plan names are read from packages/shared/src/plans.ts and the brand name from brand.ts, so this script
 * never disagrees with the app. Idempotent: existing (non-archived) products are matched by name and reused.
 * Node 18+ (global fetch), no dependencies.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const workerDir = resolve(here, '..');
const repoRoot = resolve(workerDir, '..', '..');

const PLAN_IDS = ['starter', 'advanced', 'professional'];
const INTERVALS = /** @type {const} */ (['month', 'year']);
const INTERVAL_LABEL = { month: 'Monthly', year: 'Yearly' };

// ───────────────────────── args & settings ─────────────────────────

function parseArgs(argv) {
  const out = { dryRun: false, help: false, server: undefined, apiUrl: undefined };
  for (const arg of argv) {
    if (arg === '--dry-run' || arg === '-n') out.dryRun = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg.startsWith('--server=')) out.server = arg.slice('--server='.length);
    else if (arg.startsWith('--api-url=')) out.apiUrl = arg.slice('--api-url='.length);
    else throw new Error(`Unknown argument: ${arg} (try --help)`);
  }
  return out;
}

/**
 * `value` without its trailing slashes. Same as trimTrailingSlashes in packages/shared/src/utils.ts (this script runs
 * without a TS toolchain): a scan from the end, where a `/+$` regex is quadratic on long runs of slashes.
 */
function trimTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) end--;
  return value.slice(0, end);
}

/** Minimal .dev.vars / .env parser: KEY=VALUE per line, # comments, optional quotes. */
export function parseDevVars(text) {
  const vars = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

function loadSettings(args) {
  const devVarsPath = resolve(workerDir, '.dev.vars');
  const fileVars = existsSync(devVarsPath) ? parseDevVars(readFileSync(devVarsPath, 'utf8')) : {};
  const pick = (key) => process.env[key] || fileVars[key] || '';
  const server = (args.server || pick('POLAR_SERVER') || 'sandbox').toLowerCase();
  if (server !== 'sandbox' && server !== 'production') {
    throw new Error(`POLAR_SERVER must be "sandbox" or "production" (got "${server}")`);
  }
  return {
    token: pick('POLAR_ACCESS_TOKEN'),
    server,
    base: server === 'sandbox' ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh',
    apiUrl: trimTrailingSlashes(args.apiUrl || pick('API_URL') || ''),
    usedDevVars: Object.keys(fileVars).length > 0,
  };
}

// ───────────────────────── plans from packages/shared ─────────────────────────

/**
 * Reads brand name, plan names and prices (cents) from the shared TypeScript sources without a TS toolchain.
 * Fails loudly if the source shape changes instead of guessing.
 */
export function readCatalog(root = repoRoot) {
  const plansSrc = readFileSync(resolve(root, 'packages/shared/src/plans.ts'), 'utf8');
  const brandSrc = readFileSync(resolve(root, 'packages/shared/src/brand.ts'), 'utf8');
  const brand = /\bname:\s*'([^']+)'/.exec(brandSrc)?.[1];
  if (!brand) throw new Error('Could not read BRAND.name from packages/shared/src/brand.ts');

  const plans = {};
  for (const id of PLAN_IDS) {
    const re = new RegExp(
      `\\b${id}:\\s*\\{\\s*id:\\s*'${id}',\\s*name:\\s*'([^']+)'[\\s\\S]*?prices:\\s*\\{\\s*month:\\s*([\\d_]+),\\s*year:\\s*([\\d_]+)`,
    );
    const m = re.exec(plansSrc);
    if (!m) throw new Error(`Could not read the "${id}" plan from packages/shared/src/plans.ts`);
    const month = Number(m[2].replace(/_/g, ''));
    const year = Number(m[3].replace(/_/g, ''));
    if (!Number.isInteger(month) || !Number.isInteger(year) || month <= 0 || year <= 0) {
      throw new Error(`Invalid prices for "${id}" in plans.ts`);
    }
    plans[id] = { name: m[1], prices: { month, year } };
  }
  return { brand, plans };
}

/** The 6 products to exist in Polar. */
export function desiredProducts(catalog) {
  const out = [];
  for (const id of PLAN_IDS) {
    for (const interval of INTERVALS) {
      const plan = catalog.plans[id];
      out.push({
        plan: id,
        interval,
        envKey: `POLAR_PRODUCT_${id.toUpperCase()}_${interval.toUpperCase()}`,
        name: `${catalog.brand} ${plan.name} (${INTERVAL_LABEL[interval]})`,
        description: `${catalog.brand} ${plan.name} plan, billed ${interval === 'month' ? 'monthly' : 'yearly'}.`,
        priceCents: plan.prices[interval],
      });
    }
  }
  return out;
}

// ───────────────────────── Polar API ─────────────────────────

async function polar(settings, method, path, body) {
  const res = await fetch(`${settings.base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${settings.token}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Polar ${method} ${path} failed with ${res.status}: ${text.slice(0, 800)}`);
  }
  return text ? JSON.parse(text) : {};
}

/** Every non-archived product of the organization (paginated). */
async function listProducts(settings) {
  const items = [];
  for (let page = 1; page <= 50; page++) {
    const data = await polar(settings, 'GET', `/v1/products/?is_archived=false&limit=100&page=${page}`);
    items.push(...(data.items ?? []));
    const maxPage = data.pagination?.max_page ?? 1;
    if (page >= maxPage) break;
  }
  return items;
}

/** Warn when an existing product does not match what the app expects (we never edit existing products). */
function describeMismatch(product, want) {
  const problems = [];
  if (product.is_recurring === false) problems.push('it is not recurring');
  if (product.recurring_interval && product.recurring_interval !== want.interval) {
    problems.push(`interval is ${product.recurring_interval}, expected ${want.interval}`);
  }
  const fixed = (product.prices ?? []).find((p) => p.amount_type === 'fixed' && !p.is_archived);
  if (!fixed) problems.push('it has no fixed price');
  else {
    if (fixed.price_amount !== want.priceCents) {
      problems.push(`price is ${fixed.price_amount} cents, expected ${want.priceCents}`);
    }
    if (fixed.price_currency && fixed.price_currency.toLowerCase() !== 'usd') {
      problems.push(`currency is ${fixed.price_currency}, expected usd`);
    }
  }
  return problems;
}

/**
 * Ensures every wanted product exists (exact name match among non-archived products) and creates the missing ones
 * unless `dryRun`. Returns the wanted list with Polar ids (null = would be created). Never edits existing products.
 */
export async function syncProducts(settings, wanted, { dryRun = false, log = console.log } = {}) {
  const existing = settings.token ? await listProducts(settings) : [];
  const results = [];
  for (const want of wanted) {
    const found = existing.find((p) => p.name === want.name);
    const price = `$${(want.priceCents / 100).toFixed(2)}/${want.interval}`;
    if (found) {
      const problems = describeMismatch(found, want);
      log(`✓ exists   ${want.name} — ${found.id}${problems.length ? `  ⚠ ${problems.join('; ')}` : ''}`);
      results.push({ ...want, id: found.id });
      continue;
    }
    if (dryRun) {
      log(`+ would create ${want.name} (${price}, recurring, no trial)`);
      results.push({ ...want, id: null });
      continue;
    }
    const created = await polar(settings, 'POST', '/v1/products/', {
      name: want.name,
      description: want.description,
      recurring_interval: want.interval,
      prices: [{ amount_type: 'fixed', price_amount: want.priceCents, price_currency: 'usd' }],
      metadata: { plan: want.plan, interval: want.interval },
    });
    if (!created.id) throw new Error(`Polar did not return an id for ${want.name}`);
    log(`+ created  ${want.name} (${price}) — ${created.id}`);
    results.push({ ...want, id: created.id });
  }
  return results;
}

// ───────────────────────── main ─────────────────────────

const HELP = `Usage: node apps/worker/scripts/polar-setup.mjs [--dry-run] [--server=sandbox|production] [--api-url=URL]

Creates the 6 QRForge subscription products in Polar (if missing) and prints the POLAR_PRODUCT_* lines.
Reads POLAR_ACCESS_TOKEN / POLAR_SERVER / API_URL from the environment or apps/worker/.dev.vars.`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  const settings = loadSettings(args);
  const catalog = readCatalog();
  const wanted = desiredProducts(catalog);

  console.log(`Polar server: ${settings.server} (${settings.base})${settings.usedDevVars ? ' · read apps/worker/.dev.vars' : ''}`);
  if (args.dryRun) console.log('Dry run: nothing will be created.\n');

  if (!settings.token && !args.dryRun) {
    throw new Error(
      'POLAR_ACCESS_TOKEN is not set. Create an organization access token in Polar (Settings → Developers) and\n' +
        'export it, or add it to apps/worker/.dev.vars. Use --dry-run to preview without a token.',
    );
  }

  if (!settings.token) console.log('No POLAR_ACCESS_TOKEN: skipping the lookup of existing products.\n');
  const results = await syncProducts(settings, wanted, { dryRun: args.dryRun });

  console.log('\n# Worker secrets / .dev.vars');
  for (const r of results) console.log(`${r.envKey}=${r.id ?? '<created on a real run>'}`);

  const webhook = settings.apiUrl
    ? `${settings.apiUrl}/api/webhooks/polar`
    : 'https://api.<your-domain>/api/webhooks/polar  (pass --api-url=… to print the exact URL)';
  console.log(`
Next steps
1. Production: run "npx wrangler secret put <NAME> --env production" for each line above
   (local dev: paste them into apps/worker/.dev.vars).
2. In Polar → Settings → Webhooks add an endpoint:
     URL:    ${webhook}
     Format: Raw
     Events: subscription.created, subscription.updated, subscription.active,
             subscription.canceled, subscription.uncanceled, subscription.revoked
3. Copy the webhook secret into POLAR_WEBHOOK_SECRET (wrangler secret / .dev.vars).`);
}

// Run only when executed directly (the helpers above can be imported by tests).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\npolar-setup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
