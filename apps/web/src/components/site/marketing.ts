/**
 * Copy for the home and features pages. Numbers that depend on plans or QR types are derived from
 * `@qrforge/shared`, never typed in.
 */
import { BRAND } from '@qrforge/shared/brand';
import {
  PLAN_IDS,
  PLANS,
  TRIAL_DAYS,
  TRIAL_PLAN,
  canUse,
  formatLimit,
  minimumPlanFor,
  type FeatureKey,
} from '@qrforge/shared/plans';
import { QR_TYPE_IDS, QR_TYPES } from '@qrforge/shared/qr-types';
import { joinNames, planEndsFaq, type FaqItem } from './pricing';

export const QR_TYPE_COUNT = QR_TYPE_IDS.length;
export const HOSTED_TYPE_COUNT = QR_TYPE_IDS.filter((id) => QR_TYPES[id].hosted).length;

/** Six headline features (Main.dc.html). */
export const HOME_FEATURES: { title: string; body: string; href: string }[] = [
  {
    title: 'Dynamic codes',
    body: 'Change the destination after printing. Pause, expire, password-protect, or send scans to different pages by country, device or time.',
    href: '/features/#dynamic',
  },
  {
    title: 'Scan analytics',
    body: 'Scans over time, unique visitors, cities, devices and browsers. Export to CSV, add UTM tags and retargeting pixels.',
    href: '/features/#analytics',
  },
  {
    title: 'Brand designer',
    body: 'Your colors, logo, dot and eye shapes, and frames with a call to action. Download PNG, SVG, PDF or EPS for print.',
    href: '/features/#designer',
  },
  {
    title: 'Hosted landing pages',
    body: 'Menus, business cards, PDFs, link lists and coupons, served fast from the edge with no website needed.',
    href: '/features/#landing-pages',
  },
  {
    title: 'Teams and folders',
    body: 'Invite teammates with roles, organise codes in folders, and use your own short domain.',
    href: '/features/#teams',
  },
  {
    title: 'Bulk creation',
    body: 'Upload a spreadsheet and get hundreds of codes at once, each with its own short link and design.',
    href: '/features/#bulk',
  },
];

export const HOW_IT_WORKS: { title: string; body: string }[] = [
  {
    title: 'Pick a type and add your content',
    body: `Choose from ${QR_TYPE_COUNT} types, such as a website, menu, vCard or WiFi login, and fill in the details.`,
  },
  {
    title: 'Design it to match your brand',
    body: 'Set colors, shapes, a logo and a frame. We check contrast and test that the code still scans.',
  },
  {
    title: 'Download, print and track',
    body: 'Download print-ready files, put them anywhere, then follow the scans and change the destination whenever you need to.',
  },
];

/** Plan names that include a boolean feature, e.g. "Advanced and Professional". */
export function plansWith(feature: FeatureKey): string {
  return joinNames(PLAN_IDS.filter((id) => canUse(id, feature)).map((id) => PLANS[id].name));
}

/** "Advanced and up" / "All plans" badge text for a feature. */
export function availabilityLabel(feature: FeatureKey): string {
  const min = minimumPlanFor(feature);
  if (!min) return 'Not available';
  const index = PLAN_IDS.indexOf(min);
  if (index === 0) return 'All plans';
  if (index === PLAN_IDS.length - 1) return `${PLANS[min].name} plan`;
  return `${PLANS[min].name} and up`;
}

/** Home-page FAQ (the pricing page has its own billing-focused FAQ). */
export function homeFaq(): FaqItem[] {
  const seats = PLAN_IDS.map((id) => `${PLANS[id].name} ${formatLimit(PLANS[id].limits.seats)}`).join(', ');
  return [
    {
      q: 'What is a dynamic QR code?',
      a: [
        'A dynamic code points to a short link that we host instead of storing the destination in the pattern. You can change where it goes at any time, even after thousands of copies are printed, and you can see how often it is scanned. It works while your workspace has an active plan or trial.',
      ],
    },
    {
      q: 'Can I try it before I pay?',
      a: [
        `Yes. Every new workspace starts with a ${TRIAL_DAYS}-day free trial with ${PLANS[TRIAL_PLAN].name} features. You do not need a card to start.`,
      ],
    },
    planEndsFaq(),
    {
      q: 'Do you track the people who scan my codes?',
      a: [
        'We count scans and record the approximate location (city level), device type, operating system, browser and language. We do not store IP addresses, our scan pages set no tracking cookies, and unique visitors are counted with an anonymous ID that changes every day. If you add your own Meta or Google tracking pixels to a landing page, those services follow their own rules.',
      ],
    },
    {
      q: 'Which file formats can I download?',
      a: [
        'PNG in several sizes, SVG, PDF and EPS. SVG, PDF and EPS are vector files, so they stay sharp at any print size.',
      ],
    },
    {
      q: 'Can my team work together?',
      a: [`Yes. Invite teammates as admins, editors or viewers. Seats per plan: ${seats}.`],
    },
    {
      q: 'Where is my data stored?',
      a: [
        `${BRAND.name} runs on Cloudflare's network. Codes, scans and files are stored with Cloudflare, and the website is hosted by Hostinger. See the privacy policy for details.`,
      ],
    },
  ];
}
