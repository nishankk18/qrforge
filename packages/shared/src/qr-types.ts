/**
 * The 20 QR types (SPEC §4): metadata, zod content schemas, static payload encoders and dynamic redirect targets.
 *
 * Conventions
 * - Optional text fields accept '' (treated as absent by every encoder/renderer).
 * - URL fields are trimmed and normalised (`example.com` → `https://example.com`) and must be http(s).
 * - `*Key` fields are R2 keys (`o/<orgId>/<id>.<ext>`) served at `${API_URL}/f/<key>`.
 * - Hosted types accept an optional `theme` hex colour for their landing page (default #1F6F50).
 */
import * as z from 'zod';
import { hexColor } from './design';
import {
  MAX_URL_LENGTH,
  appendUtm,
  canonicalizeUrlHost,
  digitsOnly,
  isSafeHttpUrl,
  isSafeLinkUrl,
  isValidTimeZone,
  normalizeUrl,
  parseVideoEmbed,
  truncate,
  zonedTimeToUtc,
  type UtmParams,
} from './utils';

// ───────────────────────── ids & metadata ─────────────────────────

export const QR_TYPE_IDS = [
  'url',
  'vcard',
  'pdf',
  'menu',
  'links',
  'wifi',
  'social',
  'appstore',
  'images',
  'video',
  'mp3',
  'coupon',
  'event',
  'feedback',
  'email',
  'sms',
  'phone',
  'text',
  'location',
  'whatsapp',
] as const;
export type QrTypeId = (typeof QR_TYPE_IDS)[number];

export const QR_MODES = ['static', 'dynamic'] as const;
export type QrMode = (typeof QR_MODES)[number];

/** Icon names (the web Icon component implements every one of these). */
export type QrTypeIcon =
  | 'link'
  | 'contact'
  | 'file-text'
  | 'utensils'
  | 'list'
  | 'wifi'
  | 'share'
  | 'smartphone'
  | 'image'
  | 'video'
  | 'music'
  | 'ticket'
  | 'calendar'
  | 'star'
  | 'mail'
  | 'message'
  | 'phone'
  | 'type'
  | 'map-pin'
  | 'message-circle';

export type QrTypeCategory = 'web' | 'business' | 'media' | 'contact';

export const QR_TYPE_CATEGORIES: Record<QrTypeCategory, string> = {
  web: 'Links & web',
  business: 'Business',
  media: 'Media & text',
  contact: 'Contact & connect',
};

export interface QrTypeMeta {
  id: QrTypeId;
  label: string;
  /** One-line description for the type picker. */
  description: string;
  modes: readonly QrMode[];
  /** Dynamic version renders a hosted landing page (else dynamic = HTTP redirect). */
  hosted: boolean;
  icon: QrTypeIcon;
  category: QrTypeCategory;
  /** Mode pre-selected in the wizard. */
  defaultMode: QrMode;
  /** Shown first in the type picker. */
  popular?: boolean;
}

// Product rule (2026-09-27): every code that opens a link (url, email, sms, phone, location, whatsapp) is dynamic-only,
// so it goes through our short link and stops when the workspace's plan expires. Static stays only where the data must
// live inside the pattern (wifi, and optionally vcard, event, text). Existing static rows of link types keep working
// (they can't be changed after printing) but new ones can't be created.
const BOTH = ['static', 'dynamic'] as const;
const DYN = ['dynamic'] as const;
const STAT = ['static'] as const;

