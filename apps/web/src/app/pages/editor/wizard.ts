/**
 * Pure helpers for the new-code wizard (unit-tested): steps, quotas, default mode, name suggestions and mapping of
 * API validation errors back onto the form.
 */
import {
  QR_TYPES,
  destinationPreview,
  hostnameOf,
  isModeAllowed,
  normalizeUrl,
  truncate,
  type QrMode,
  type QrTypeId,
} from '@qrforge/shared';
import type { Me } from '@qrforge/shared/api';
import { onlyModeOf, staticOnlyForSentence } from '../../lib/codeModes';

export const WIZARD_STEPS = [
  { n: 1, label: 'Type' },
  { n: 2, label: 'Content' },
  { n: 3, label: 'Design' },
  { n: 4, label: 'Download' },
] as const;
export type WizardStep = (typeof WIZARD_STEPS)[number]['n'];

type QuotaSource = { plan: Pick<Me['plan'], 'limits' | 'plan'>; usage: Pick<Me['usage'], 'dynamicCodes' | 'staticCodes'> };

/** Codes of `mode` the workspace can still create; null = unlimited. */
export function remainingCodes(me: QuotaSource, mode: QrMode): number | null {
  const limit = mode === 'dynamic' ? me.plan.limits.dynamicCodes : me.plan.limits.staticCodes;
  const used = mode === 'dynamic' ? me.usage.dynamicCodes : me.usage.staticCodes;
  if (limit === null) return null;
  return Math.max(0, limit - used);
}

/** "48 of 50 left" / "Unlimited". */
export function quotaText(me: QuotaSource, mode: QrMode): string {
  const limit = mode === 'dynamic' ? me.plan.limits.dynamicCodes : me.plan.limits.staticCodes;
  const left = remainingCodes(me, mode);
  if (left === null || limit === null) return `Unlimited ${mode} codes`;
  return `${left.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} ${mode} codes left`;
}

/**
 * Mode to preselect: the type's default, unless that mode is used up while the other one is allowed and still
 * available (then the other one, so people aren't stopped for no reason). Types with one mode (every link type is
 * dynamic-only, WiFi is static-only) always get that mode.
 */
export function pickDefaultMode(type: QrTypeId, me: QuotaSource): QrMode {
  const only = onlyModeOf(type);
  if (only) return only;
  const preferred = QR_TYPES[type].defaultMode;
  const other: QrMode = preferred === 'dynamic' ? 'static' : 'dynamic';
  if (remainingCodes(me, preferred) === 0 && isModeAllowed(type, other) && remainingCodes(me, other) !== 0) {
    return other;
  }
  return preferred;
}

/** The mode a type's code will really be created in (a mode the type doesn't allow is replaced by its only one). */
export function effectiveMode(type: QrTypeId, mode: QrMode): QrMode {
  return isModeAllowed(type, mode) ? mode : (onlyModeOf(type) ?? QR_TYPES[type].defaultMode);
}

/** The two choices in "Static or dynamic?" (types with both modes: vCard, event, text). */
export const MODE_COPY: Record<QrMode, { title: string; body: string }> = {
  dynamic: {
    title: 'Dynamic',
    body: 'Change the content at any time, even after printing, and see how many people scan it. Works while your plan is active.',
  },
  static: {
    title: 'Static',
    body: 'The content is stored inside the code, so scanning it never reaches our servers and nobody can switch it off. You cannot change it or count scans.',
  },
};

/**
 * Why WiFi codes are static, honestly: scanning never goes through our servers (the phone joins the network straight
 * from the pattern), but the network name and password ARE saved with the code in the workspace (and in the data
 * export), so the code can be downloaded again.
 */
export const WIFI_STATIC_BODY =
  'Scanning it never goes through our servers, so the code keeps working even if your plan ends. The network name and password are saved with the code in your workspace, so you can download it again later.';

export interface SingleModeInfo {
  mode: QrMode;
  /** "Website URL codes are dynamic". */
  title: string;
  body: string;
  /** Why there is no static option ("Static codes are only available for WiFi, vCard, event and text codes."). */
  note: string | null;
}

/**
 * For a type with only one mode, what the wizard says instead of asking "Static or dynamic?"; null when people can
 * choose. Link types (url, email, sms, phone, location, whatsapp) are dynamic-only since 2026-09-27.
 */
export function singleModeInfo(type: QrTypeId): SingleModeInfo | null {
  const mode = onlyModeOf(type);
  if (!mode) return null;
  const meta = QR_TYPES[type];
  if (mode === 'static') {
    return {
      mode,
      title: `${meta.label} codes are static`,
      body: type === 'wifi' ? WIFI_STATIC_BODY : MODE_COPY.static.body,
      note: null,
    };
  }
  return {
    mode,
    title: `${meta.label} codes are dynamic`,
    body: meta.hosted
      ? 'They open a page we host for you, so you can change it at any time without reprinting. Works while your plan is active.'
      : 'They open a short link, so you can change where they lead at any time without reprinting, and see how many people scan them. Works while your plan is active.',
    note: staticOnlyForSentence(),
  };
}

/** Name used when the user leaves the name empty ("example.com", "Cafe Aurora", "WiFi code"…). */
export function suggestName(type: QrTypeId, content: Record<string, unknown>): string {
  if (type === 'url' && typeof content.url === 'string' && content.url.trim()) {
    const host = hostnameOf(normalizeUrl(content.url.trim()));
    if (host) return truncate(host.replace(/^www\./, ''), 60);
  }
  const preview = destinationPreview(type, content).trim();
  const generic = new Set([QR_TYPES[type].label, 'Contact card', 'Gallery · 0 images', 'Location', 'WiFi']);
  if (preview && !generic.has(preview)) return truncate(preview.replace(/^Network: /, 'WiFi '), 60);
  return `${QR_TYPES[type].label} code`;
}

export interface MappedApiErrors {
  /** Content field errors keyed like the form (`links.0.url`). */
  content: Record<string, string>;
  name?: string;
  /** Short-link fields (custom domain / ending), shown next to those controls. */
  shortLink: { slug?: string; domainId?: string };
  /** Anything else (shown as a general message). */
  other: string[];
}

/** Splits `ApiError.fields` from POST /codes (`content.links.0.url`, `name`, `slug`, `design.frame.text`…). */
export function mapApiFieldErrors(fields: Record<string, string> | undefined | null): MappedApiErrors {
  const out: MappedApiErrors = { content: {}, shortLink: {}, other: [] };
  for (const [key, message] of Object.entries(fields ?? {})) {
    if (key === 'content') out.content._form = message;
    else if (key.startsWith('content.')) out.content[key.slice('content.'.length)] = message;
    else if (key === 'name') out.name = message;
    else if (key === 'slug' || key === 'domainId') out.shortLink[key] = message;
    else out.other.push(message);
  }
  return out;
}
