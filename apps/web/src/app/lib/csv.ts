/**
 * CSV helpers for bulk creation (SPEC §12) and exports.
 *
 * Bulk CSV format
 * - Base columns: name, type, mode, url, folder, tags. `mode` only matters for types that offer a choice (vCard,
 *   event, text); every other type has one mode (link types are dynamic-only, WiFi is static-only) and a value the
 *   type doesn't allow is an error on that row.
 * - Type-specific columns (BULK_TYPE_SPECS) fill the content of each type, e.g. `ssid,password,encryption` for WiFi.
 *   One column can mean different things per type (`title` = job title for vCard, page title for Link list …);
 *   each row only reads the columns of its own type.
 * - Lists inside a cell are separated by ";" (tags may also use ","), pairs by "|" — e.g.
 *   `links = "Menu | https://example.com/menu; Book a table | https://example.com/book"`.
 * - Types that need an uploaded file or nested sections (PDF, Images, MP3, Menu) are not supported in bulk.
 *
 * Rows are validated with the shared zod schemas (`contentSchemas` via `CreateCodeInputSchema`) so the preview shows
 * exactly the errors the API would return.
 *
 * Export safety: `csvCell()` neutralises spreadsheet formulas (cells starting with = + - @ tab CR get a leading
 * apostrophe) — CSV injection. `unguardCell()` strips that apostrophe again when a file is re-imported.
 */
import Papa from 'papaparse';
import {
  CreateCodeInputSchema,
  FolderInputSchema,
  QR_TYPES,
  QR_TYPE_IDS,
  SOCIAL_NETWORKS,
  SOCIAL_NETWORK_LABELS,
  hostnameOf,
  isModeAllowed,
  modeProblem,
  type CreateCodeInput,
  type Design,
  type QrMode,
  type QrTypeId,
  type SocialNetwork,
} from '@qrforge/shared';
import { choiceTypesPhrase, onlyModeOf } from './codeModes';

// ───────────────────────── writing ─────────────────────────

/** Characters that make spreadsheet apps treat a cell as a formula (OWASP CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell. Strings starting with a formula character get a leading apostrophe; numbers and booleans are
 * written as-is (so negative coordinates stay numeric). Quotes when needed (RFC 4180).
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s: string;
  if (typeof value === 'number') s = Number.isFinite(value) ? String(value) : '';
  else if (typeof value === 'boolean') s = value ? 'true' : 'false';
  else {
    s = String(value);
    if (FORMULA_START.test(s)) s = `'${s}`;
  }
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Rows → CSV text (CRLF line endings, trailing newline). */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** CSV Blob with a UTF-8 BOM so Excel opens accents and emoji correctly. */
export function csvBlob(csv: string): Blob {
  return new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
}

