/**
 * Pricing view models for the marketing site. Every number and flag is derived from `PLANS` in
 * `@qrforge/shared` — nothing here hard-codes a price or a limit. Which types can be static and how long data is
 * kept after a plan ends come from plan-rules.ts (also derived from the shared package).
 */
import {
  PLAN_IDS,
  PLANS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  YEARLY_DISCOUNT,
  formatLimit,
  formatStorage,
  type BillingInterval,
  type BooleanFeatureKey,
  type PlanDefinition,
  type PlanId,
} from '@qrforge/shared/plans';
import { QR_TYPE_IDS } from '@qrforge/shared/qr-types';
import { BRAND } from '@qrforge/shared/brand';
import {
  EXPORT_CONTENTS_TEXT,
  LINK_TYPES_TEXT,
  RETENTION_LABEL,
  STATIC_TYPES,
  STATIC_TYPES_TEXT,
  joinNames,
  typeNoun,
  upperFirst,
} from './plan-rules';

export { joinNames };

/** `$9.99`; whole amounts drop the cents (`$24`) when `trimWhole` is set. */
export function formatUsd(cents: number, trimWhole = false): string {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: trimWhole && whole ? 0 : 2,
    maximumFractionDigits: trimWhole && whole ? 0 : 2,
  }).format(cents / 100);
}

/** What a year costs when paid monthly minus the yearly price, in cents. */
export function yearlySavingsCents(plan: PlanDefinition): number {
  return plan.prices.month * 12 - plan.prices.year;
}

/** "20%" from YEARLY_DISCOUNT. */
export const YEARLY_DISCOUNT_LABEL = `${Math.round(YEARLY_DISCOUNT * 100)}%`;

export interface IntervalPrice {
  /** Price shown in large type, always per month. */
  perMonth: string;
  /** Small line under the price. */
  billed: string;
  /** Plain number for JSON-LD offers, e.g. "95.88". */
  amount: string;
}

export function intervalPrice(plan: PlanDefinition, interval: BillingInterval): IntervalPrice {
  if (interval === 'month') {
    return {
      perMonth: formatUsd(plan.prices.month),
      billed: 'Billed monthly',
      amount: (plan.prices.month / 100).toFixed(2),
    };
  }
  const savings = yearlySavingsCents(plan);
  return {
    perMonth: formatUsd(plan.prices.yearMonthly),
    billed:
      `Billed ${formatUsd(plan.prices.year)} yearly` +
      (savings > 0 ? ` · you save ${formatUsd(savings, true)}` : ''),
    amount: (plan.prices.year / 100).toFixed(2),
  };
}

/** Cheapest monthly price across plans (hero "See plans from $9.99/mo"). */
export function lowestMonthlyPrice(): string {
  return formatUsd(Math.min(...PLAN_IDS.map((id) => PLANS[id].prices.month)));
}

// ───────────────────────── plan card bullet points ─────────────────────────

const plural = (n: number | null, one: string, many: string) =>
  n === null ? `Unlimited ${many}` : `${formatLimit(n)} ${n === 1 ? one : many}`;

/** Feature bullets, in display order. Only listed on the first plan that gains the feature. */
const FEATURE_BULLETS: { key: BooleanFeatureKey; label: (p: PlanDefinition) => string }[] = [
  { key: 'bulk', label: (p) => `Bulk create, ${formatLimit(p.limits.bulkRows)} per upload` },
  { key: 'passwordExpiry', label: () => 'Password, expiry and scan limits' },
  { key: 'utmPixels', label: () => 'UTM tags and tracking pixels' },
  { key: 'removeBranding', label: () => 'Landing pages without our branding' },
  { key: 'smartRedirects', label: () => 'Geo, device, time and A/B redirects' },
  {
    key: 'customDomain',
    label: (p) =>
      p.limits.customDomains === 1 ? 'Custom short domain' : `${p.limits.customDomains} custom short domains`,
  },
  { key: 'customSlug', label: () => 'Custom short-link endings' },
  { key: 'prioritySupport', label: () => 'Priority support' },
];

/**
 * Bullet list for a plan card: its limits, then what it adds over the plan below it (so cards stay short).
 * Bulk rows are repeated when the limit grows (100 → 500 per upload).
 */
