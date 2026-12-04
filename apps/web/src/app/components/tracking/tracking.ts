/**
 * UTM builder + tracking pixel form helpers (pure, unit-tested in apps/web/test/tracking.test.ts).
 * UTM tags only apply to Website URL codes (shared `dynamicTargetUrl`); pixels apply to every dynamic code.
 */
import {
  PixelsSchema,
  UtmSchema,
  appendUtm,
  isSafeHttpUrl,
  issuesToFields,
  normalizeUrl,
  type Pixels,
  type Utm,
} from '@qrforge/shared';

export const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
export type UtmKey = (typeof UTM_KEYS)[number];

export interface UtmFieldMeta {
  key: UtmKey;
  label: string;
  param: string;
  hint: string;
  placeholder: string;
  /** Common values offered in a datalist. */
  suggestions: string[];
}

export const UTM_FIELDS: UtmFieldMeta[] = [
  {
    key: 'source',
    label: 'Source',
    param: 'utm_source',
    hint: 'Where the code is placed.',
    placeholder: 'flyer',
    suggestions: ['qr_code', 'flyer', 'poster', 'menu', 'business_card', 'packaging', 'table_card'],
  },
  {
    key: 'medium',
    label: 'Medium',
    param: 'utm_medium',
    hint: 'The kind of channel.',
    placeholder: 'print',
    suggestions: ['qr', 'print', 'offline', 'event', 'direct_mail'],
  },
  {
    key: 'campaign',
    label: 'Campaign',
    param: 'utm_campaign',
    hint: 'Name of the promotion.',
    placeholder: 'spring_sale',
    suggestions: [],
  },
  {
    key: 'term',
    label: 'Term',
    param: 'utm_term',
    hint: 'Optional keyword.',
    placeholder: '',
    suggestions: [],
  },
  {
    key: 'content',
    label: 'Content',
    param: 'utm_content',
    hint: 'Optional, to tell versions apart.',
    placeholder: 'version_a',
    suggestions: [],
  },
];

export type UtmForm = Record<UtmKey, string>;

export interface TrackingFormState {
  utm: UtmForm;
  metaPixelId: string;
  googleTagId: string;
}

export function emptyUtmForm(): UtmForm {
  return { source: '', medium: '', campaign: '', term: '', content: '' };
}

/** Saved code tracking → form state. */
export function trackingToForm(
  utm: Utm | null | undefined,
  pixels: Pixels | null | undefined,
): TrackingFormState {
  const form = emptyUtmForm();
  for (const k of UTM_KEYS) form[k] = utm?.[k] ?? '';
  return { utm: form, metaPixelId: pixels?.metaPixelId ?? '', googleTagId: pixels?.googleTagId ?? '' };
}

/**
 * Destination URL with the UTM tags applied, as a scanner will land on it.
 * Returns null when `url` isn't a usable http(s) address. Tags already present in the URL are kept (they win).
 */
export function buildUtmPreviewUrl(url: string | null | undefined, utm: Partial<UtmForm>): string | null {
  if (!url || !url.trim()) return null;
  const normalized = normalizeUrl(url);
  if (!isSafeHttpUrl(normalized)) return null;
  return appendUtm(normalized, utm);
}

/** UTM keys already in the destination URL (ours are ignored for those). */
export function utmKeysInUrl(url: string | null | undefined): UtmKey[] {
  if (!url) return [];
  try {
    const u = new URL(normalizeUrl(url));
    return UTM_KEYS.filter((k) => u.searchParams.has(`utm_${k}`));
  } catch {
    return [];
  }
}

/** Lower-cases and replaces spaces with underscores — the usual UTM convention. */
export function tidyUtmValue(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '_');
}

export type TrackingInputResult =
  { ok: true; utm: Utm | null; pixels: Pixels | null } | { ok: false; errors: Record<string, string> };

/**
 * Validates the form and builds `{ utm, pixels }` for PATCH /codes/:id.
 * Empty groups become null (clears them). Error keys: `utm.<key>`, `pixels.metaPixelId`, `pixels.googleTagId`.
 * When `utmAllowed` is false (not a Website URL code) utm is always null.
 */
export function toTrackingInput(
  state: TrackingFormState,
  opts: { utmAllowed: boolean },
): TrackingInputResult {
  const errors: Record<string, string> = {};
  let utm: Utm | null = null;
  if (opts.utmAllowed) {
    const raw: Record<string, string | undefined> = {};
    for (const k of UTM_KEYS) raw[k] = state.utm[k].trim() || undefined;
    const r = UtmSchema.safeParse(raw);
    if (!r.success) {
      for (const [k, v] of Object.entries(issuesToFields(r.error.issues))) errors[`utm.${k}`] = v;
    } else if (Object.values(r.data).some(Boolean)) {
      utm = r.data;
    }
  }

  const pixelsRaw: Record<string, string | undefined> = {
    metaPixelId: state.metaPixelId.trim() || undefined,
    googleTagId: state.googleTagId.trim().toUpperCase() || undefined,
  };
  let pixels: Pixels | null = null;
  const p = PixelsSchema.safeParse(pixelsRaw);
  if (!p.success) {
    for (const [k, v] of Object.entries(issuesToFields(p.error.issues))) errors[`pixels.${k}`] = v;
  } else if (p.data.metaPixelId || p.data.googleTagId) {
    pixels = p.data;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, utm, pixels };
}