export const QR_TYPES: Record<QrTypeId, QrTypeMeta> = {
  url: {
    id: 'url',
    label: 'Website URL',
    description: 'Send people to any web page.',
    modes: DYN,
    hosted: false,
    icon: 'link',
    category: 'web',
    defaultMode: 'dynamic',
    popular: true,
  },
  vcard: {
    id: 'vcard',
    label: 'vCard',
    description: 'Share contact details people can save in one tap.',
    modes: BOTH,
    hosted: true,
    icon: 'contact',
    category: 'business',
    defaultMode: 'dynamic',
    popular: true,
  },
  pdf: {
    id: 'pdf',
    label: 'PDF',
    description: 'Show a brochure, price list or manual.',
    modes: DYN,
    hosted: true,
    icon: 'file-text',
    category: 'business',
    defaultMode: 'dynamic',
    popular: true,
  },
  menu: {
    id: 'menu',
    label: 'Menu',
    description: 'A mobile-friendly restaurant or bar menu.',
    modes: DYN,
    hosted: true,
    icon: 'utensils',
    category: 'business',
    defaultMode: 'dynamic',
    popular: true,
  },
  links: {
    id: 'links',
    label: 'Link list',
    description: 'Several links on one simple page.',
    modes: DYN,
    hosted: true,
    icon: 'list',
    category: 'web',
    defaultMode: 'dynamic',
    popular: true,
  },
  wifi: {
    id: 'wifi',
    label: 'WiFi',
    description: 'Let guests join your network without typing.',
    modes: STAT,
    hosted: false,
    icon: 'wifi',
    category: 'contact',
    defaultMode: 'static',
    popular: true,
  },
  social: {
    id: 'social',
    label: 'Social media',
    description: 'All your social profiles in one place.',
    modes: DYN,
    hosted: true,
    icon: 'share',
    category: 'web',
    defaultMode: 'dynamic',
  },
  appstore: {
    id: 'appstore',
    label: 'App stores',
    description: 'Send iPhone and Android users to the right store.',
    modes: DYN,
    hosted: true,
    icon: 'smartphone',
    category: 'web',
    defaultMode: 'dynamic',
  },
  images: {
    id: 'images',
    label: 'Images',
    description: 'A gallery of photos.',
    modes: DYN,
    hosted: true,
    icon: 'image',
    category: 'media',
    defaultMode: 'dynamic',
  },
  video: {
    id: 'video',
    label: 'Video',
    description: 'Play a YouTube, Vimeo or uploaded video.',
    modes: DYN,
    hosted: true,
    icon: 'video',
    category: 'media',
    defaultMode: 'dynamic',
  },
  mp3: {
    id: 'mp3',
    label: 'MP3',
    description: 'Play an audio file or podcast episode.',
    modes: DYN,
    hosted: true,
    icon: 'music',
    category: 'media',
    defaultMode: 'dynamic',
  },
  coupon: {
    id: 'coupon',
    label: 'Coupon',
    description: 'Offer a discount code or deal.',
    modes: DYN,
    hosted: true,
    icon: 'ticket',
    category: 'business',
    defaultMode: 'dynamic',
  },
  event: {
    id: 'event',
    label: 'Event',
    description: 'Event details people can add to their calendar.',
    modes: BOTH,
    hosted: true,
    icon: 'calendar',
    category: 'business',
    defaultMode: 'dynamic',
  },
  feedback: {
    id: 'feedback',
    label: 'Feedback',
    description: 'Collect star ratings and comments.',
    modes: DYN,
    hosted: true,
    icon: 'star',
    category: 'business',
    defaultMode: 'dynamic',
  },
  email: {
    id: 'email',
    label: 'Email',
    description: 'Open a pre-filled email.',
    modes: DYN,
    hosted: false,
    icon: 'mail',
    category: 'contact',
    defaultMode: 'dynamic',
  },
  sms: {
    id: 'sms',
    label: 'SMS',
    description: 'Open a pre-filled text message.',
    modes: DYN,
    hosted: false,
    icon: 'message',
    category: 'contact',
    defaultMode: 'dynamic',
  },
  phone: {
    id: 'phone',
    label: 'Phone',
    description: 'Call a number with one tap.',
    modes: DYN,
    hosted: false,
    icon: 'phone',
    category: 'contact',
    defaultMode: 'dynamic',
  },
  text: {
    id: 'text',
    label: 'Text',
    description: 'Show a short piece of plain text.',
    modes: BOTH,
    hosted: true,
    icon: 'type',
    category: 'media',
    defaultMode: 'static',
  },
  location: {
    id: 'location',
    label: 'Location',
    description: 'Open a place in the maps app.',
    modes: DYN,
    hosted: false,
    icon: 'map-pin',
    category: 'contact',
    defaultMode: 'dynamic',
  },
  whatsapp: {
    id: 'whatsapp',
    label: 'WhatsApp',
    description: 'Start a WhatsApp chat with a message.',
    modes: DYN,
    hosted: false,
    icon: 'message-circle',
    category: 'contact',
    defaultMode: 'dynamic',
  },
};

export const STATIC_TYPE_IDS = QR_TYPE_IDS.filter((t) => QR_TYPES[t].modes.includes('static'));
export const DYNAMIC_TYPE_IDS = QR_TYPE_IDS.filter((t) => QR_TYPES[t].modes.includes('dynamic'));

export function isQrTypeId(value: unknown): value is QrTypeId {
  return typeof value === 'string' && (QR_TYPE_IDS as readonly string[]).includes(value);
}

export function isModeAllowed(type: QrTypeId, mode: QrMode): boolean {
  return QR_TYPES[type].modes.includes(mode);
}

/**
 * Link types that could be static until 2026-09-27. Their existing static codes keep working (a printed pattern can't
 * change, and `encodeStaticPayload` still encodes them) and can still be listed, edited and downloaded, but new static
 * codes of these types can't be created (create / bulk / duplicate).
 */
export const LEGACY_STATIC_TYPE_IDS = [
  'url',
  'email',
  'sms',
  'phone',
  'location',
  'whatsapp',
] as const satisfies readonly QrTypeId[];

export function isLegacyStaticType(type: QrTypeId): boolean {
  return (LEGACY_STATIC_TYPE_IDS as readonly QrTypeId[]).includes(type);
}

/** Why a NEW code of `type` can't use `mode` (null = allowed). Used by the create schema and the duplicate route. */
export function modeProblem(type: QrTypeId, mode: QrMode): string | null {
  const meta = QR_TYPES[type];
  if (meta.modes.includes(mode)) return null;
  if (mode === 'static' && isLegacyStaticType(type)) {
    return `Static ${meta.label} codes can no longer be created. Create a dynamic code instead: you can change where it points at any time.`;
  }
  return `${meta.label} codes can only be ${meta.modes.join(' or ')}`;
}

/** Dynamic code of this type renders a landing page (vs. HTTP redirect). */
export function isHostedType(type: QrTypeId): boolean {
  return QR_TYPES[type].hosted;
}

// ───────────────────────── field helpers ─────────────────────────