/** Reverses the export guard: `'=1+1` → `=1+1`, `'+1 555` → `+1 555`. Other values unchanged. */
export function unguardCell(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

// ───────────────────────── parsing ─────────────────────────

export interface ParsedCsv {
  headers: string[];
  rows: Record<string, string>[];
  /** Friendly parse problems (first few only). */
  errors: string[];
  /** Rows dropped because the file exceeded `maxRows`. */
  truncated: number;
}

/** Hard cap for one file (the preview renders every row). */
export const BULK_FILE_MAX_ROWS = 2000;

/** Parses CSV text with a header row. Trims headers and cells and strips export guards. */
export function parseCsv(text: string, maxRows = BULK_FILE_MAX_ROWS): ParsedCsv {
  const input = text.replace(/^\uFEFF/, '');
  const result = Papa.parse<Record<string, string>>(input, {
    header: true,
    skipEmptyLines: 'greedy',
    transformHeader: (h) => h.trim(),
    transform: (v) => unguardCell(typeof v === 'string' ? v.trim() : ''),
  });
  const headers = (result.meta.fields ?? []).filter((h) => h !== '');
  const errors = result.errors.slice(0, 5).map((e) => {
    const line = typeof e.row === 'number' ? ` (row ${e.row + 2})` : '';
    if (e.code === 'TooFewFields' || e.code === 'TooManyFields')
      return `A row has a different number of columns than the header${line}.`;
    if (e.code === 'MissingQuotes' || e.code === 'InvalidQuotes')
      return `A quoted cell is not closed${line}.`;
    return `${e.message}${line}`;
  });
  const all = result.data.map((row) => {
    const clean: Record<string, string> = {};
    for (const h of headers) clean[h] = row[h] ?? '';
    return clean;
  });
  return {
    headers,
    rows: all.slice(0, maxRows),
    errors,
    truncated: Math.max(0, all.length - maxRows),
  };
}

// ───────────────────────── bulk columns ─────────────────────────

export type BulkFieldKind =
  'text' | 'number' | 'boolean' | 'phones' | 'emails' | 'links' | 'profiles' | 'encryption' | 'timezone';

export interface BulkColumnSpec {
  /** CSV column name in the template (snake_case). */
  column: string;
  /** Dotted content path the value is written to. */
  path: string;
  kind: BulkFieldKind;
  required?: boolean;
  /** Help text for the column reference. */
  hint: string;
}

export interface BulkTypeSpec {
  columns: BulkColumnSpec[];
  /** Example row (column → value) used in the template. */
  example: Record<string, string>;
}

const col = (
  column: string,
  path: string,
  hint: string,
  opts: { kind?: BulkFieldKind; required?: boolean } = {},
): BulkColumnSpec => ({ column, path, hint, kind: opts.kind ?? 'text', required: opts.required });

/** Types that can be created from flat CSV columns (no uploads, no nested sections). */
export const BULK_TYPE_SPECS = {
  url: {
    columns: [col('url', 'url', 'Web address the code opens.', { required: true })],
    example: { name: 'Spring menu flyer', url: 'https://example.com/menu' },
  },
  vcard: {
    columns: [
      col('first_name', 'firstName', 'First name.', { required: true }),
      col('last_name', 'lastName', 'Last name.'),
      col('org', 'org', 'Company.'),
      col('title', 'title', 'Job title.'),
      col(
        'phone',
        'phones',
        'Phone numbers, separated by ";". Add a label with "|", e.g. "Mobile | +1 555 0100".',
        {
          kind: 'phones',
        },
      ),
      col('email', 'emails', 'Email addresses, separated by ";".', { kind: 'emails' }),
      col('website', 'website', 'Website.'),
      col('street', 'address.street', 'Street and number.'),
      col('city', 'address.city', 'City.'),
      col('region', 'address.region', 'State or region.'),
      col('postcode', 'address.postcode', 'Postcode.'),
      col('country', 'address.country', 'Country.'),
      col('note', 'note', 'A short note.'),
    ],
    example: {
      name: 'Ana Silva business card',
      first_name: 'Ana',
      last_name: 'Silva',
      org: 'Example Co',
      title: 'Sales lead',
      phone: 'Mobile | +1 555 0100',
      email: 'ana@example.com',
      website: 'https://example.com',
    },
  },
  wifi: {
    columns: [
      col('ssid', 'ssid', 'Network name.', { required: true }),
      col('password', 'password', 'WiFi password.'),
      col('encryption', 'encryption', 'WPA (default), WEP or nopass.', { kind: 'encryption' }),
      col('hidden', 'hidden', '"yes" if the network is hidden.', { kind: 'boolean' }),
    ],
    example: { name: 'Guest WiFi', ssid: 'Cafe Guest', password: 'coffee-2026', encryption: 'WPA' },
  },
  email: {
    columns: [
      col('to', 'to', 'Recipient email address.', { required: true }),
      col('subject', 'subject', 'Subject line.'),
      col('body', 'body', 'Message text.'),
    ],
    example: { name: 'Email the front desk', to: 'hello@example.com', subject: 'Question' },
  },
  sms: {
    columns: [
      col('number', 'number', 'Phone number.', { required: true }),
      col('message', 'message', 'Message text.'),
    ],
    example: { name: 'Text to join', number: '+1 555 0100', message: 'JOIN' },
  },
  phone: {
    columns: [col('number', 'number', 'Phone number.', { required: true })],
    example: { name: 'Call reception', number: '+1 555 0100' },
  },
  text: {
    columns: [col('text', 'text', 'The text people see.', { required: true })],
    example: { name: 'Welcome note', text: 'Welcome. Ask the staff for today’s specials.' },
  },
  location: {
    columns: [
      col('address', 'query', 'Address or place name (or use lat and lng).'),
      col('lat', 'lat', 'Latitude, e.g. 38.7223.', { kind: 'number' }),
      col('lng', 'lng', 'Longitude, e.g. -9.1393.', { kind: 'number' }),
    ],
    example: { name: 'Find our shop', address: '1 Main Street, Springfield' },
  },
  whatsapp: {
    columns: [
      col('number', 'number', 'Full number with country code.', { required: true }),
      col('message', 'message', 'Pre-filled message.'),
    ],
    example: { name: 'Chat on WhatsApp', number: '+1 555 0100', message: 'Hi' },
  },
  event: {
    columns: [
      col('title', 'title', 'Event title.', { required: true }),
      col('start', 'start', 'Start, e.g. 2026-07-18T18:00 or 2026-07-18.', { required: true }),
      col('end', 'end', 'End, same format as start.'),
      col('location', 'location', 'Where it happens.'),
      col('description', 'description', 'Details.'),
      col('url', 'url', 'Event web page.'),
      col('tz', 'tz', 'Time zone, e.g. Europe/Lisbon. Defaults to yours.', { kind: 'timezone' }),
    ],
    example: {
      name: 'Summer party invite',
      title: 'Summer party',
      start: '2026-07-18T18:00',
      end: '2026-07-18T23:00',
      location: 'Rooftop',
    },
  },
  coupon: {
    columns: [
      col('business_name', 'businessName', 'Your business name.', { required: true }),
      col('headline', 'headline', 'The offer, e.g. "20% off".', { required: true }),
      col('description', 'description', 'Details.'),
      col('code', 'code', 'Coupon code.'),
      col('expires_on', 'expiresOn', 'Last day, e.g. 2026-12-31.'),
      col('terms', 'terms', 'Terms and conditions.'),
      col('button_label', 'buttonLabel', 'Button text.'),
      col('button_url', 'buttonUrl', 'Button link.'),
    ],
    example: { name: 'Autumn coupon', business_name: 'Example Co', headline: '20% off', code: 'AUTUMN20' },
  },
  feedback: {
    columns: [
      col('business_name', 'businessName', 'Your business name.', { required: true }),
      col('question', 'question', 'What you ask, e.g. "How was your visit?".', { required: true }),
      col('thank_you', 'thankYou', 'Thank-you message.'),
      col('ask_email', 'askEmail', '"yes" to ask for an email address.', { kind: 'boolean' }),
    ],
    example: { name: 'Table feedback', business_name: 'Example Co', question: 'How was your visit?' },
  },
  appstore: {
    columns: [
      col('app_name', 'appName', 'App name.', { required: true }),
      col('description', 'description', 'Short description.'),
      col('ios_url', 'iosUrl', 'App Store link.'),
      col('android_url', 'androidUrl', 'Google Play link.'),
      col('fallback_url', 'fallbackUrl', 'Link for computers and other devices.'),
    ],
    example: {
      name: 'Get the app',
      app_name: 'Example App',
      ios_url: 'https://apps.apple.com/app/id000000000',
      android_url: 'https://play.google.com/store/apps/details?id=com.example',
    },
  },
  video: {
    columns: [
      col('title', 'title', 'Page title.', { required: true }),
      col('description', 'description', 'Details.'),
      col('video_url', 'videoUrl', 'YouTube or Vimeo link.', { required: true }),
    ],
    example: {
      name: 'How-to video',
      title: 'How it works',
      video_url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    },
  },
  links: {
    columns: [
      col('title', 'title', 'Page title.', { required: true }),
      col('bio', 'bio', 'Short text under the title.'),
      col('links', 'links', 'Buttons as "Label | https://…", separated by ";".', {
        kind: 'links',
        required: true,
      }),
    ],
    example: {
      name: 'Our links',
      title: 'Example Co',
      links: 'Menu | https://example.com/menu; Book a table | https://example.com/book',
    },
  },
  social: {
    columns: [
      col('title', 'title', 'Page title.', { required: true }),
      col('bio', 'bio', 'Short text under the title.'),
      col('profiles', 'profiles', 'Profiles as "instagram | https://…", separated by ";".', {
        kind: 'profiles',
        required: true,
      }),
    ],
    example: {
      name: 'Follow us',
      title: 'Example Co',
      profiles: 'instagram | https://instagram.com/example; facebook | https://facebook.com/example',
    },
  },
} satisfies Partial<Record<QrTypeId, BulkTypeSpec>>;

export type BulkTypeId = keyof typeof BULK_TYPE_SPECS;
export const BULK_TYPE_IDS = Object.keys(BULK_TYPE_SPECS) as BulkTypeId[];

export function isBulkType(type: QrTypeId): type is BulkTypeId {
  return type in BULK_TYPE_SPECS;
}

export interface BaseColumnSpec {
  column: 'name' | 'type' | 'mode' | 'url' | 'folder' | 'tags';
  hint: string;
}

/** Hint for the `mode` column: only types with a choice read it. */
export const MODE_COLUMN_HINT = `Only for ${choiceTypesPhrase()} codes: dynamic (editable, tracked) or static. Empty = the type’s usual mode. Other types have only one mode, so leave it empty.`;

export const BASE_COLUMNS: readonly BaseColumnSpec[] = [
  { column: 'name', hint: 'Name shown in your dashboard and used for file names. Required.' },
  { column: 'type', hint: `QR type: ${BULK_TYPE_IDS.join(', ')}. Empty = the default type you pick.` },
  { column: 'mode', hint: MODE_COLUMN_HINT },
  { column: 'url', hint: 'Web address for Website URL codes (also the event page for events).' },
  { column: 'folder', hint: 'Folder name. New folders are created for you.' },
  { column: 'tags', hint: 'Tags separated by ";" or ",", up to 10.' },
];

/** Every column a bulk file can use (base first, then type columns in spec order, no duplicates). */
export const ALL_BULK_COLUMNS: readonly string[] = (() => {
  const seen = new Set<string>(BASE_COLUMNS.map((c) => c.column));
  const out = BASE_COLUMNS.map((c) => c.column as string);
  for (const t of BULK_TYPE_IDS) {
    for (const c of BULK_TYPE_SPECS[t].columns as BulkColumnSpec[]) {
      if (!seen.has(c.column)) {
        seen.add(c.column);
        out.push(c.column);
      }
    }
  }
  return out;
})();

/** Columns used by the given types (for the mapping UI). */
export function columnsForTypes(types: Iterable<BulkTypeId>): string[] {
  const wanted = new Set<string>(BASE_COLUMNS.map((c) => c.column));
  for (const t of types) for (const c of BULK_TYPE_SPECS[t].columns as BulkColumnSpec[]) wanted.add(c.column);
  return ALL_BULK_COLUMNS.filter((c) => wanted.has(c));
}

/**
 * The downloadable template: base columns + the columns of `types`, one example row per type. The example `mode` is
 * only filled in for types that offer a choice; types with one mode leave it empty.
 */
export function buildTemplateCsv(types: readonly BulkTypeId[] = ['url']): string {
  const list: BulkTypeId[] = types.length ? [...new Set(types)] : ['url'];
  const header = columnsForTypes(list);
  const rows = list.map((t) => {
    const ex: Record<string, string> = {
      type: t,
      mode: onlyModeOf(t) ? '' : QR_TYPES[t].defaultMode,
      folder: 'Imported',
      tags: 'bulk',
      ...BULK_TYPE_SPECS[t].example,
    };
    return header.map((h) => ex[h] ?? '');
  });
  return toCsv([header, ...rows]);
}

// ───────────────────────── column mapping ─────────────────────────

/** Bulk column → CSV header it is read from (null = not in the file). */
export type ColumnMapping = Record<string, string | null>;

/** Lower-case alphanumerics only: "First Name" / "first_name" / "firstName" → "firstname". */
export function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Extra header spellings recognised by auto-mapping. */
const ALIASES: Record<string, string[]> = {
  name: ['codename', 'qrname', 'qrcodename'],
  type: ['qrtype', 'codetype'],
  mode: ['codemode'],
  url: ['link', 'destination', 'targeturl', 'target', 'weburl', 'websiteurl'],
  folder: ['foldername', 'group'],
  tags: ['tag', 'labels'],
  first_name: ['givenname', 'firstname'],
  last_name: ['surname', 'familyname', 'lastname'],
  org: ['company', 'organization', 'organisation'],
  phone: ['phonenumber', 'mobile', 'tel', 'telephone'],
  email: ['emailaddress', 'mail'],
  postcode: ['zip', 'zipcode', 'postalcode'],
  region: ['state', 'province'],
  ssid: ['network', 'networkname', 'wifiname'],
  to: ['recipient'],
  lat: ['latitude'],
  lng: ['lon', 'long', 'longitude'],
  tz: ['timezone'],
  video_url: ['youtube', 'video'],
};

/** Best-effort automatic mapping of bulk columns to file headers (exact name first, then aliases). */
export function autoMapColumns(
  headers: readonly string[],
  columns: readonly string[] = ALL_BULK_COLUMNS,
): ColumnMapping {
  const byNorm = new Map<string, string>();
  for (const h of headers) {
    const n = normalizeHeader(h);
    if (n && !byNorm.has(n)) byNorm.set(n, h);
  }
  const used = new Set<string>();
  const mapping: ColumnMapping = {};
  // exact matches first so an alias never steals a header that exactly names another column
  for (const c of columns) {
    const h = byNorm.get(normalizeHeader(c));
    mapping[c] = h && !used.has(h) ? h : null;
    if (mapping[c]) used.add(mapping[c]!);
  }
  for (const c of columns) {
    if (mapping[c]) continue;
    for (const alias of ALIASES[c] ?? []) {
      const h = byNorm.get(alias);
      if (h && !used.has(h)) {
        mapping[c] = h;
        used.add(h);
        break;
      }
    }
  }
  return mapping;
}

// ───────────────────────── rows → CreateCodeInput ─────────────────────────

const TYPE_ALIASES: Record<string, QrTypeId> = {
  website: 'url',
  link: 'url',
  weburl: 'url',
  contact: 'vcard',
  businesscard: 'vcard',
  call: 'phone',
  tel: 'phone',
  map: 'location',
  maps: 'location',
  geo: 'location',
  linklist: 'links',
  linkinbio: 'links',
  socialmedia: 'social',
  app: 'appstore',
  appstores: 'appstore',
  mail: 'email',
};

/** 'Website URL' / 'url' / 'WiFi' / 'wi-fi' → QrTypeId (null when unknown). */
export function resolveType(value: string): QrTypeId | null {
  const n = normalizeHeader(value);
  if (!n) return null;
  for (const id of QR_TYPE_IDS) {
    if (normalizeHeader(id) === n || normalizeHeader(QR_TYPES[id].label) === n) return id;
  }
  return TYPE_ALIASES[n] ?? null;
}

/** 'Dynamic' / 'd' → 'dynamic'; '' → null; unknown → undefined. */
export function resolveMode(value: string): QrMode | null | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  if (v === 'dynamic' || v === 'd' || v === 'dyn') return 'dynamic';
  if (v === 'static' || v === 's') return 'static';
  return undefined;
}

