/**
 * Help-center and legal copy must describe the product as it actually behaves. Each block ties the wording of an
 * article to the code it describes (shared constants, pure SPA helpers, UI labels in the SPA source, or the
 * worker's user-agent parser), so a change on either side that makes them disagree fails here.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND, dataKeptUntilDay, getEffectivePlan, startOfUtcDay, type PlanInfo } from '@qrforge/shared';
import {
  ANALYTICS_CSV_COLUMNS,
  MAX_TAGS,
  TRASH_RETENTION_DAYS,
  TagsSchema,
  isAllowedWhenExpired,
  type Me,
} from '@qrforge/shared/api';
import {
  DATA_DELETION_FINAL_WARNING_DAYS,
  DATA_DELETION_WARNING_DAYS,
  DATA_RETENTION_AFTER_EXPIRY_DAYS,
  PLAN_IDS,
  PLANS,
} from '@qrforge/shared/plans';
import { LEGACY_STATIC_TYPE_IDS, QR_TYPE_IDS, QR_TYPES, type QrTypeId } from '@qrforge/shared/qr-types';
import { describe, expect, it } from 'vitest';
import { parseUserAgent } from '../../worker/src/scan/ua';
import { BULK_TYPE_SPECS } from '../src/app/lib/csv';
import { planCtaLabel } from '../src/app/pages/billing/pricing';
import { onboardingProgress } from '../src/app/pages/onboarding/onboarding';
import {
  PLAN_ENDED_TITLE,
  SETTINGS_TABS_OPEN_WHEN_PLAN_ENDED,
  isPathOpenWhenPlanEnded,
} from '../src/app/shell/planLock';
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_TYPES, MESSAGES } from '../src/components/site/contact-validation';
import {
  EXPORT_CONTENTS_TEXT,
  LINK_TYPES,
  RETENTION_LABEL,
  RETENTION_MONTHS,
  STATIC_TYPES_TEXT,
} from '../src/components/site/plan-rules';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(resolve(WEB, rel), 'utf8').replace(/\r\n/g, '\n');
const article = (id: string) => read(`src/content/help/${id}.md`);
/** Source text with every run of whitespace (line breaks included) collapsed to one space, for wrapped HTML copy. */
const flat = (text: string) => text.replace(/\s+/g, ' ');
const DAY_MS = 86_400_000;

/** Every help article: id (`billing/when-your-plan-ends`) → Markdown. */
function allArticles(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(resolve(WEB, 'src/content/help', dir), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}${entry.name}/`, `${prefix}${entry.name}/`);
      else if (entry.name.endsWith('.md'))
        out.set(`${prefix}${entry.name.slice(0, -3)}`, article(`${dir}${entry.name.slice(0, -3)}`));
    }
  };
  walk('', '');
  return out;
}

/** The dashboard SPA's source (src/app/**), where every UI label an article quotes must exist. */
function appSource(): string {
  const parts: string[] = [];
  const walk = (rel: string) => {
    for (const entry of readdirSync(resolve(WEB, rel), { withFileTypes: true })) {
      const path = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) parts.push(read(path));
    }
  };
  walk('src/app');
  return parts.join('\n');
}

/** "A, B or C" */
const orList = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
/** "A, B and C" */
const andList = (items: string[]) =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

/** Rows of the Markdown table whose header row starts with `| <firstHeader> |` (cells trimmed, header excluded). */
function tableRows(md: string, firstHeader: string): string[][] {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\|\\s*${firstHeader}\\s*\\|`).test(l));
  expect(start, `table starting with "${firstHeader}"`).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(
      line
        .slice(1, line.endsWith('|') ? -1 : undefined)
        .split('|')
        .map((c) => c.trim()),
    );
  }
  return rows;
}

describe('SC-3: support attachments', () => {
  const LABEL: Record<(typeof ATTACHMENT_TYPES)[number], string> = {
    'image/png': 'PNG',
    'image/jpeg': 'JPG',
    'image/webp': 'WebP',
  };
  const allowed = orList(ATTACHMENT_TYPES.map((t) => LABEL[t]));
  const mb = ATTACHMENT_MAX_BYTES / (1024 * 1024);

  it('the form hint and client error name the same types the form accepts', () => {
    expect(allowed).toBe('PNG, JPG or WebP');
    expect(MESSAGES.attachmentType).toBe(`Attach a ${allowed} image`);
    expect(read('src/components/site/ContactForm.astro')).toContain(`${allowed}, up to ${mb} MB`);
  });

  for (const id of ['account/contact-support', 'account/abusive-codes']) {
    it(`${id} only promises types the ticket form and API accept`, () => {
      const line = article(id)
        .split('\n')
        .find((l) => l.includes(`${mb} MB`));
      expect(line).toBeDefined();
      expect(line).toContain(`${allowed} images up to ${mb} MB work.`);
      expect(line).not.toMatch(/\bGIF\b|\bPDF\b/);
    });
  }
});