const text = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters`);
const requiredText = (max: number, message = 'This field is required') =>
  z.string().trim().min(1, message).max(max, `Keep it under ${max} characters`);

const URL_MESSAGE = 'Enter a valid web address, e.g. https://example.com';

/** Scheme added when missing, host canonicalised (see canonicalizeUrlHost): the stored URL names its real host. */
const cleanHttpUrl = (v: string) => canonicalizeUrlHost(normalizeUrl(v));

const httpUrl = (message = URL_MESSAGE) =>
  z
    .string()
    .trim()
    .min(1, message)
    .max(MAX_URL_LENGTH)
    .transform(cleanHttpUrl)
    .refine(isSafeHttpUrl, message);

/** Optional URL: '' allowed (= none). */
const optionalHttpUrl = (message = URL_MESSAGE) =>
  z
    .string()
    .trim()
    .max(MAX_URL_LENGTH)
    .transform((v) => (v ? cleanHttpUrl(v) : ''))
    .refine((v) => v === '' || isSafeHttpUrl(v), message)
    .optional();

/** http(s), mailto: or tel: (link-list buttons). */
const linkUrl = z
  .string()
  .trim()
  .min(1, URL_MESSAGE)
  .max(MAX_URL_LENGTH)
  .transform((v) => (/^(mailto|tel):/i.test(v) ? v : cleanHttpUrl(v)))
  .refine(isSafeLinkUrl, 'Enter a web address, mailto: or tel: link');

const phone = z
  .string()
  .trim()
  .min(3, 'Enter a phone number')
  .max(32)
  .regex(/^\+?[0-9()\-.\s]{3,32}$/, 'Use digits, spaces and an optional leading +');

const email = z.string().trim().max(254).pipe(z.email('Enter a valid email address'));

/** R2 key, e.g. `o/<orgId>/<id>.pdf`. The worker additionally checks the org prefix. */
export const fileKey = z
  .string()
  .trim()
  .min(1, 'Upload a file')
  .max(300)
  .regex(/^[A-Za-z0-9][A-Za-z0-9/_.-]*$/, 'Invalid file reference')
  .refine((k) => !k.includes('..'), 'Invalid file reference');

const themeColor = hexColor.optional();

/** `YYYY-MM-DD`, or '' for none. */
const optionalDate = z
  .string()
  .trim()
  .regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Use YYYY-MM-DD')
  .optional();

/** `YYYY-MM-DD` (all-day) or `YYYY-MM-DDTHH:MM[:SS]` (floating local time) or full ISO with Z/offset. */
const EVENT_DT_REGEX = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const eventDateTime = z
  .string()
  .trim()
  .regex(EVENT_DT_REGEX, 'Use a date like 2026-05-01 or 2026-05-01T19:00');

// ───────────────────────── content schemas ─────────────────────────

export const UrlContentSchema = z.object({ url: httpUrl() });

export const VCardAddressSchema = z.object({
  street: text(200).optional(),
  city: text(100).optional(),
  region: text(100).optional(),
  postcode: text(20).optional(),
  country: text(100).optional(),
});

export const VCardContentSchema = z.object({
  firstName: requiredText(100, 'First name is required'),
  lastName: text(100).optional(),
  org: text(120).optional(),
  title: text(120).optional(),
  phones: z
    .array(z.object({ label: text(30).optional(), number: phone }))
    .max(5)
    .default([]),
  emails: z
    .array(z.object({ label: text(30).optional(), email }))
    .max(5)
    .default([]),
  website: optionalHttpUrl(),
  address: VCardAddressSchema.optional(),
  note: text(500).optional(),
  photoKey: fileKey.optional(),
  theme: themeColor,
});

export const PdfContentSchema = z.object({
  fileKey,
  fileName: requiredText(200, 'File name is required'),
  title: text(120).optional(),
  description: text(1000).optional(),
  buttonLabel: text(40).optional(),
  theme: themeColor,
});

export const MenuItemSchema = z.object({
  name: requiredText(120, 'Item name is required'),
  description: text(300).optional(),
  /** Free text so "12 / 18" or "market price" work. */
  price: text(20).optional(),
  tags: z.array(requiredText(24)).max(8).optional(),
});

export const MenuSectionSchema = z.object({
  name: requiredText(80, 'Section name is required'),
  items: z.array(MenuItemSchema).max(100),
});

export const MenuContentSchema = z.object({
  businessName: requiredText(120, 'Business name is required'),
  title: text(120).optional(),
  hours: text(300).optional(),
  sections: z.array(MenuSectionSchema).min(1, 'Add at least one section').max(30),
  phone: phone.optional().or(z.literal('')),
  mapsUrl: optionalHttpUrl(),
  /** Currency code or symbol shown before prices, e.g. "EUR" or "€". */
  currency: text(8).optional(),
  logoKey: fileKey.optional(),
  theme: themeColor,
});

export const LinksContentSchema = z.object({
  title: requiredText(120, 'Title is required'),
  bio: text(300).optional(),
  avatarKey: fileKey.optional(),
  links: z
    .array(z.object({ label: requiredText(80, 'Button label is required'), url: linkUrl }))
    .min(1, 'Add at least one link')
    .max(50),
  theme: themeColor,
});

export const WIFI_ENCRYPTIONS = ['WPA', 'WEP', 'nopass'] as const;

export const WifiContentSchema = z
  .object({
    ssid: requiredText(32, 'Network name is required'),
    password: z.string().max(63, 'WiFi passwords are at most 63 characters').optional(),
    encryption: z.enum(WIFI_ENCRYPTIONS).default('WPA'),
    hidden: z.boolean().optional(),
  })
  .refine((w) => w.encryption === 'nopass' || !!w.password, {
    message: 'Enter the WiFi password (or choose "No password")',
    path: ['password'],
  });

export const SOCIAL_NETWORKS = [
  'instagram',
  'facebook',
  'tiktok',
  'x',
  'linkedin',
  'youtube',
  'pinterest',
  'snapchat',
  'threads',
  'whatsapp',
  'telegram',
  'github',
  'discord',
  'twitch',
  'spotify',
  'website',
  'other',
] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export const SOCIAL_NETWORK_LABELS: Record<SocialNetwork, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  x: 'X (Twitter)',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
  snapchat: 'Snapchat',
  threads: 'Threads',
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  github: 'GitHub',
  discord: 'Discord',
  twitch: 'Twitch',
  spotify: 'Spotify',
  website: 'Website',
  other: 'Other',
};

export const SocialContentSchema = z.object({
  title: requiredText(120, 'Title is required'),
  bio: text(300).optional(),
  avatarKey: fileKey.optional(),
  profiles: z
    .array(z.object({ network: z.enum(SOCIAL_NETWORKS), url: httpUrl() }))
    .min(1, 'Add at least one profile')
    .max(20),
  theme: themeColor,
});

export const AppStoreContentSchema = z
  .object({
    appName: requiredText(120, 'App name is required'),
    description: text(300).optional(),
    iconKey: fileKey.optional(),
    iosUrl: optionalHttpUrl(),
    androidUrl: optionalHttpUrl(),
    /** Desktop / unknown devices (otherwise a page with both store buttons is shown). */
    fallbackUrl: optionalHttpUrl(),
    theme: themeColor,
  })
  .refine((a) => !!(a.iosUrl || a.androidUrl || a.fallbackUrl), {
    message: 'Add at least one store link',
    path: ['iosUrl'],
  });

export const ImagesContentSchema = z.object({
  title: requiredText(120, 'Title is required'),
  description: text(1000).optional(),
  imageKeys: z.array(fileKey).min(1, 'Add at least one image').max(20, 'Up to 20 images'),
  theme: themeColor,
});

export const VideoContentSchema = z
  .object({
    title: requiredText(120, 'Title is required'),
    description: text(1000).optional(),
    /** YouTube or Vimeo URL. */
    videoUrl: optionalHttpUrl().refine((v) => !v || !!parseVideoEmbed(v), 'Use a YouTube or Vimeo link'),
    /** Uploaded MP4 (purpose `video`). */
    fileKey: fileKey.optional(),
    theme: themeColor,
  })
  .refine((v) => !!(v.videoUrl || v.fileKey), {
    message: 'Add a YouTube/Vimeo link or upload a video',
    path: ['videoUrl'],
  });

export const Mp3ContentSchema = z.object({
  title: requiredText(120, 'Title is required'),
  artist: text(120).optional(),
  fileKey,
  coverKey: fileKey.optional(),
  theme: themeColor,
});

export const CouponContentSchema = z.object({
  businessName: requiredText(120, 'Business name is required'),
  headline: requiredText(120, 'Headline is required'),
  description: text(500).optional(),
  code: text(40).optional(),
  /** `YYYY-MM-DD`. */
  expiresOn: optionalDate,
  terms: text(1000).optional(),
  buttonLabel: text(40).optional(),
  buttonUrl: optionalHttpUrl(),
  theme: themeColor,
});

export const EventContentSchema = z
  .object({
    title: requiredText(120, 'Event title is required'),
    /** Local wall time (`2026-07-18T18:00`, interpreted in `tz`), an all-day date, or ISO with Z/offset. */
    start: eventDateTime,
    end: eventDateTime.optional().or(z.literal('')),
    /**
     * IANA time zone of `start`/`end` wall times (e.g. the creator's `Intl.DateTimeFormat().resolvedOptions().timeZone`).
     * With it, calendar payloads use UTC (`20260718T160000Z`); without it they stay floating local times.
     */
    tz: z.string().trim().max(64).refine(isValidTimeZone, 'Unknown time zone').optional(),
    location: text(200).optional(),
    description: text(1000).optional(),
    url: optionalHttpUrl(),
    theme: themeColor,
  })
  .refine((e) => !e.end || eventInstant(e.end, e.tz) >= eventInstant(e.start, e.tz), {
    message: 'The end must be after the start',
    path: ['end'],
  });

export const FeedbackContentSchema = z.object({
  businessName: requiredText(120, 'Business name is required'),
  question: requiredText(200, 'Question is required'),
  thankYou: text(200).optional(),
  askEmail: z.boolean().optional(),
  theme: themeColor,
});

export const EmailContentSchema = z.object({
  to: email,
  subject: text(200).optional(),
  body: text(1000).optional(),
});

export const SmsContentSchema = z.object({
  number: phone,
  message: text(500).optional(),
});

export const PhoneContentSchema = z.object({ number: phone });

export const TextContentSchema = z.object({
  text: requiredText(2000, 'Enter some text'),
  theme: themeColor,
});

export const LocationContentSchema = z
  .object({
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    /** Address or place name. */
    query: text(200).optional(),
  })
  .refine((l) => (l.lat !== undefined && l.lng !== undefined) || !!l.query, {
    message: 'Enter an address or coordinates',
    path: ['query'],
  });

export const WhatsAppContentSchema = z.object({
  number: phone.refine((n) => digitsOnly(n).length >= 7, 'Use the full number with country code'),
  message: text(500).optional(),
});

export const contentSchemas = {
  url: UrlContentSchema,
  vcard: VCardContentSchema,
  pdf: PdfContentSchema,
  menu: MenuContentSchema,
  links: LinksContentSchema,
  wifi: WifiContentSchema,
  social: SocialContentSchema,
  appstore: AppStoreContentSchema,
  images: ImagesContentSchema,
  video: VideoContentSchema,
  mp3: Mp3ContentSchema,
  coupon: CouponContentSchema,
  event: EventContentSchema,
  feedback: FeedbackContentSchema,
  email: EmailContentSchema,
  sms: SmsContentSchema,
  phone: PhoneContentSchema,
  text: TextContentSchema,
  location: LocationContentSchema,
  whatsapp: WhatsAppContentSchema,
} as const satisfies Record<QrTypeId, z.ZodType>;

/** Parsed (output) content per type. */
export type QrContentMap = { [K in QrTypeId]: z.output<(typeof contentSchemas)[K]> };
/** Form (input) content per type — what clients build before validation. */
export type QrContentInputMap = { [K in QrTypeId]: z.input<(typeof contentSchemas)[K]> };
export type QrContent = QrContentMap[QrTypeId];

export type UrlContent = QrContentMap['url'];
export type VCardContent = QrContentMap['vcard'];
export type PdfContent = QrContentMap['pdf'];
export type MenuContent = QrContentMap['menu'];
export type LinksContent = QrContentMap['links'];
export type WifiContent = QrContentMap['wifi'];
export type SocialContent = QrContentMap['social'];
export type AppStoreContent = QrContentMap['appstore'];
export type ImagesContent = QrContentMap['images'];
export type VideoContent = QrContentMap['video'];
export type Mp3Content = QrContentMap['mp3'];
export type CouponContent = QrContentMap['coupon'];
export type EventContent = QrContentMap['event'];
export type FeedbackContent = QrContentMap['feedback'];
export type EmailContent = QrContentMap['email'];
export type SmsContent = QrContentMap['sms'];
export type PhoneContent = QrContentMap['phone'];
export type TextContent = QrContentMap['text'];
export type LocationContent = QrContentMap['location'];
export type WhatsAppContent = QrContentMap['whatsapp'];

/**
 * Validates `content` for `type`. Throws a ZodError whose issue paths are prefixed with `content`
 * (so API validation errors read `content.url`, `content.phones.0.number`, …).
 * Uses ZodRealError (a real Error subclass): zod v4's plain ZodError is not an Error, and Hono only routes Error
 * instances to app.onError.
 */
export function parseContent<T extends QrTypeId>(type: T, content: unknown): QrContentMap[T] {
  const schema = contentSchemas[type] as unknown as z.ZodType<QrContentMap[T]>;
  const r = schema.safeParse(content);
  if (r.success) return r.data;
  throw new z.ZodRealError(r.error.issues.map((i) => ({ ...i, path: ['content', ...i.path] })));
}

/** Non-throwing variant. */
export function safeParseContent<T extends QrTypeId>(type: T, content: unknown) {
  return (contentSchemas[type] as unknown as z.ZodType<QrContentMap[T]>).safeParse(content);
}

// ───────────────────────── static payload encoders ─────────────────────────

/** Escapes `\ ; , : "` with a backslash (WIFI: and MECARD: formats). */
export function escapeMeCard(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

/** vCard 3.0 / iCalendar TEXT escaping: backslash, semicolon, comma and newlines. */
export function escapeVText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Normalises a phone number for tel:/SMSTO: (keeps digits and a leading +). */
export function normalizePhone(number: string): string {
  return digitsOnly(number, true);
}

function nonEmpty(v: string | undefined | null): v is string {
  return typeof v === 'string' && v.trim() !== '';
}

function telType(label?: string): string {
  const l = (label ?? '').toLowerCase();
  if (/mob|cell|handy/.test(l)) return 'CELL';
  if (/work|office|business/.test(l)) return 'WORK';
  if (/home|private/.test(l)) return 'HOME';
  if (/fax/.test(l)) return 'FAX';
  return 'VOICE';
}

export interface VCardOptions {
  /** Absolute photo URL (downloads only; never embedded in static QR codes). */
  photoUrl?: string;
  /** Line separator; vCard spec says CRLF. */
  newline?: string;
}

/** vCard 3.0 text (used for static QR payloads and the `/:slug/contact.vcf` download). */
export function buildVCard(c: VCardContent, opts: VCardOptions = {}): string {
  const nl = opts.newline ?? '\r\n';
  const first = c.firstName.trim();
  const last = (c.lastName ?? '').trim();
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:${escapeVText(last)};${escapeVText(first)};;;`,
    `FN:${escapeVText([first, last].filter(Boolean).join(' '))}`,
  ];
  if (nonEmpty(c.org)) lines.push(`ORG:${escapeVText(c.org)}`);
  if (nonEmpty(c.title)) lines.push(`TITLE:${escapeVText(c.title)}`);
  for (const p of c.phones ?? []) lines.push(`TEL;TYPE=${telType(p.label)}:${normalizePhone(p.number)}`);
  for (const e of c.emails ?? []) {
    const extra = /work/i.test(e.label ?? '') ? ',WORK' : /home/i.test(e.label ?? '') ? ',HOME' : '';
    lines.push(`EMAIL;TYPE=INTERNET${extra}:${e.email}`);
  }
  if (nonEmpty(c.website)) lines.push(`URL:${c.website}`);
  const a = c.address;
  if (a && [a.street, a.city, a.region, a.postcode, a.country].some(nonEmpty)) {
    const parts = [a.street, a.city, a.region, a.postcode, a.country].map((v) => escapeVText(v ?? ''));
    lines.push(`ADR;TYPE=WORK:;;${parts.join(';')}`);
  }
  if (nonEmpty(c.note)) lines.push(`NOTE:${escapeVText(c.note)}`);
  if (opts.photoUrl && isSafeHttpUrl(opts.photoUrl)) lines.push(`PHOTO;VALUE=URI:${opts.photoUrl}`);
  lines.push('END:VCARD');
  return lines.join(nl);
}

/** Compact MECARD (smaller QR than vCard; fewer fields). */
export function buildMeCard(c: VCardContent): string {
  const parts: string[] = [];
  const last = (c.lastName ?? '').trim();
  parts.push(`N:${escapeMeCard(last ? `${last},${c.firstName.trim()}` : c.firstName.trim())}`);
  if (nonEmpty(c.org)) parts.push(`ORG:${escapeMeCard(c.org)}`);
  for (const p of c.phones ?? []) parts.push(`TEL:${normalizePhone(p.number)}`);
  for (const e of c.emails ?? []) parts.push(`EMAIL:${escapeMeCard(e.email)}`);
  if (nonEmpty(c.website)) parts.push(`URL:${escapeMeCard(c.website)}`);
  const a = c.address;
  if (a && [a.street, a.city, a.region, a.postcode, a.country].some(nonEmpty)) {
    const adr = [a.street, a.postcode, a.city, a.region, a.country].filter(nonEmpty).join(', ');
    parts.push(`ADR:${escapeMeCard(adr)}`);
  }
  if (nonEmpty(c.note)) parts.push(`NOTE:${escapeMeCard(c.note)}`);
  return `MECARD:${parts.join(';')};;`;
}

const LOCAL_DT_REGEX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,3})?$/;

/**
 * Epoch ms of an event date string: offsets/Z are absolute; wall times use `tz` when given (else the runtime's
 * local zone); all-day dates are UTC midnight. NaN when unparseable.
 */
export function eventInstant(value: string, tz?: string | null): number {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Date.parse(`${v}T00:00:00Z`);
  const m = v.match(LOCAL_DT_REGEX);
  if (m && tz && isValidTimeZone(tz)) {
    return zonedTimeToUtc(
      { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: +(m[6] ?? 0) },
      tz,
    );
  }
  return Date.parse(v);
}

function toIcsUtc(ts: number): string {
  return new Date(ts)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/**
 * iCalendar date/time value for an event string (see EventContentSchema):
 * - `YYYY-MM-DD` → all-day `YYYYMMDD` (VALUE=DATE);
 * - ISO with Z/offset, or a wall time with a valid `tz` → UTC basic format `YYYYMMDDTHHMMSSZ`;
 * - a wall time without `tz` → floating local time `YYYYMMDDTHHMMSS` (the scanner's own time zone).
 */
export function formatIcsDate(value: string, tz?: string | null): { value: string; allDay: boolean } {
  const v = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { value: v.replace(/-/g, ''), allDay: true };
  if (/(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    const ts = Date.parse(v);
    if (!Number.isNaN(ts)) return { value: toIcsUtc(ts), allDay: false };
  }
  const m = v.match(LOCAL_DT_REGEX);
  if (!m) return { value: v.replace(/[-:]/g, ''), allDay: false };
  if (tz && isValidTimeZone(tz)) {
    const ts = eventInstant(v, tz);
    if (!Number.isNaN(ts)) return { value: toIcsUtc(ts), allDay: false };
  }
  return { value: `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6] ?? '00'}`, allDay: false };
}

function icsDateLine(name: 'DTSTART' | 'DTEND', value: string, tz?: string | null): string {
  const d = formatIcsDate(value, tz);
  return d.allDay ? `${name};VALUE=DATE:${d.value}` : `${name}:${d.value}`;
}

/** `YYYYMMDD` + 1 day (month / year roll-over via Date.UTC). */
function nextIcsDay(yyyymmdd: string): string {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10).replace(/-/g, '');
}

/**
 * DTEND line. The form's end date of an all-day event is INCLUSIVE ("July 18 – July 20" = three days), but RFC 5545
 * DTEND is EXCLUSIVE, so an all-day end is written as the day after; an all-day event with no end (or end = start) gets
 * start + 1 day (a one-day event, never a zero-length one). Timed values are unchanged.
 */
function icsEndLine(c: Pick<EventContent, 'start' | 'end' | 'tz'>): string | null {
  const start = formatIcsDate(c.start, c.tz);
  const end = nonEmpty(c.end) ? formatIcsDate(c.end, c.tz) : null;
  if (start.allDay && /^\d{8}$/.test(start.value)) {
    const last = end?.allDay && /^\d{8}$/.test(end.value) && end.value > start.value ? end.value : start.value;
    return `DTEND;VALUE=DATE:${nextIcsDay(last)}`;
  }
  return nonEmpty(c.end) ? icsDateLine('DTEND', c.end, c.tz) : null;
}

/** BEGIN:VEVENT … END:VEVENT block (static QR payload). */
export function buildVEvent(c: EventContent, opts: { newline?: string; extraLines?: string[] } = {}): string {
  const nl = opts.newline ?? '\r\n';
  const lines = [
    'BEGIN:VEVENT',
    ...(opts.extraLines ?? []),
    `SUMMARY:${escapeVText(c.title)}`,
    icsDateLine('DTSTART', c.start, c.tz),
  ];
  const endLine = icsEndLine(c);
  if (endLine) lines.push(endLine);
  if (nonEmpty(c.location)) lines.push(`LOCATION:${escapeVText(c.location)}`);
  if (nonEmpty(c.description)) lines.push(`DESCRIPTION:${escapeVText(c.description)}`);
  if (nonEmpty(c.url)) lines.push(`URL:${c.url}`);
  lines.push('END:VEVENT');
  return lines.join(nl);
}

/** Full VCALENDAR document for `.ics` downloads. */
export function buildICalendar(
  c: EventContent,
  opts: { uid: string; now?: number; prodId?: string },
): string {
  const stamp = new Date(opts.now ?? Date.now())
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${opts.prodId ?? '-//QRForge//Event//EN'}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    buildVEvent(c, { extraLines: [`UID:${opts.uid}`, `DTSTAMP:${stamp}`] }),
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** `WIFI:T:WPA;S:<ssid>;P:<password>;H:true;;` with `\ ; , : "` escaped. */
export function buildWifi(c: WifiContent): string {
  const parts = [`T:${c.encryption}`, `S:${escapeMeCard(c.ssid)}`];
  if (c.encryption !== 'nopass' && c.password) parts.push(`P:${escapeMeCard(c.password)}`);
  if (c.hidden) parts.push('H:true');
  return `WIFI:${parts.join(';')};;`;
}