/** 'yes'/'true'/'1'/'y' → true, 'no'/'false'/'0'/'n' → false, '' → undefined, else null (invalid). */
export function parseBoolean(value: string): boolean | undefined | null {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (['yes', 'y', 'true', '1', 'x'].includes(v)) return true;
  if (['no', 'n', 'false', '0'].includes(v)) return false;
  return null;
}

/** Splits "a; b, c" style lists. `commas` also splits on commas. */
export function splitList(value: string, commas = false): string[] {
  return value
    .split(commas ? /[;,\n]/ : /[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "Label | value" → [label, value]; a lone value → [null, value]. */
function splitPair(item: string): [string | null, string] {
  const i = item.indexOf('|');
  if (i < 0) return [null, item.trim()];
  return [item.slice(0, i).trim() || null, item.slice(i + 1).trim()];
}

/**
 * The domains each network's links live on, used to guess the network of a profile URL that has no label. A host
 * matches a domain when it is that domain or a subdomain of it (`www.instagram.com`), never by substring, so
 * `instagram.evil.com` and `evilinstagram.com` are not Instagram. 'website' and 'other' have none.
 */
export const SOCIAL_NETWORK_DOMAINS: Readonly<Record<SocialNetwork, readonly string[]>> = {
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.com', 'fb.me', 'fb.watch'],
  tiktok: ['tiktok.com'],
  x: ['x.com', 'twitter.com'],
  linkedin: ['linkedin.com'],
  youtube: ['youtube.com', 'youtu.be'],
  pinterest: [
    'pinterest.com',
    'pin.it',
    'pinterest.ca',
    'pinterest.co.uk',
    'pinterest.com.au',
    'pinterest.com.mx',
    'pinterest.de',
    'pinterest.es',
    'pinterest.fr',
    'pinterest.it',
    'pinterest.jp',
  ],
  snapchat: ['snapchat.com'],
  threads: ['threads.net', 'threads.com'],
  whatsapp: ['whatsapp.com', 'wa.me'],
  telegram: ['t.me', 'telegram.me', 'telegram.org'],
  github: ['github.com'],
  discord: ['discord.com', 'discord.gg', 'discordapp.com'],
  twitch: ['twitch.tv'],
  spotify: ['spotify.com', 'spotify.link'],
  website: [],
  other: [],
};

/** The network whose domain `host` (lower case) is or is a subdomain of; null for any other host. */
function networkOfHost(host: string): SocialNetwork | null {
  const h = host.endsWith('.') ? host.slice(0, -1) : host; // `instagram.com.` is the same host
  const onDomain = (d: string) => h === d || h.endsWith(`.${d}`);
  return SOCIAL_NETWORKS.find((id) => SOCIAL_NETWORK_DOMAINS[id].some(onDomain)) ?? null;
}

function resolveNetwork(value: string | null, url: string): SocialNetwork {
  const n = normalizeHeader(value ?? '');
  if (n) {
    if (n === 'twitter') return 'x';
    for (const id of SOCIAL_NETWORKS) {
      if (normalizeHeader(id) === n || normalizeHeader(SOCIAL_NETWORK_LABELS[id]) === n) return id;
    }
  }
  const guess = networkOfHost(hostnameOf(/^https?:/i.test(url) ? url : `https://${url}`) ?? '');
  if (guess) return guess;
  return n ? 'other' : 'website';
}

/**
 * Writes `value` at a dotted content path (`address.city`), creating the objects on the way. A path with a
 * `__proto__`, `constructor` or `prototype` segment is ignored as a whole (nothing is written): such a segment would
 * reach a prototype, e.g. Object.prototype, instead of a content field. Content paths come from BULK_TYPE_SPECS and
 * never use these names; the check keeps the helper safe whatever path it is given.
 */
export function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  // Checked up front so a bad segment late in the path leaves the target untouched (no half-written objects).
  if (keys.some((key) => key === '__proto__' || key === 'constructor' || key === 'prototype')) return;
  let obj: Record<string, unknown> = target;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    // Repeated inline at the point of use: this is the guard form static analysis recognises.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    if (i === keys.length - 1) {
      obj[key] = value;
      return;
    }
    // Only walk into the object's own properties, never into anything inherited.
    const next = Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
    if (next && typeof next === 'object') {
      obj = next as Record<string, unknown>;
    } else {
      const created: Record<string, unknown> = {};
      obj[key] = created;
      obj = created;
    }
  }
}