describe('SC-4: tags are only set through bulk create', () => {
  const md = article('getting-started/folders-and-tags');

  it('does not say tags can be added to any code', () => {
    expect(md).not.toMatch(/add to any code/i);
    expect(md).not.toMatch(/folders and tags[^.]*available on every plan/i);
    expect(md).toContain('/help/getting-started/bulk-create-from-csv/');
    expect(md).toContain('`tags` column');
  });

  it('states the tag limits the API enforces', () => {
    expect(md).toContain(`up to ${MAX_TAGS} tags, each up to 32 characters`);
    expect(TagsSchema.safeParse(Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`)).success).toBe(true);
    expect(TagsSchema.safeParse(Array.from({ length: MAX_TAGS + 1 }, (_, i) => `t${i}`)).success).toBe(false);
    expect(TagsSchema.safeParse(['a'.repeat(32)]).success).toBe(true);
    expect(TagsSchema.safeParse(['a'.repeat(33)]).success).toBe(false);
  });

  it('plans-and-limits shows tags only on plans that include bulk create', () => {
    const tableLines = article('billing/plans-and-limits')
      .split('\n')
      .filter((l) => l.startsWith('|'));
    const tagRows = tableLines.filter((l) => /\btags\b/i.test(l) && !/UTM/.test(l));
    expect(tagRows).toHaveLength(1);
    const cells = tagRows[0]
      .slice(1, -1)
      .split('|')
      .map((c) => c.trim());
    expect(cells[0]).toMatch(/bulk create/i);
    expect(cells.slice(1)).toEqual(PLAN_IDS.map((id) => (PLANS[id].features.bulk ? 'Yes' : 'No')));
  });

  it('change-destination does not list tags as editable on a code', () => {
    expect(article('dynamic/change-destination')).not.toMatch(/name, folder and tags/);
  });

  it('the features page gates tags behind bulk create, not folders', () => {
    const src = read('src/pages/features.astro');
    expect(src).not.toMatch(/Folders, tags/);
    expect(src).toMatch(/title: 'Folders and search', body: '[^']*', feature: 'folders'/);
    expect(src).toMatch(/title: 'Tags',\s*body: `[^`]*`,\s*feature: 'bulk'/);
  });
});

describe('SC-5: deleting a code does not free storage until it is deleted for good', () => {
  it('plans-and-limits explains the trash', () => {
    const md = article('billing/plans-and-limits');
    expect(md).not.toMatch(/deleting a code[^.]*frees its files right away/i);
    expect(md).toContain('**Delete forever**');
    expect(md).toContain(`after ${TRASH_RETENTION_DAYS} days`);
    expect(md).toMatch(/Deleting a template or removing the brand-kit logo frees its files right away/);
  });

  it('files-and-media points to Delete forever too', () => {
    expect(article('landing-pages/files-and-media')).toContain('**Delete forever**');
  });

  it('Delete forever is a real label in the code list', () => {
    expect(read('src/app/components/codes/CodeItems.tsx')).toContain("label: 'Delete forever'");
  });
});

describe('SC-6: custom-domain article matches the Domains page', () => {
  const md = article('dynamic/custom-domain');
  const page = read('src/app/pages/domains/DomainsPage.tsx');

  it('uses the status labels the page shows', () => {
    for (const label of ['Waiting for DNS', 'Active', 'Not working'])
      expect(page).toContain(`label: '${label}'`);
    expect(md).toContain('the status **Waiting for DNS**');
    expect(md).toContain('When the status shows **Active**');
    const statuses = tableRows(md, 'Status').map((r) => r[0]);
    expect(statuses).toEqual(['Waiting for DNS', 'Not working']);
    expect(md).not.toMatch(/\bPending\b|\bFailed\b/);
  });

  it('uses the button and heading labels the page shows', () => {
    for (const label of ['Add domain', 'Check status', 'Delete']) {
      expect(page).toMatch(new RegExp(`>\\s*${label}\\s*<`));
      expect(md).toContain(`**${label}**`);
    }
    expect(page).toContain('DNS records to add');
    expect(md).toContain('**DNS records to add**');
    expect(md).not.toContain('**Verify**');
  });

  it('asks for every listed record, not only the CNAME', () => {
    expect(md).toMatch(/add every record in the table/);
    expect(md).toContain('**TXT**');
  });
});

describe('SC-7: other UI labels and data', () => {
  it('export-or-delete-data names the Privacy & data tab and its button', () => {
    const settings = read('src/app/pages/settings/SettingsPage.tsx');
    expect(settings).toContain("privacy: 'Privacy & data'");
    expect(settings).toMatch(/>\s*Download your data\s*</);
    expect(settings).toMatch(/>\s*Download my data\s*</);
    const md = article('account/export-or-delete-data');
    expect(md).not.toContain('Data export');
    expect(md).toContain('1. Open **Settings** and go to **Privacy & data**.');
    expect(md).toContain('select **Download my data**');
  });

  it('upgrade-downgrade quotes the real plan buttons', () => {
    const now = Date.UTC(2026, 8, 26);
    const advancedMonthly: PlanInfo = getEffectivePlan(
      {},
      [
        {
          plan: 'advanced',
          interval: 'month',
          status: 'active',
          currentPeriodEnd: now + 30 * 86_400_000,
          cancelAtPeriodEnd: false,
        },
      ],
      now,
    );
    const labels = [
      planCtaLabel(advancedMonthly, 'professional', 'month'),
      planCtaLabel(advancedMonthly, 'starter', 'month'),
      planCtaLabel(advancedMonthly, 'advanced', 'year'),
    ];
    expect(labels).toEqual(['Upgrade to Professional', 'Switch to Starter', 'Switch to yearly']);
    const md = article('billing/upgrade-downgrade');
    for (const l of labels) expect(md).toContain(`**${l}**`);
    expect(md).not.toMatch(/in the portal\*\*/);
  });

  it('create-your-first-code lists the checklist steps the app shows, in order', () => {
    const PHRASE: Record<string, string> = {
      create: 'create a code',
      download: 'download it',
      scan: 'test a scan',
      invite: 'invite a teammate',
      brand: 'set your brand kit',
    };
    const me = {
      role: 'owner',
      org: { id: 'o1', name: 'Acme', brandDesign: null, onboarding: {}, createdAt: 0 },
      usage: { dynamicCodes: 0, staticCodes: 0, scansThisMonth: 0, seats: 1, domains: 0, storageBytes: 0 },
    } as unknown as Pick<Me, 'org' | 'usage' | 'role'>;
    const ids = onboardingProgress(me).steps.map((s) => s.id);
    for (const id of ids) expect(PHRASE[id], `help phrase for checklist step "${id}"`).toBeDefined();
    const md = article('getting-started/create-your-first-code');
    expect(md).toContain(`walks you through the first steps: ${andList(ids.map((id) => PHRASE[id]))}.`);
    expect(md).not.toMatch(/customise its design/);
  });

  it('export-csv lists the CSV columns in the order the export writes them', () => {
    const columns = tableRows(article('analytics/export-csv'), 'Column').map((r) => r[0]);
    expect(columns).toEqual([...ANALYTICS_CSV_COLUMNS]);
  });
});

describe('SC-8: privacy policy on account deletion', () => {
  it('says shared workspaces are handed over, not deleted', () => {
    const src = read('src/pages/legal/privacy.astro');
    expect(src).not.toMatch(/only owner, including/);
    expect(src).toContain('every workspace where you are the only member');
    expect(src).toContain('Workspaces that have other members are not deleted');
    expect(src).toContain('longest-standing admin');
  });

  it('the in-app dialog says the same', () => {
    const settings = read('src/app/pages/settings/SettingsPage.tsx');
    expect(settings).toMatch(/Workspaces where only you are a member are deleted/);
    expect(settings).toMatch(/handed to the longest-standing admin/);
  });
});

describe('SC-9: smart redirects by language and device', () => {
  const md = article('dynamic/smart-redirects');

  it('describes language matching in order of preference', () => {
    expect(md).not.toMatch(/first language in the phone's settings/);
    expect(md).toMatch(/in its order of preference and use the first one that has a rule/);
  });

  it('warns that most iPads get the Computer page, which is what the scan parser does', () => {
    const ipadDesktop =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
    const ipadMobile =
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    const iphone =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
    expect(parseUserAgent(ipadDesktop)).toMatchObject({ os: 'macOS', device: 'desktop' });
    expect(parseUserAgent(ipadMobile).os).toBe('iOS');
    expect(parseUserAgent(iphone).os).toBe('iOS');

    expect(md).toMatch(/Most iPads identify themselves as computers/);
    expect(md).toContain('**Computer**');
    expect(md).not.toMatch(/\| iPhone and iPad: App Store page \|/);
  });
});

// Product rules of 2026-09-27 (hardened after the review of 2026-09-28): an ended plan switches everything off (the
// expired page, except codes a member paused, which keep the paused page; files no longer served through our links;
// dashboard locked), the data is kept until the end of the UTC day on which DATA_RETENTION_AFTER_EXPIRY_DAYS run out
// and deleted by the first daily run after it; owners and admins can download the account export meanwhile. Link
// types are dynamic-only and static remains for WiFi (always) and vCard / event / text (optional). Static codes can't
// be switched off by anyone.
describe('SC-10: plan end, data retention and static-only types', () => {
  const D = DATA_RETENTION_AFTER_EXPIRY_DAYS;
  const planEnds = article('billing/when-your-plan-ends');
  const articles = allArticles();
  const app = appSource();

  const label = (id: QrTypeId) => QR_TYPES[id].label;
  const typesWith = (test: (modes: readonly string[]) => boolean) =>
    QR_TYPE_IDS.filter((t) => test(QR_TYPES[t].modes)).map(label);
  const DYNAMIC_ONLY = typesWith((m) => m.length === 1 && m[0] === 'dynamic');
  const STATIC_ONLY = typesWith((m) => m.length === 1 && m[0] === 'static');
  const EITHER = typesWith((m) => m.length === 2);

  it('words the retention period the way the shared constant reads', () => {
    expect(RETENTION_LABEL).toBe('1 year');
    expect(RETENTION_MONTHS).toBe(12);
    expect(planEnds).toContain(`kept for ${RETENTION_LABEL} (${D} days) after your plan ended`);
    for (const id of [
      'getting-started/free-trial',
      'getting-started/static-vs-dynamic',
      'billing/cancel-subscription',
      'billing/upgrade-downgrade',
      'billing/plans-and-limits',
      'billing/invoices-and-vat',
      'account/export-or-delete-data',
    ]) {
      expect(article(id), id).toContain(RETENTION_LABEL);
      expect(article(id), id).toContain('/help/billing/when-your-plan-ends/');
    }
  });

  it('when-your-plan-ends has the timeline the daily cron follows', () => {
    const rows = tableRows(planEnds, 'Day');
    expect(rows.map((r) => r[0])).toEqual([
      'Day 0',
      `Day ${D - DATA_DELETION_WARNING_DAYS}`,
      `Day ${D - DATA_DELETION_FINAL_WARNING_DAYS}`,
      `Day ${D}`,
      `After day ${D}`,
    ]);
    expect(rows[0][1]).toContain("We email the workspace's owner and admins.");
    expect(rows[1][1]).toContain(`your data will be deleted in ${DATA_DELETION_WARNING_DAYS} days`);
    expect(rows[2][1]).toContain(`${DATA_DELETION_FINAL_WARNING_DAYS} days left`);
    expect(rows[3][1]).toBe("The last day we keep your data. It's kept until the end of this day (UTC).");
    expect(rows[4][1]).toContain('Our daily clean-up runs at 09:00 UTC. At its first run after that day,');
    expect(rows[4][1]).toContain(
      "we delete the workspace and everything in it, and the accounts of members who aren't in any other workspace.",
    );
    // the emails of the timeline: "plan ended", then "deleted in 30 days" / "in 7 days" (subjects in the worker)
    const emails = read('../worker/src/emails/expiry.ts');
    expect(emails).toContain('const subject = `Your ${BRAND.name} plan has ended`;');
    expect(emails).toContain('const subject = `Your ${BRAND.name} workspace will be deleted in ${days}`;');
    // the plan-ended emails go to owners and admins (see the worker's email module)
    expect(emails).toMatch(/owners and admins/);
    // the wipe also erases people who were only in that workspace (with their support messages)
    const expiry = read('../worker/src/lib/expiry.ts');
    expect(expiry).toMatch(/people who were only in that workspace/);
    expect(expiry).toContain('ticketsOfUser(');
    expect(planEnds).toContain('your account and your support messages are deleted with it');
    expect(planEnds).toContain(
      'everything comes back within about a minute, as you left it: the same codes with the same short links',
    );
    expect(planEnds).toContain(
      'Once the workspace is deleted, the short links of its dynamic codes stop working',
    );
  });

  it('when-your-plan-ends states the dates the way the retention rule and the emails work (WIPE-04)', () => {
    // Day D is the last day kept: the UTC day on which the retention runs out, D UTC days after the day the plan ended
    // (the same for every time of day), and the data is kept until the end of it.
    for (const ended of [
      Date.UTC(2026, 9, 3, 0, 0),
      Date.UTC(2026, 9, 3, 5, 0),
      Date.UTC(2026, 9, 3, 23, 59),
    ]) {
      expect((dataKeptUntilDay(ended) - startOfUtcDay(ended)) / DAY_MS).toBe(D);
      const plan = getEffectivePlan({ expiredAt: ended, expiredAtExact: true }, [], ended + 10 * DAY_MS);
      expect(plan.dataKeptUntil).toBe(dataKeptUntilDay(ended));
    }
    expect(planEnds).toContain('Days are counted in UTC, from the day your plan ended (day 0).');
    expect(planEnds).toContain("It's kept until the end of this day (UTC).");
    expect(planEnds).toContain('Choose a plan before the end of the last day we keep your data');
    expect(planEnds).toContain('show the last day we keep your data, and how many days are left');
    // the emails say the same ("kept until the end of <date> (UTC). Renew before then")
    const emails = read('../worker/src/emails/expiry.ts');
    expect(emails).toContain(
      'Your data is kept until the end of ${formatEmailDate(keptUntil)} (UTC). Renew before then to keep everything.',
    );
    // the cron runs once a day at 09:00 UTC, and the wipe only takes workspaces whose last day kept is over (UTC) and
    // whose final warning was delivered; a late final warning still promises DATA_DELETION_FINAL_WARNING_DAYS full days
    expect(read('../worker/wrangler.jsonc')).toContain('"triggers": { "crons": ["0 9 * * *"] }');
    const expiry = read('../worker/src/lib/expiry.ts');
    expect(expiry).toContain("`${retentionOverSql('?')} AND o.expiry_notice >= ${EXPIRY_NOTICE.FINAL}");
    expect(expiry).toContain('AND o.final_notice_sent_at IS NOT NULL AND o.final_notice_sent_at <= ?');
    expect(expiry).toContain(
      'Math.max(lastDay, startOfUtcDay(now) + DATA_DELETION_FINAL_WARNING_DAYS * DAY)',
    );
    expect(planEnds).toContain(
      `If the last reminder goes out late, we keep your data longer, so you always get at least ${DATA_DELETION_FINAL_WARNING_DAYS} full days after it.`,
    );
    expect(planEnds).toContain('We never delete the workspace before the last reminder has been sent.');
    // deleted codes' short links are retired for good, never given to another code (LOCK-2)
    const slug = read('../worker/src/lib/slug.ts');
    expect(slug).toContain('UNION ALL SELECT NULL AS id FROM retired_slugs WHERE slug = ?1');
    expect(read('../worker/src/lib/orgs.ts')).toContain(
      'INSERT OR IGNORE INTO retired_slugs (slug, retired_at)',
    );
    expect(planEnds).toContain('We retire them and never give them to anyone else');
    expect(article('dynamic/pause-and-reactivate')).toContain(
      'its short link stops working permanently and is never given to another code.',
    );
    expect(article('account/export-or-delete-data')).toContain(
      'Their short links are never given to anyone else.',
    );
    // no "renew by <date>" or "deleted on day D" wording left anywhere
    for (const [id, md] of articles) {
      expect(md, id).not.toMatch(/renew by/i);
      expect(md, id).not.toMatch(/\| Day \d+ \| We delete/);
      expect(md, id).not.toMatch(/date your data will be deleted/);
    }
  });

  it('when-your-plan-ends describes the scan page the worker serves', () => {
    const pages = read('../worker/src/scan/pages.ts');
    expect(pages).toContain("heading: 'This QR code has expired'");
    expect(pages).toContain('>Renew plan</a>');
    expect(planEnds).toContain('a page saying "This QR code has expired"');
    expect(planEnds).toContain('a **Renew plan** button');
    // Every dynamic code shows the expired page EXCEPT codes a member paused: they keep the paused page (503), also
    // once the plan has ended, and stay paused after renewal. Codes past their own expiry date or scan limit stay
    // expired after renewal too (those gates come after the plan gate). (Read as text: importing worker modules would
    // pull Cloudflare-only types into the web typecheck.)
    expect(pages).toContain("heading: 'This QR code is paused'");
    expect(pages).toMatch(/'paused-owner': \{[^}]*status: 503,/);
    expect(pages).toMatch(/'expired-plan': \{[^}]*status: 410,/);
    const scan = read('../worker/src/routes/scan.ts');
    const planGate = scan.indexOf("if (plan.plan === 'none') {");
    expect(planGate).toBeGreaterThan(-1);
    const planGateKind = scan.indexOf(
      "const kind: StatusKind = code.status === 'paused' ? 'paused-owner' : 'expired-plan';",
      planGate,
    );
    expect(planGateKind).toBeGreaterThan(planGate);
    expect(scan.indexOf('statusResponse(r, kind', planGateKind)).toBeGreaterThan(planGateKind);
    expect(scan.indexOf('evaluateBlock(code, plan', planGate)).toBeGreaterThan(planGateKind);
    const gates = read('../worker/src/scan/resolve.ts');
    const pausedGate = gates.indexOf(
      "if (code.status === 'paused') return { kind: 'paused', reason: 'owner' };",
    );
    const noneGate = gates.indexOf("if (plan.plan === 'none') return { kind: 'expired', reason: 'plan' };");
    const dateGate = gates.indexOf("return { kind: 'expired', reason: 'date' };");
    const limitGate = gates.indexOf("return { kind: 'expired', reason: 'limit' };");
    expect(pausedGate).toBeGreaterThan(-1);
    expect(noneGate).toBeGreaterThan(pausedGate);
    expect(dateGate).toBeGreaterThan(noneGate);
    expect(limitGate).toBeGreaterThan(dateGate);

    expect(planEnds).toContain(
      'Codes that you or a teammate paused are the exception: they keep showing the paused page.',
    );
    expect(planEnds).toContain(
      'codes you paused stay paused until you select **Activate**, and codes past their own expiry date or scan limit stay expired.',
    );
    expect(read('src/app/components/codes/CodeItems.tsx')).toContain("label: 'Activate'");
    const pause = article('dynamic/pause-and-reactivate');
    expect(pause).toContain('If your trial or plan ends, codes you paused keep showing the paused page.');
    expect(pause).toContain(
      'Every other dynamic code shows a page saying it has expired until you choose a plan.',
    );
    expect(pause).toContain('paused codes stay paused until you select **Activate**');
    expect(article('dynamic/expiry-and-scan-limit')).toContain(
      "Choosing a plan doesn't reopen a code whose own date or scan limit has passed.",
    );
    // the old claims (paused codes show the expired page; any plan switches ALL codes back on) are gone
    for (const [id, md] of articles) {
      expect(md, id).not.toMatch(/including codes you paused/i);
      expect(md, id).not.toMatch(/switches all your codes back on/i);
      expect(md, id).not.toMatch(/every dynamic code shows a page saying it has expired until/i);
    }
  });

  it('when-your-plan-ends names the lock screen and the pages that stay open', () => {
    expect(PLAN_ENDED_TITLE).toBe('Your plan has ended');
    expect(planEnds).toContain(`you see **${PLAN_ENDED_TITLE}**`);
    expect(planEnds).toContain(
      '**Billing**, **Help & support**, and the **Profile** and **Privacy & data** tabs in **Settings** stay open.',
    );
    // those pages really are open, and the ones the article calls locked really are locked
    for (const path of ['/billing', '/support', '/settings'])
      expect(isPathOpenWhenPlanEnded(path, false)).toBe(true);
    for (const path of ['/', '/analytics', '/bulk', '/team', '/domains', '/codes/new']) {
      expect(isPathOpenWhenPlanEnded(path, false), path).toBe(false);
    }
    expect([...SETTINGS_TABS_OPEN_WHEN_PLAN_ENDED].sort()).toEqual(['privacy', 'profile']);
    const shell = read('src/app/shell/AppShell.tsx');
    expect(shell).toContain("{ to: '/billing', label: 'Billing'");
    expect(shell).toContain("{ to: '/support', label: 'Help & support'");
    const settings = read('src/app/pages/settings/SettingsPage.tsx');
    expect(settings).toContain("profile: 'Profile'");
    expect(settings).toContain("privacy: 'Privacy & data'");
    // the API behind them: billing, export and support keep working, codes / analytics / team changes don't
    for (const [method, path] of [
      ['GET', '/api/billing'],
      ['POST', '/api/billing/checkout'],
      ['GET', '/api/me/export'],
      ['DELETE', '/api/me'],
      ['POST', '/api/support/tickets'],
    ]) {
      expect(isAllowedWhenExpired(method, path), `${method} ${path}`).toBe(true);
    }
    for (const [method, path] of [
      ['GET', '/api/codes'],
      ['GET', '/api/analytics'],
      ['POST', '/api/codes/bulk'],
      ['POST', '/api/team/invites'],
      ['GET', '/api/domains'],
    ]) {
      expect(isAllowedWhenExpired(method, path), `${method} ${path}`).toBe(false);
    }
  });

  it('quotes the dashboard buttons of the lock screen and the billing page', () => {
    const screen = read('src/app/shell/PlanEndedScreen.tsx');
    for (const l of ['Choose a plan', 'Download my data', 'Leave this workspace'])
      expect(screen).toMatch(new RegExp(`>\\s*${l}\\s*<`));
    // the lock screen and Billing both show the workspace's retention date with a countdown (the wording of that date,
    // "kept until the end of <day> (UTC)", is the dashboard's; the article only says what they show)
    const billing = read('src/app/pages/billing/BillingPage.tsx');
    for (const [name, src] of [
      ['PlanEndedScreen', screen],
      ['BillingPage', billing],
    ]) {
      expect(src, name).toMatch(/keptUntil|deletesAt/);
      expect(src, name).toMatch(/countdown/i);
    }
    expect(planEnds).toContain('Select **Choose a plan**.');
    expect(planEnds).toContain('select **Download my data** on the **Your plan has ended** screen');
    expect(planEnds).toContain(
      'The **Your plan has ended** screen and the **Billing** page show the last day we keep your data, and how many days are left.',
    );
    expect(planEnds).toContain('Anyone except the owner can also leave the workspace');
    for (const l of ['Your plan has ended', 'Choose a plan', 'Download my data']) expect(app).toContain(l);
    for (const id of [
      'getting-started/free-trial',
      'billing/cancel-subscription',
      'billing/upgrade-downgrade',
    ]) {
      expect(article(id), id).toContain(`**${PLAN_ENDED_TITLE}**`);
    }
  });

  it('export-or-delete-data: both keep working after a plan ended, and the export is described honestly', () => {
    expect(isAllowedWhenExpired('GET', '/api/me/export')).toBe(true);
    expect(isAllowedWhenExpired('GET', '/api/me/deletion-preview')).toBe(true);
    expect(isAllowedWhenExpired('DELETE', '/api/me')).toBe(true);
    const md = article('account/export-or-delete-data');
    expect(md).toContain('Both work even after your plan has ended');
    // GET /me/export (routes/me.ts buildAccountExport): everyone gets their profile, memberships and support tickets;
    // every workspace where they are owner OR admin comes with its data, never the uploaded files themselves.
    const me = read('../worker/src/routes/me.ts');
    expect(me).toContain("const managed = memberships.filter((x) => hasRole(x.role, 'admin'));");
    expect(me).not.toContain("x.role === 'owner')");
    const shape = me.slice(
      me.indexOf('export interface AccountExport {'),
      me.indexOf('/** R2 keys of the uploaded files'),
    );
    for (const field of ['user', 'memberships', 'workspaces', 'tickets'])
      expect(shape, field).toMatch(new RegExp(`\\n  ${field}: `));
    const workspace = shape.slice(shape.indexOf('workspaces: {'), shape.indexOf('\n  tickets: '));
    const WORDS: Record<string, string> = {
      codes: 'codes',
      folders: 'folders',
      templates: 'templates',
      domains: 'domains',
      feedback: 'feedback responses',
      scansDaily: 'daily scan totals',
      members: 'members',
      invites: 'invites',
      subscriptions: 'subscriptions',
    };
    for (const [field, words] of Object.entries(WORDS)) {
      expect(workspace, field).toMatch(new RegExp(`\\n    ${field}: `));
      expect(md, field).toContain(words);
    }
    expect(workspace).toContain('fileKeys: string[]');
    expect(workspace).toContain('(files are not included)');
    expect(md).toContain(
      `**Workspace data:** for every workspace where you're an owner or admin, its ${EXPORT_CONTENTS_TEXT}, plus its members, invites and subscriptions. Editors and viewers don't get this part.`,
    );
    expect(md).toContain(
      '**Your own data:** your profile, the workspaces you belong to with your role in each, and your support messages. Everyone gets this.',
    );
    expect(md).toContain("Uploaded files aren't included, but each code lists the files it uses");
    expect(md).toContain("Detailed scan records aren't included either");
    expect(md).toContain(
      "If a workspace's plan has ended, its owners and admins can still download all of this until the workspace is deleted",
    );
    // the expiry emails describe the same download to the same people
    const emails = read('../worker/src/emails/expiry.ts');
    expect(emails).toContain("'Want a copy? Owners and admins can download one under '");
    expect(emails).toContain(`this workspace's ${EXPORT_CONTENTS_TEXT}. Uploaded files aren't included`);
    expect(planEnds).toContain(
      `They get a JSON file with the workspace's ${EXPORT_CONTENTS_TEXT}, plus its members, invites and subscriptions.`,
    );
    expect(planEnds).toContain(
      'Editors and viewers can download a file too, but it only has their own profile, memberships and support messages.',
    );
  });

  it('every article that offers the data download says what it holds and who gets it (TRUTH-03)', () => {
    const OFFERS =
      /download (?:your|a copy of (?:your|its)) data|\*\*Download my data\*\*|data export and support|can still download the workspace's/i;
    const offering = [...articles].filter(([, md]) => OFFERS.test(md)).map(([id]) => id);
    expect(offering.sort()).toEqual(
      [
        'account/export-or-delete-data',
        'billing/cancel-subscription',
        'billing/plans-and-limits',
        'billing/when-your-plan-ends',
        'getting-started/free-trial',
        'landing-pages/files-and-media',
      ].sort(),
    );
    for (const id of offering) {
      const md = article(id);
      expect(md, id).toContain(EXPORT_CONTENTS_TEXT);
      expect(md, id).toMatch(/\bowners? (?:and|or) admins?\b/i);
      expect(md, id).toMatch(/uploaded files aren't included/i);
    }
    // the old, wrong description (owners only, "detailed scan statistics") is gone everywhere
    for (const [id, md] of articles) {
      expect(md, id).not.toMatch(/every workspace you own/i);
      expect(md, id).not.toMatch(/detailed scan statistics/i);
    }
  });

  it('says uploaded files are no longer served through our links, not that every copy is gone (TRUTH-12)', () => {
    // the files route answers 410 for a workspace whose plan has ended
    expect(read('../worker/src/routes/files.ts')).toContain(
      'Files of a workspace whose plan has ended → 410',
    );
    const OLD =
      /go(?:es)? offline|are offline|stop being (?:served|available)|(?:files|they) are no longer available/i;
    let checked = 0;
    for (const [id, md] of articles) {
      expect(md, id).not.toMatch(OLD);
      if (!/no longer served/.test(md)) continue;
      checked++;
      expect(md, id).toContain(`no longer served through ${BRAND.name} links`);
      expect(md, id).toMatch(/already downloaded[^.]* cached[^.]* may remain/);
    }
    expect(checked).toBeGreaterThanOrEqual(5);
    for (const page of ['terms', 'privacy']) {
      const src = flat(read(`src/pages/legal/${page}.astro`));
      expect(src, page).toContain('no longer served through {name} links');
      expect(src, page).toContain('copies that were already downloaded or cached may remain');
      expect(src, page).not.toMatch(OLD);
      expect(src, page).not.toMatch(/files uploaded to the workspace are no longer served;/);
    }
  });

  it('no article still describes the old plan-end rule', () => {
    const OLD = [
      /paused page until/i,
      /"paused" page until/i,
      /similar paused page/i,
      /dynamic codes are paused/i,
      /dynamic codes show a page saying the code is paused/i,
      /analytics stay readable/i,
      /see your codes and read your analytics/i,
      /never break/i,
      /works? forever/i,
      /working forever/i,
      // superseded by the review of 2026-09-28
      /including codes you paused/i,
      /switches all your codes back on/i,
      /files? go(?:es)? offline/i,
      /every workspace you own/i,
      /renew by/i,
      /exact date your data will be deleted/i,
    ];
    for (const [id, md] of articles) for (const re of OLD) expect(md, `${id} ${re}`).not.toMatch(re);
    // "Nothing is deleted." is still right for a code's own expiry date, but not for an ended plan
    for (const id of [
      'billing/when-your-plan-ends',
      'billing/cancel-subscription',
      'billing/invoices-and-vat',
      'getting-started/free-trial',
      'getting-started/static-vs-dynamic',
      'dynamic/pause-and-reactivate',
    ]) {
      expect(article(id), id).not.toMatch(/Nothing is deleted\./);
    }
  });

  it('static-vs-dynamic lists exactly the modes QR_TYPES allows', () => {
    const rows = tableRows(article('getting-started/static-vs-dynamic'), 'Mode');
    expect(rows.map((r) => r[0])).toEqual(['Dynamic only', 'Static or dynamic', 'Static only']);
    const cell = (mode: string) => rows.find((r) => r[0] === mode)![1].split(', ');
    expect(cell('Dynamic only')).toEqual(DYNAMIC_ONLY);
    expect(cell('Static or dynamic')).toEqual(EITHER);
    expect(cell('Static only')).toEqual(STATIC_ONLY);
    expect(app).toContain('Make a dynamic copy');
    expect(article('getting-started/static-vs-dynamic')).toContain('select **Make a dynamic copy**');
  });

  it('link types are dynamic-only, and every article says so', () => {
    expect([...LINK_TYPES]).toEqual([...LEGACY_STATIC_TYPE_IDS]);
    for (const t of LINK_TYPES) expect(QR_TYPES[t].modes).toEqual(['dynamic']);

    const first = article('getting-started/create-your-first-code');
    expect(first).toContain(`For ${andList(EITHER)} codes, also choose dynamic or static.`);
    expect(first).toContain(
      `${andList(STATIC_ONLY)} codes are always static, and all the rest are always dynamic.`,
    );

    const mode = tableRows(article('getting-started/bulk-create-from-csv'), 'Column').find(
      (r) => r[0] === 'mode',
    )![1];
    expect(mode).toContain(`${andList(STATIC_ONLY)} codes must be \`static\`.`);
    expect(mode).toContain(`${andList(EITHER)} codes can be either.`);
    expect(mode).toContain('Every other type must be `dynamic`.');

    const others = LINK_TYPES.filter((t) => t !== 'url').map(label);
    expect(article('dynamic/change-destination')).toContain(
      `${orList(others)} code. These types are always dynamic.`,
    );

    // "<Type> codes are always static|dynamic" / "<Type> codes can be static or dynamic", anywhere in the help center
    const byLabel = new Map(QR_TYPE_IDS.map((t) => [label(t).toLowerCase(), t]));
    let checked = 0;
    for (const [id, md] of articles) {
      for (const m of md.matchAll(
        /\b([A-Z][A-Za-z]*(?: [a-z]+)?) codes (are always (static|dynamic)|can be static or dynamic)\b/g,
      )) {
        const type = byLabel.get(m[1].toLowerCase());
        if (!type) continue;
        checked++;
        const expected = m[3] ? [m[3]] : ['static', 'dynamic'];
        expect([...QR_TYPES[type].modes].sort(), `${id}: "${m[0]}"`).toEqual(expected.sort());
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  });

  it('the WiFi, vCard and event articles match the modes and the form', () => {
    expect(QR_TYPES.wifi.modes).toEqual(['static']);
    const wifi = article('getting-started/share-your-wifi');
    expect(wifi).toContain('## WiFi codes are always static');
    expect(wifi).toContain("Nobody can switch it off or change it once it's printed, not you and not us.");
    const form = read('src/app/components/content/forms/basic.tsx');
    for (const l of ['Network name (SSID)', 'Security', 'Password', 'Hidden network']) {
      expect(form).toContain(`label="${l}"`);
      expect(wifi).toContain(`**${l}**`);
    }
    expect(form).toContain("nopass: 'No password'");
    const columns = BULK_TYPE_SPECS.wifi.columns.map((c) => c.column);
    expect(wifi).toContain(`with ${andList(columns.map((c) => `\`${c}\``))} columns`);
    const bulkPlans = PLAN_IDS.filter((id) => PLANS[id].features.bulk).map((id) => PLANS[id].name);
    expect(wifi).toContain(`columns, on ${andList(bulkPlans)}.`);

    expect(QR_TYPES.vcard.modes).toEqual(['static', 'dynamic']);
    const vcard = article('landing-pages/vcard');
    expect(vcard).toContain('| If your plan ends | Keeps working |');
    expect(vcard).toContain('| Can be switched off | No, not by anyone |');

    expect(QR_TYPES.event.modes).toEqual(['static', 'dynamic']);
    const events = article('landing-pages/coupon-event-feedback');
    expect(events).toContain(
      "It keeps working without a plan, but it can't be changed or switched off after printing",
    );
    expect(events).toContain('## When your plan ends');
  });

  it('the other articles use the same static types and plan-end wording', () => {
    for (const id of ['getting-started/free-trial', 'billing/cancel-subscription']) {
      expect(article(id), id).toContain(`Static ${STATIC_TYPES_TEXT} codes keep working`);
    }
    expect(article('billing/plans-and-limits')).toContain(`Static codes are for ${STATIC_TYPES_TEXT} codes.`);
    expect(article('billing/plans-and-limits')).toContain('## When a plan ends');
    const scan = article('billing/scan-limits');
    expect(scan).toContain('## Not the same as your plan ending');
    expect(scan).toContain('The monthly scan limit never switches your codes off, but an ended plan does.');
    expect(article('dynamic/custom-domain')).toContain('## If your plan ends');
    expect(article('designing/my-code-wont-scan')).toContain("or your workspace's plan has ended");
  });

  it('the legal pages state the same retention and the static-code rule (lawyer note kept)', () => {
    const period = `${RETENTION_MONTHS} months (${D} days)`;
    for (const page of ['privacy', 'terms', 'dpa'])
      expect(read(`src/pages/legal/${page}.astro`), page).toContain(period);
    const privacy = read('src/pages/legal/privacy.astro');
    expect(privacy).not.toContain('stays readable');
    expect(privacy).not.toContain('INACTIVE ACCOUNT RETENTION POLICY');
    expect(privacy).toContain('[BACKUP RETENTION PERIOD]');
    expect(privacy).toContain("We email the workspace's owner and admins before that period runs out.");
    expect(privacy).toContain('together with the accounts of its members who do not belong to');
    // DELETE /me erases the person's support tickets too
    expect(read('../worker/src/routes/me.ts')).toContain('ticketsOfUser(db, user)');
    expect(privacy).toContain('we delete your user profile, your support requests and every workspace');
    expect(article('account/export-or-delete-data')).toContain(
      'your profile and your support messages are deleted',
    );
    const terms = read('src/pages/legal/terms.astro');
    expect(terms).not.toMatch(/"paused" page/);
    expect(terms).not.toMatch(/never switch off/i);
    expect(terms).toContain('<h2 id="plan-ends">');
    expect(terms).toContain('<h2 id="static-codes">');
    expect(terms).toContain('nobody can switch it off, change it or count its scans');
    expect(terms).toContain('together with the accounts of members who belong to no other workspace');
    const dpa = read('src/pages/legal/dpa.astro');
    expect(dpa).toContain('deletes the workspace and its Customer Personal Data automatically');
    expect(read('src/pages/legal/acceptable-use.astro')).toContain('only possible for dynamic codes');
    expect(read('src/layouts/LegalLayout.astro')).toContain('must be reviewed by a qualified lawyer');
  });

  it('the legal pages promise only the export that exists during the retention period (TRUTH-10)', () => {
    // GET /api/me/export keeps working while the workspace is locked; the analytics CSV (raw scans) does not
    expect(isAllowedWhenExpired('GET', '/api/me/export')).toBe(true);
    expect(isAllowedWhenExpired('GET', '/api/analytics/export.csv')).toBe(false);
    expect(read('../worker/src/routes/me.ts')).toContain(
      "memberships.filter((x) => hasRole(x.role, 'admin'))",
    );

    const dpa = flat(read('src/pages/legal/dpa.astro'));
    expect(dpa).not.toContain('The Customer can export its data and delete its account at any time');
    expect(dpa).not.toContain('so the Customer can renew or export it');
    expect(dpa).toContain(
      "The workspace's owners and admins can also download an account export at any time until the workspace is deleted, including after its plan has ended.",
    );
    expect(dpa).toContain(
      "The account export contains the workspace's codes, folders, templates, domains, members, invites, subscriptions, feedback responses and daily scan totals; it does not contain raw scan records or uploaded files.",
    );
    expect(dpa).toContain('Raw scan records and uploaded files can then only be exported after renewing.');
    expect(dpa).toContain('until the end of the last day of that period (UTC)');

    const terms = flat(read('src/pages/legal/terms.astro'));
    expect(terms).not.toContain('Export anything you need before then.');
    expect(terms).toContain(
      `During those ${RETENTION_MONTHS} months, the workspace's owners and admins can download an export of its ${EXPORT_CONTENTS_TEXT}`,
    );
    expect(terms).toContain(
      'Raw scan records (through the CSV export, on plans that include it) and uploaded files can only be downloaded while the workspace has an active plan',
    );
    expect(terms).toContain('until the end of the last day of that period (UTC)');
    expect(terms).toContain(
      'except codes that were paused or have passed their own expiry date or scan limit, which stay off.',
    );
    expect(terms).toContain('The short links of its codes are retired and never given to anyone else.');

    const privacy = flat(read('src/pages/legal/privacy.astro'));
    expect(privacy).not.toContain('download all your data');
    expect(privacy).toContain('It does not include uploaded files or individual scan records');
    expect(privacy).toContain(
      'for each workspace where you are an owner or admin, its codes, folders, templates, domains, members, invites, subscriptions, feedback responses and daily scan totals.',
    );
    expect(privacy).toContain('until the end of the last day of that period (UTC)');
  });

  it('the QR types page derives its static/dynamic copy from QR_TYPES', () => {
    const src = read('src/pages/qr-types.astro');
    expect(src).not.toMatch(/works forever/);
    expect(src).toContain('For {STATIC_TYPES_TEXT} codes.');
    expect(src).toContain("t.modes.includes('static')");
    expect(src).toContain("t.modes.includes('dynamic')");
  });
});