export function planBullets(id: PlanId): string[] {
  const plan = PLANS[id];
  const index = PLAN_IDS.indexOf(id);
  const prev = index > 0 ? PLANS[PLAN_IDS[index - 1]] : null;
  const { limits, features } = plan;

  const items = [
    plural(limits.dynamicCodes, 'dynamic QR code', 'dynamic QR codes'),
    // static is only possible for WiFi, vCard, event and text codes (links are always dynamic)
    `${plural(limits.staticCodes, 'static QR code', 'static QR codes')} (${STATIC_TYPES.map(typeNoun).join(', ')})`,
    limits.scansPerMonth === null ? 'Unlimited scans' : `${formatLimit(limits.scansPerMonth)} scans / month`,
    limits.seats === 1 ? '1 user' : `${plural(limits.seats, 'user', 'users')} with roles`,
    `${formatStorage(limits.storageBytes)} file storage`,
  ];

  if (!prev) {
    items.push(`All ${QR_TYPE_IDS.length} QR types and designs`);
  }
  if (!prev || prev.features.analytics !== features.analytics) {
    items.push(
      features.analytics === 'full'
        ? features.csvExport
          ? 'Full analytics + CSV export'
          : 'Full analytics'
        : `Basic scan analytics (${limits.analyticsDays} days)`,
    );
  }
  for (const bullet of FEATURE_BULLETS) {
    if (!features[bullet.key]) continue;
    const isNew = !prev || !prev.features[bullet.key];
    const bulkGrew = bullet.key === 'bulk' && !!prev && prev.limits.bulkRows !== limits.bulkRows;
    if (isNew || bulkGrew) items.push(bullet.label(plan));
  }
  return items;
}

// ───────────────────────── comparison table ─────────────────────────

/** A cell: true/false render as a tick / dash, strings as text. */
export type CompareValue = string | boolean;

export interface CompareRow {
  label: string;
  /** Optional short explanation shown under the label. */
  hint?: string;
  values: Record<PlanId, CompareValue>;
}

export interface CompareGroup {
  title: string;
  rows: CompareRow[];
}

function row(label: string, get: (p: PlanDefinition) => CompareValue, hint?: string): CompareRow {
  const values = {} as Record<PlanId, CompareValue>;
  for (const id of PLAN_IDS) values[id] = get(PLANS[id]);
  return hint ? { label, hint, values } : { label, values };
}

const limitText = (n: number | null) => formatLimit(n);

/** Full feature comparison for the pricing page. */
export function comparisonGroups(): CompareGroup[] {
  return [
    {
      title: 'QR codes',
      rows: [
        row(
          'Dynamic QR codes',
          (p) => limitText(p.limits.dynamicCodes),
          'Links, landing pages and files you can change after printing',
        ),
        row(
          'Static QR codes',
          (p) => limitText(p.limits.staticCodes),
          `${upperFirst(STATIC_TYPES_TEXT)} codes, stored in the pattern. Links are always dynamic.`,
        ),
        row('Scans per month', (p) =>
          p.limits.scansPerMonth === null ? 'Unlimited' : limitText(p.limits.scansPerMonth),
        ),
        row(
          'File storage',
          (p) => formatStorage(p.limits.storageBytes),
          'Logos, PDFs, images, audio and video for your codes',
        ),
        row(`All ${QR_TYPE_IDS.length} QR types`, () => true),
        row('Pause, restore and trash', () => true),
      ],
    },
    {
      title: 'Design and downloads',
      rows: [
        row('Colors, logos, shapes and frames', () => true),
        row('PNG, SVG, PDF and EPS downloads', () => true),
        row('Folders', (p) => p.features.folders),
        row('Saved designs and brand kit', (p) => p.features.templates),
      ],
    },
    {
      title: 'Dynamic code controls',
      rows: [
        row('Password, expiry date and scan limit', (p) => p.features.passwordExpiry),
        row(
          'Smart redirects',
          (p) => p.features.smartRedirects,
          'By country, device, language, time or A/B split',
        ),
        row('Custom short domain', (p) =>
          p.features.customDomain ? limitText(p.limits.customDomains) : false,
        ),
        row('Custom short-link endings', (p) => p.features.customSlug),
      ],
    },
    {
      title: 'Landing pages',
      rows: [
        row('Hosted pages for menus, vCards, PDFs and more', () => true),
        row('Remove the "Made with" footer', (p) => p.features.removeBranding),
      ],
    },
    {
      title: 'Analytics and tracking',
      rows: [
        row('Scan analytics', (p) =>
          p.features.analytics === 'full'
            ? `Full, up to ${Math.round(p.limits.analyticsDays / 30.5)} months`
            : `Basic, ${p.limits.analyticsDays} days`,
        ),
        row('Cities, operating systems and browsers', (p) => p.features.analytics === 'full'),
        row('CSV export', (p) => p.features.csvExport),
        row('UTM builder and tracking pixels', (p) => p.features.utmPixels),
      ],
    },
    {
      title: 'Teams and scale',
      rows: [
        row('Users', (p) => limitText(p.limits.seats)),
        row('Bulk creation from a spreadsheet', (p) =>
          p.features.bulk && p.limits.bulkRows > 0
            ? `${formatLimit(p.limits.bulkRows)} rows per upload`
            : false,
        ),
      ],
    },
    {
      title: 'Support',
      rows: [
        row('Help center and email support', () => true),
        row('Priority support', (p) => p.features.prioritySupport),
      ],
    },
  ];
}

// ───────────────────────── FAQ ─────────────────────────

export interface FaqItem {
  q: string;
  /** Plain-text paragraphs (also used for FAQPage JSON-LD). */
  a: string[];
}