export interface BulkDefaults {
  /** Used when the type column is missing or empty. */
  type: BulkTypeId;
  /** 'auto' = the type's usual mode. */
  mode: QrMode | 'auto';
  design: Design;
  /** Browser time zone for events without a tz column. */
  timeZone?: string;
}

export interface BulkRow {
  /** 0-based data row index in the file. */
  index: number;
  /** Row number as a spreadsheet shows it (header = row 1). */
  line: number;
  name: string;
  type: QrTypeId | null;
  mode: QrMode | null;
  folder: string | null;
  tags: string[];
  /** Short human preview of where the code goes / what it holds. */
  destination: string;
  /** Validated request body (without folderId, resolved at submit time); null when the row has errors. */
  input: CreateCodeInput | null;
  /** Column (as named in the user's file when mapped) → message. */
  errors: { column: string; message: string }[];
}

function describeContent(type: QrTypeId, c: Record<string, unknown>): string {
  const s = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
  switch (type) {
    case 'url':
      return s('url');
    case 'email':
      return s('to');
    case 'sms':
    case 'phone':
    case 'whatsapp':
      return s('number');
    case 'wifi':
      return s('ssid');
    case 'text':
      return s('text').slice(0, 80);
    case 'location':
      return s('query') || (c.lat !== undefined && c.lng !== undefined ? `${c.lat}, ${c.lng}` : '');
    case 'vcard':
      return [s('firstName'), s('lastName')].filter(Boolean).join(' ');
    case 'coupon':
      return s('headline');
    case 'feedback':
      return s('question');
    case 'appstore':
      return s('appName');
    case 'video':
      return s('videoUrl') || s('title');
    default:
      return s('title');
  }
}