/** `mailto:` with RFC 6068 encoding of subject/body. */
export function buildMailto(c: EmailContent): string {
  const params: string[] = [];
  if (nonEmpty(c.subject)) params.push(`subject=${encodeURIComponent(c.subject)}`);
  if (nonEmpty(c.body)) params.push(`body=${encodeURIComponent(c.body)}`);
  const to = encodeURIComponent(c.to.trim()).replace(/%40/g, '@');
  return `mailto:${to}${params.length ? `?${params.join('&')}` : ''}`;
}

/** `https://wa.me/<digits>?text=…` */
export function buildWhatsAppUrl(c: WhatsAppContent): string {
  const base = `https://wa.me/${digitsOnly(c.number)}`;
  return nonEmpty(c.message) ? `${base}?text=${encodeURIComponent(c.message)}` : base;
}

/** `geo:` URI (static). */
export function buildGeoUri(c: LocationContent): string {
  if (c.lat !== undefined && c.lng !== undefined) {
    const base = `geo:${c.lat},${c.lng}`;
    return nonEmpty(c.query) ? `${base}?q=${encodeURIComponent(c.query)}` : base;
  }
  return `geo:0,0?q=${encodeURIComponent(c.query ?? '')}`;
}

/** Google Maps URL (dynamic redirect). */
export function buildMapsUrl(c: LocationContent): string {
  const q = c.lat !== undefined && c.lng !== undefined ? `${c.lat},${c.lng}` : (c.query ?? '');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

export interface StaticPayloadOptions {
  /** vCard encoding for static contact codes (default 'vcard' 3.0). */
  vcardFormat?: 'vcard' | 'mecard';
}

/**
 * The string encoded into a STATIC QR code. Throws for types that never had a static mode. The link types of
 * LEGACY_STATIC_TYPE_IDS still encode: new static codes of them can't be created, but existing ones keep their payload.
 * Pass parsed content (see `parseContent`).
 */
export function encodeStaticPayload<T extends QrTypeId>(
  type: T,
  content: QrContentMap[T],
  opts: StaticPayloadOptions = {},
): string {
  switch (type) {
    case 'url':
      return normalizeUrl((content as UrlContent).url);
    case 'vcard': {
      const c = content as VCardContent;
      return opts.vcardFormat === 'mecard' ? buildMeCard(c) : buildVCard(c);
    }
    case 'wifi':
      return buildWifi(content as WifiContent);
    case 'event':
      return buildVEvent(content as EventContent);
    case 'email':
      return buildMailto(content as EmailContent);
    case 'sms': {
      const c = content as SmsContent;
      return `SMSTO:${normalizePhone(c.number)}:${c.message ?? ''}`;
    }
    case 'phone':
      return `tel:${normalizePhone((content as PhoneContent).number)}`;
    case 'text':
      return (content as TextContent).text;
    case 'location':
      return buildGeoUri(content as LocationContent);
    case 'whatsapp':
      return buildWhatsAppUrl(content as WhatsAppContent);
    default:
      throw new Error(`QR type "${type}" has no static mode`);
  }
}

/**
 * Redirect target of a DYNAMIC non-hosted code. Returns null for hosted types (they render a landing page).
 * UTM params are only added to the `url` type's http(s) destination.
 */
export function dynamicTargetUrl<T extends QrTypeId>(
  type: T,
  content: QrContentMap[T],
  utm?: UtmParams | null,
): string | null {
  switch (type) {
    case 'url':
      return appendUtm(normalizeUrl((content as UrlContent).url), utm);
    case 'email':
      return buildMailto(content as EmailContent);
    case 'sms': {
      const c = content as SmsContent;
      const n = normalizePhone(c.number);
      return nonEmpty(c.message) ? `sms:${n}?body=${encodeURIComponent(c.message)}` : `sms:${n}`;
    }
    case 'phone':
      return `tel:${normalizePhone((content as PhoneContent).number)}`;
    case 'location':
      return buildMapsUrl(content as LocationContent);
    case 'whatsapp':
      return buildWhatsAppUrl(content as WhatsAppContent);
    default:
      return null;
  }
}

/** App-store redirect by OS: null means "show the landing page with both buttons". */
export function appStoreTarget(c: AppStoreContent, os: 'iOS' | 'Android' | string): string | null {
  if (os === 'iOS' && nonEmpty(c.iosUrl)) return c.iosUrl;
  if (os === 'Android' && nonEmpty(c.androidUrl)) return c.androidUrl;
  if (os !== 'iOS' && os !== 'Android' && nonEmpty(c.fallbackUrl)) return c.fallbackUrl;
  return null;
}

// ───────────────────────── introspection helpers ─────────────────────────

type Loose = Record<string, unknown>;

/** Short human summary of where a code points (list rows, `CodeSummary.destination`). Never throws. */
export function destinationPreview(type: QrTypeId, content: unknown): string {
  const c = (content && typeof content === 'object' ? content : {}) as Loose;
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  switch (type) {
    case 'url':
      return s(c.url);
    case 'vcard':
      return [s(c.firstName), s(c.lastName)].filter(Boolean).join(' ') || 'Contact card';
    case 'pdf':
      return s(c.title) || s(c.fileName) || 'PDF';
    case 'menu':
      return s(c.businessName) || 'Menu';
    case 'links':
    case 'social':
      return s(c.title) || QR_TYPES[type].label;
    case 'wifi':
      return s(c.ssid) ? `Network: ${s(c.ssid)}` : 'WiFi';
    case 'appstore':
      return s(c.appName) || 'App';
    case 'images': {
      const n = Array.isArray(c.imageKeys) ? c.imageKeys.length : 0;
      return `${s(c.title) || 'Gallery'} · ${n} image${n === 1 ? '' : 's'}`;
    }
    case 'video':
      return s(c.title) || s(c.videoUrl) || 'Video';
    case 'mp3':
      return [s(c.title), s(c.artist)].filter(Boolean).join(' – ') || 'Audio';
    case 'coupon':
      return s(c.headline) || s(c.businessName) || 'Coupon';
    case 'event':
      return s(c.title) || 'Event';
    case 'feedback':
      return s(c.question) || 'Feedback';
    case 'email':
      return s(c.to);
    case 'sms':
    case 'phone':
    case 'whatsapp':
      return s(c.number);
    case 'text':
      return truncate(s(c.text).replace(/\s+/g, ' '), 80);
    case 'location':
      return s(c.query) || (c.lat !== undefined && c.lng !== undefined ? `${c.lat}, ${c.lng}` : 'Location');
    default:
      return '';
  }
}

/** Every R2 key referenced by the content (to verify ownership / clean up). Never throws. */
export function fileKeysOf(type: QrTypeId, content: unknown): string[] {
  const c = (content && typeof content === 'object' ? content : {}) as Loose;
  const keys: unknown[] = [];
  switch (type) {
    case 'vcard':
      keys.push(c.photoKey);
      break;
    case 'pdf':
      keys.push(c.fileKey);
      break;
    case 'menu':
      keys.push(c.logoKey);
      break;
    case 'links':
    case 'social':
      keys.push(c.avatarKey);
      break;
    case 'appstore':
      keys.push(c.iconKey);
      break;
    case 'images':
      if (Array.isArray(c.imageKeys)) keys.push(...c.imageKeys);
      break;
    case 'video':
      keys.push(c.fileKey);
      break;
    case 'mp3':
      keys.push(c.fileKey, c.coverKey);
      break;
    default:
      break;
  }
  return keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
}

/** Every http(s) destination inside the content (for safety checks). Never throws. */
export function destinationUrlsOf(type: QrTypeId, content: unknown): string[] {
  const c = (content && typeof content === 'object' ? content : {}) as Loose;
  const urls: unknown[] = [];
  switch (type) {
    case 'url':
      urls.push(c.url);
      break;
    case 'vcard':
      urls.push(c.website);
      break;
    case 'menu':
      urls.push(c.mapsUrl);
      break;
    case 'links':
      if (Array.isArray(c.links)) urls.push(...c.links.map((l: Loose) => l?.url));
      break;
    case 'social':
      if (Array.isArray(c.profiles)) urls.push(...c.profiles.map((p: Loose) => p?.url));
      break;
    case 'appstore':
      urls.push(c.iosUrl, c.androidUrl, c.fallbackUrl);
      break;
    case 'video':
      urls.push(c.videoUrl);
      break;
    case 'coupon':
      urls.push(c.buttonUrl);
      break;
    case 'event':
      urls.push(c.url);
      break;
    default:
      break;
  }
  return urls.filter((u): u is string => typeof u === 'string' && /^https?:/i.test(u.trim()));
}

// ───────────────────────── samples ─────────────────────────

/** Valid example content for every type (placeholders, previews, tests). */
export const QR_TYPE_SAMPLES: QrContentInputMap = {
  url: { url: 'https://example.com/spring-menu' },
  vcard: {
    firstName: 'Ann',
    lastName: 'Kowalski',
    org: 'Kowalski & Co',
    title: 'Owner',
    phones: [{ label: 'mobile', number: '+1 555 010 0200' }],
    emails: [{ label: 'work', email: 'ann@example.com' }],
    website: 'https://example.com',
    address: { street: '12 Market St', city: 'Springfield', region: 'IL', postcode: '62701', country: 'USA' },
    note: 'Call me any time',
  },
  pdf: { fileKey: 'o/sample/brochure.pdf', fileName: 'brochure.pdf', title: 'Spring brochure' },
  menu: {
    businessName: 'Cafe Aurora',
    title: 'Spring menu',
    hours: 'Mon–Sat 8:00–22:00',
    currency: '$',
    sections: [
      {
        name: 'Breakfast',
        items: [
          { name: 'Shakshuka', description: 'Eggs, tomato, peppers', price: '12.50', tags: ['vegetarian'] },
          { name: 'Granola bowl', price: '8.00' },
        ],
      },
    ],
  },
  links: {
    title: 'Cafe Aurora',
    bio: 'Neighbourhood cafe since 2012',
    links: [
      { label: 'Book a table', url: 'https://example.com/book' },
      { label: 'Email us', url: 'mailto:hello@example.com' },
    ],
  },
  wifi: { ssid: 'Aurora Guest', password: 'coffee;time', encryption: 'WPA' },
  social: {
    title: 'Cafe Aurora',
    profiles: [
      { network: 'instagram', url: 'https://instagram.com/cafeaurora' },
      { network: 'facebook', url: 'https://facebook.com/cafeaurora' },
    ],
  },
  appstore: {
    appName: 'Aurora Rewards',
    iosUrl: 'https://apps.apple.com/app/id123456789',
    androidUrl: 'https://play.google.com/store/apps/details?id=com.example.aurora',
  },
  images: { title: 'Our space', imageKeys: ['o/sample/photo-1.jpg', 'o/sample/photo-2.jpg'] },
  video: { title: 'How we roast', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  mp3: { title: 'Episode 1', artist: 'Aurora Podcast', fileKey: 'o/sample/episode-1.mp3' },
  coupon: {
    businessName: 'Cafe Aurora',
    headline: '20 % off your next coffee',
    code: 'SPRING20',
    expiresOn: '2026-12-31',
  },
  event: {
    title: 'Summer fest',
    start: '2026-07-18T18:00',
    end: '2026-07-18T23:00',
    location: 'Market Square',
    description: 'Live music, food, fun',
  },
  feedback: { businessName: 'Cafe Aurora', question: 'How was your visit?', askEmail: true },
  email: { to: 'hello@example.com', subject: 'Table booking', body: 'Hi, I would like to book a table.' },
  sms: { number: '+1 555 010 0200', message: 'JOIN' },
  phone: { number: '+1 555 010 0200' },
  text: { text: 'Thanks for visiting Cafe Aurora!' },
  location: { query: 'Market Square, Springfield' },
  whatsapp: { number: '+1 555 010 0200', message: 'Hi! I have a question.' },
};