/**
 * "What happens when my trial or subscription ends?" — on the pricing and home FAQ. Follows the product rule: with
 * no active plan the dynamic codes show an "expired" page (codes a member paused keep their paused page), hosted files
 * are no longer served through our links (copies already downloaded or cached may remain) and the dashboard is
 * locked except billing, data export and support (owners and admins can still download EXPORT_CONTENTS_TEXT, not the
 * files); the data is kept for DATA_RETENTION_AFTER_EXPIRY_DAYS, then deleted, and renewing before that brings the
 * workspace back as it was (paused and expired codes stay off). Static codes never touch our servers, so they keep
 * working.
 */
export function planEndsFaq(): FaqItem {
  return {
    q: 'What happens when my trial or subscription ends?',
    a: [
      `If your trial ends without a plan, or your subscription ends, the workspace stops working: your dynamic codes show an "expired" page instead of opening, files you uploaded are no longer served through ${BRAND.name} links (copies people already downloaded or cached may remain), and the dashboard is locked except for billing, data export and support.`,
      `We keep everything for ${RETENTION_LABEL}. Choose a plan before then and everything comes back as you left it within about a minute, with the same short links, so there is nothing to reprint. Until then, owners and admins can download the workspace's ${EXPORT_CONTENTS_TEXT} as a JSON file. Uploaded files are not included. After ${RETENTION_LABEL}, the workspace and its data are deleted for good, and its short links are never given to anyone else.`,
      `Static ${STATIC_TYPES_TEXT} codes keep working either way, because their content is stored in the printed pattern.`,
    ],
  };
}

/** "What is the difference between static and dynamic codes?" — which types can be which comes from QR_TYPES. */
export function staticVsDynamicFaq(): FaqItem {
  return {
    q: 'What is the difference between static and dynamic codes?',
    a: [
      `A static code stores its content, such as a WiFi login or a contact card, directly in the pattern. It works without our servers, even if your plan ends, but nobody can change it or switch it off after printing, not even us, and scans are not counted. Static is available for ${STATIC_TYPES_TEXT} codes.`,
      `A dynamic code points to a short link that we host. You can change where it goes at any time, see scan analytics, and add rules like expiry dates or passwords. Codes that open a link are always dynamic: ${LINK_TYPES_TEXT}. Dynamic codes work while your workspace has an active plan or trial.`,
    ],
  };
}

/** Pricing FAQ; figures come from the shared plans. */
export function pricingFaq(): FaqItem[] {
  const starter = PLANS.starter;
  const trialPlan = PLANS[TRIAL_PLAN].name;
  const scanLimit = starter.limits.scansPerMonth;
  const unlimitedScanPlans = PLAN_IDS.filter((id) => PLANS[id].limits.scansPerMonth === null).map(
    (id) => PLANS[id].name,
  );
  return [
    {
      q: 'Do I need a card to start the free trial?',
      a: [
        `No. Sign up with your email and you get ${TRIAL_DAYS} days with ${trialPlan} features. We only ask for payment details when you choose a plan.`,
      ],
    },
    planEndsFaq(),
    staticVsDynamicFaq(),
    {
      q: 'Can I cancel at any time?',
      a: [
        `Yes. Cancel from the billing page in the app. Your plan stays active until the end of the period you paid for, and you will not be charged again. After that, your dynamic codes show an "expired" page and we keep your data for ${RETENTION_LABEL} in case you come back.`,
      ],
    },
    {
      q: 'Can I change plans later?',
      a: [
        'Yes, you can upgrade or downgrade whenever you like. If you move to a smaller plan while you have more codes than it allows, your existing codes keep working. You just cannot add new ones until you are under the limit.',
      ],
    },
    {
      q: 'Who handles payments, invoices and VAT?',
      a: [
        'Payments are processed by Polar, our merchant of record. Polar adds sales tax or VAT at checkout where it applies and sends your invoices and receipts. Prices are in US dollars.',
      ],
    },
    {
      q: 'What happens if I go over my scan limit?',
      // Only about the monthly scan allowance: reaching it never switches codes off (an ended plan does, see above).
      a:
        scanLimit === null
          ? ['Every plan includes unlimited scans, so there is no monthly scan limit to reach.']
          : [
              `Reaching the limit does not switch your codes off. On ${starter.name}, after ${formatLimit(scanLimit)} scans in a calendar month we keep redirecting every scan but stop recording detailed statistics until the next month. We show a notice in the app so you can upgrade if you need the data.`,
              ...(unlimitedScanPlans.length
                ? [
                    `${joinNames(unlimitedScanPlans)} include${unlimitedScanPlans.length === 1 ? 's' : ''} unlimited scans.`,
                  ]
                : []),
            ],
    },
    {
      q: 'How much do I save with yearly billing?',
      a: [
        `Yearly plans cost ${YEARLY_DISCOUNT_LABEL} less than paying month by month. For example, ${PLANS.advanced.name} is ${formatUsd(PLANS.advanced.prices.yearMonthly)} a month billed yearly instead of ${formatUsd(PLANS.advanced.prices.month)} a month.`,
      ],
    },
  ];
}