/**
 * Builds and validates one bulk row. Never throws; problems are returned in `errors` with the column name the
 * user recognises (their header when mapped, our column name otherwise).
 */
export function buildBulkRow(
  row: Record<string, string>,
  index: number,
  mapping: ColumnMapping,
  defaults: BulkDefaults,
): BulkRow {
  const cell = (column: string): string => {
    const header = mapping[column];
    return header ? (row[header] ?? '').trim() : '';
  };
  const shown = (column: string) => mapping[column] ?? column;
  const errors: BulkRow['errors'] = [];
  const add = (column: string, message: string) => {
    if (!errors.some((e) => e.column === shown(column) && e.message === message)) {
      errors.push({ column: shown(column), message });
    }
  };

  const name = cell('name');
  const folderRaw = cell('folder');
  const tags = splitList(cell('tags'), true);

  // type
  const typeRaw = cell('type');
  let type: QrTypeId | null = typeRaw ? resolveType(typeRaw) : defaults.type;
  if (typeRaw && !type) {
    add('type', `"${typeRaw}" is not a QR type we know. Use one of: ${BULK_TYPE_IDS.join(', ')}.`);
  } else if (type && !isBulkType(type)) {
    add('type', `${QR_TYPES[type].label} codes need a file or several sections, so create them one by one.`);
    type = null;
  }

  // mode: an explicit value must be allowed; an implicit default quietly adapts to what the type supports
  const modeRaw = cell('mode');
  const explicit = resolveMode(modeRaw);
  let mode: QrMode | null = null;
  if (explicit === undefined) add('mode', `Use "dynamic" or "static".`);
  if (type) {
    if (explicit) {
      mode = explicit;
      // Same message the API sends ("Static Website URL codes can no longer be created. …"); the create schema
      // reports it again below and the duplicate is dropped.
      const problem = modeProblem(type, explicit);
      if (problem) add('mode', problem);
    } else {
      const wanted = defaults.mode === 'auto' ? QR_TYPES[type].defaultMode : defaults.mode;
      mode = isModeAllowed(type, wanted) ? wanted : QR_TYPES[type].modes[0];
    }
  }

  // content from the type's columns
  const content: Record<string, unknown> = {};
  const spec = type && isBulkType(type) ? BULK_TYPE_SPECS[type] : null;
  if (spec) {
    for (const c of spec.columns as BulkColumnSpec[]) {
      const raw = cell(c.column);
      if (!raw) {
        if (c.kind === 'timezone' && defaults.timeZone) setPath(content, c.path, defaults.timeZone);
        continue;
      }
      switch (c.kind) {
        case 'number': {
          const num = Number(raw.replace(',', '.'));
          if (!Number.isFinite(num)) add(c.column, 'Use a number, like 38.72.');
          else setPath(content, c.path, num);
          break;
        }
        case 'boolean': {
          const b = parseBoolean(raw);
          if (b === null) add(c.column, 'Use "yes" or "no".');
          else if (b !== undefined) setPath(content, c.path, b);
          break;
        }
        case 'encryption': {
          const v = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
          const enc = v.startsWith('WPA')
            ? 'WPA'
            : v === 'WEP'
              ? 'WEP'
              : ['NOPASS', 'NONE', 'OPEN', 'NO'].includes(v)
                ? 'nopass'
                : null;
          if (!enc) add(c.column, 'Use WPA, WEP or nopass.');
          else setPath(content, c.path, enc);
          break;
        }
        case 'phones':
          setPath(
            content,
            c.path,
            splitList(raw).map((item) => {
              const [label, number] = splitPair(item);
              return label ? { label, number } : { number };
            }),
          );
          break;
        case 'emails':
          setPath(
            content,
            c.path,
            splitList(raw).map((item) => {
              const [label, email] = splitPair(item);
              return label ? { label, email } : { email };
            }),
          );
          break;
        case 'links':
          setPath(
            content,
            c.path,
            splitList(raw).map((item) => {
              const [label, url] = splitPair(item);
              return {
                label: label ?? hostnameOf(/^https?:/i.test(url) ? url : `https://${url}`) ?? url,
                url,
              };
            }),
          );
          break;
        case 'profiles':
          setPath(
            content,
            c.path,
            splitList(raw).map((item) => {
              const [network, url] = splitPair(item);
              return { network: resolveNetwork(network, url), url };
            }),
          );
          break;
        default:
          setPath(content, c.path, raw);
      }
    }
  }

  if (!name) add('name', 'Add a name.');

  let folder: string | null = null;
  if (folderRaw) {
    const f = FolderInputSchema.safeParse({ name: folderRaw });
    if (f.success) folder = f.data.name;
    else add('folder', f.error.issues[0]?.message ?? 'Check the folder name.');
  }

  let input: CreateCodeInput | null = null;
  if (type && mode) {
    const candidate: CreateCodeInput = {
      name: name || 'Untitled',
      type,
      mode,
      content,
      design: defaults.design,
      ...(tags.length ? { tags } : {}),
    };
    let issues: { path: PropertyKey[]; message: string }[] = [];
    try {
      const parsed = CreateCodeInputSchema.safeParse(candidate);
      if (!parsed.success)
        issues = parsed.error.issues.map((i) => ({ path: [...i.path], message: i.message }));
    } catch (err) {
      issues = [{ path: [], message: err instanceof Error ? err.message : 'This row is not valid.' }];
    }
    for (const issue of issues) {
      const [head, ...rest] = issue.path.map(String);
      if (head === 'content') add(columnForPath(spec, rest), issue.message);
      else if (head === 'tags') add('tags', issue.message);
      else if (head === 'name') add('name', issue.message);
      else if (head === 'mode') add('mode', issue.message);
      else if (head === 'design') add('design', 'The chosen design is not valid.');
      else add(head ?? 'row', issue.message);
    }
    if (errors.length === 0) input = candidate;
  }

  return {
    index,
    line: index + 2,
    name,
    type,
    mode,
    folder,
    tags,
    destination: type ? describeContent(type, content) : '',
    input,
    errors,
  };
}

/** Maps a content issue path (e.g. ['address','city'] or ['phones','0','number']) to its CSV column. */
function columnForPath(spec: BulkTypeSpec | null, path: string[]): string {
  if (!spec) return path.join('.') || 'content';
  const cols = spec.columns;
  for (let len = path.length; len > 0; len--) {
    const p = path.slice(0, len).join('.');
    const hit = cols.find((c) => c.path === p);
    if (hit) return hit.column;
  }
  // refine errors without a path land on the first required column
  return cols.find((c) => c.required)?.column ?? cols[0]?.column ?? 'content';
}

/** Validates every row. */
export function buildBulkRows(
  rows: readonly Record<string, string>[],
  mapping: ColumnMapping,
  defaults: BulkDefaults,
): BulkRow[] {
  return rows.map((r, i) => buildBulkRow(r, i, mapping, defaults));
}

/** Splits an array into chunks of at most `size` (size < 1 → one chunk). */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) return items.length ? [items.slice()] : [];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
