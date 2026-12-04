/**
 * Product rules the marketing pages repeat, derived from `@qrforge/shared` so the site, the help tests and the app
 * cannot drift apart:
 * - which QR types can be static (the data lives in the printed pattern) and which are dynamic-only;
 * - how long a workspace's data is kept after its plan ends (DATA_RETENTION_AFTER_EXPIRY_DAYS);
 * - what "Download my data" holds for owners and admins (EXPORT_CONTENTS_TEXT, checked against the worker's export).
 *
 * Pure module (no `astro:*` imports): used by pricing.ts, marketing.ts, pages and unit tests.
 */
import { DATA_RETENTION_AFTER_EXPIRY_DAYS } from '@qrforge/shared/plans';
import { QR_TYPE_IDS, QR_TYPES, type QrTypeId } from '@qrforge/shared/qr-types';

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "wiFi" → "WiFi"; leaves the rest of the string alone. */
export function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A type label as a noun inside a sentence: labels with capitals after the first letter keep them ("WiFi", "vCard",
 * "SMS", "Website URL", "WhatsApp"); plain words are lower-cased ("Event" → "event").
 */
export function typeNoun(id: QrTypeId): string {
  const label = QR_TYPES[id].label;
  return /[A-Z]/.test(label.slice(1)) ? label : label.toLowerCase();
}

const modesOf = (id: QrTypeId) => QR_TYPES[id].modes;

/** Types that are always static (WiFi). */
export const STATIC_ONLY_TYPES: readonly QrTypeId[] = QR_TYPE_IDS.filter(
  (t) => modesOf(t).length === 1 && modesOf(t)[0] === 'static',
);

/** Types that can be static or dynamic (vCard, event, text). */
export const EITHER_MODE_TYPES: readonly QrTypeId[] = QR_TYPE_IDS.filter((t) => modesOf(t).length > 1);

/** Types that are always dynamic. */
export const DYNAMIC_ONLY_TYPES: readonly QrTypeId[] = QR_TYPE_IDS.filter(
  (t) => modesOf(t).length === 1 && modesOf(t)[0] === 'dynamic',
);

/** Every type that can be static, the static-only ones first: WiFi, vCard, event, text. */
export const STATIC_TYPES: readonly QrTypeId[] = [...STATIC_ONLY_TYPES, ...EITHER_MODE_TYPES];

/** Every type that can be dynamic. */
export const DYNAMIC_TYPES: readonly QrTypeId[] = QR_TYPE_IDS.filter((t) => modesOf(t).includes('dynamic'));

/**
 * Codes that open a link or an app rather than a page we host (Website URL, email, SMS, phone, location, WhatsApp).
 * They are dynamic-only, so they always go through our short link.
 */
export const LINK_TYPES: readonly QrTypeId[] = QR_TYPE_IDS.filter(
  (t) => !QR_TYPES[t].hosted && !modesOf(t).includes('static'),
);

/** "WiFi, vCard, event and text" */
export const STATIC_TYPES_TEXT = joinNames(STATIC_TYPES.map(typeNoun));

/** "Website URL, email, SMS, phone, location and WhatsApp" */
export const LINK_TYPES_TEXT = joinNames(LINK_TYPES.map(typeNoun));

// ───────────────────────── data retention after a plan ends ─────────────────────────

/** "1 year", "2 years", "6 months" or "90 days". */
export function durationLabel(days: number): string {
  if (days > 0 && days % 365 === 0) {
    const years = days / 365;
    return `${years} year${years === 1 ? '' : 's'}`;
  }
  if (days > 0 && days % 30 === 0) {
    const months = days / 30;
    return `${months} month${months === 1 ? '' : 's'}`;
  }
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** Days a workspace's data is kept after its plan ended (then the daily cron deletes it). */
export const RETENTION_DAYS = DATA_RETENTION_AFTER_EXPIRY_DAYS;

/** "1 year" */
export const RETENTION_LABEL = durationLabel(RETENTION_DAYS);

/** The same period in whole months (12 for 365 days), as the legal pages state it. */
export const RETENTION_MONTHS = Math.round((RETENTION_DAYS * 12) / 365);

// ───────────────────────── the data download ─────────────────────────

/**
 * What "Download my data" (GET /api/me/export, apps/worker/src/routes/me.ts `AccountExport`) holds for each workspace
 * where the person is an owner or admin, in the words the expiry emails use (apps/worker/src/emails/expiry.ts). The
 * export also lists the workspace's members, invites and subscriptions, and every code lists the keys of the files it
 * uses; the uploaded files themselves are not included. Editors and viewers only get their own profile, memberships
 * and support tickets. help-accuracy.test.ts ties this to the worker source and to every article that mentions it.
 */
export const EXPORT_CONTENTS_TEXT =
  'codes, folders, templates, domains, feedback responses and daily scan totals';
