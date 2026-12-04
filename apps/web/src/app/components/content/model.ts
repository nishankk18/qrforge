/**
 * Content form model (pure, unit-tested): default content per QR type, validation against the shared zod schemas
 * with dotted-path errors, and small immutable path helpers used by the forms.
 *
 * Form values are the schema INPUT shape (strings for text fields, '' for "empty"). A few things are cleaned up
 * before validation so the user is not punished for leftovers:
 * - completely empty optional rows (vCard phones/emails, menu items) are ignored — error paths still point at the
 *   row the user sees, because indices are mapped back;
 * - empty optional file keys / theme are dropped ('' is not a valid key);
 * - location coordinates typed as text are converted to numbers.
 */
import { contentSchemas, isValidTimeZone, type QrTypeId } from '@qrforge/shared';

export type Path = (string | number)[];
export type ContentValue = Record<string, unknown>;
export type FieldErrors = Record<string, string>;

// ───────────────────────── path helpers ─────────────────────────

/** `['links', 0, 'url']` → `links.0.url`. Empty path → `_form`. */
export function pathKey(path: readonly PropertyKey[]): string {
  return path.length ? path.map(String).join('.') : '_form';
}

/** Parses `links.0.url` into `['links', 0, 'url']`. */
export function parsePath(key: string): Path {
  return key.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

export function getIn(obj: unknown, path: string | Path): unknown {
  const parts = typeof path === 'string' ? parsePath(path) : path;
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
}

/** Immutable set. Creates objects/arrays along the way; `undefined` deletes an object key. */
export function setIn<T>(obj: T, path: string | Path, value: unknown): T {
  const parts = typeof path === 'string' ? parsePath(path) : path;
  if (parts.length === 0) return value as T;
  const [head, ...rest] = parts;
  const base: unknown = obj ?? (typeof head === 'number' ? [] : {});
  if (Array.isArray(base)) {
    const copy = base.slice();
    const next = setIn(copy[head as number], rest, value);
    copy[head as number] = next;
    return copy as T;
  }
  const copy: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  const next = rest.length ? setIn(copy[head as string], rest, value) : value;
  if (next === undefined) delete copy[head as string];
  else copy[head as string] = next;
  return copy as T;
}

/** Returns a copy of `list` with item `from` moved to `to` (clamped). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = list.slice();
  if (from < 0 || from >= copy.length) return copy;
  const target = Math.max(0, Math.min(copy.length - 1, to));
  const [item] = copy.splice(from, 1);
  copy.splice(target, 0, item);
  return copy;
}

export function removeItem<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Error for a path or any of its children (for row-level highlighting). */
export function errorsUnder(errors: FieldErrors | undefined, prefix: string): string[] {
  if (!errors) return [];
  return Object.entries(errors)
    .filter(([k]) => k === prefix || k.startsWith(`${prefix}.`))
    .map(([, v]) => v);
}

// ───────────────────────── defaults ─────────────────────────

/** The browser's IANA time zone (undefined when unknown). */
export function localTimeZone(): string | undefined {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : undefined;
  } catch {
    return undefined;
  }
}

/** Sensible empty/default content for a type (used when starting the wizard). Fresh objects every call. */
export function emptyContent(type: QrTypeId): ContentValue {
  switch (type) {
    case 'url':
      return { url: '' };
    case 'vcard':
      return {
        firstName: '',
        lastName: '',
        org: '',
        title: '',
        phones: [{ label: 'Mobile', number: '' }],
        emails: [{ label: 'Work', email: '' }],
        website: '',
        address: { street: '', city: '', region: '', postcode: '', country: '' },
        note: '',
      };
    case 'pdf':
      return { fileKey: '', fileName: '', title: '', description: '', buttonLabel: '' };
    case 'menu':
      return {
        businessName: '',
        title: '',
        hours: '',
        currency: '',
        sections: [{ name: '', items: [{ name: '', description: '', price: '' }] }],
        phone: '',
        mapsUrl: '',
      };
    case 'links':
      return { title: '', bio: '', links: [{ label: '', url: '' }] };
    case 'wifi':
      return { ssid: '', password: '', encryption: 'WPA', hidden: false };
    case 'social':
      return { title: '', bio: '', profiles: [{ network: 'instagram', url: '' }] };
    case 'appstore':
      return { appName: '', description: '', iosUrl: '', androidUrl: '', fallbackUrl: '' };
    case 'images':
      return { title: '', description: '', imageKeys: [] };
    case 'video':
      return { title: '', description: '', videoUrl: '' };
    case 'mp3':
      return { title: '', artist: '', fileKey: '' };
    case 'coupon':
      return {
        businessName: '',
        headline: '',
        description: '',
        code: '',
        expiresOn: '',
        terms: '',
        buttonLabel: '',
        buttonUrl: '',
      };
    case 'event': {
      const tz = localTimeZone();
      return { title: '', start: '', end: '', ...(tz ? { tz } : {}), location: '', description: '', url: '' };
    }
    case 'feedback':
      return {
        businessName: '',
        question: 'How was your visit?',
        thankYou: 'Thank you for your feedback.',
        askEmail: false,
      };
    case 'email':
      return { to: '', subject: '', body: '' };
    case 'sms':
      return { number: '', message: '' };
    case 'phone':
      return { number: '' };
    case 'text':
      return { text: '' };
    case 'location':
      return { query: '' };
    case 'whatsapp':
      return { number: '', message: '' };
    default: {
      const never: never = type;
      throw new Error(`Unknown QR type ${String(never)}`);
    }
  }
}

// ───────────────────────── validation ─────────────────────────

/** Keys that hold optional R2 file references (never valid as ''). */
const OPTIONAL_FILE_KEYS = ['photoKey', 'avatarKey', 'logoKey', 'iconKey', 'coverKey'] as const;

function isBlank(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.every(isBlank);
  return false;
}

/** A row where every field is blank (labels with defaults like "Mobile" don't count as content). */
function isBlankRow(row: unknown, ignore: string[] = []): boolean {
  if (!row || typeof row !== 'object') return true;
  return Object.entries(row as Record<string, unknown>).every(([k, v]) => ignore.includes(k) || isBlank(v));
}

interface Remap {
  /** Path of the array (e.g. ['phones'] or ['sections', 2, 'items']). */
  prefix: Path;
  /** newIndex → original index. */
  map: number[];
}

function pruneRows(
  value: ContentValue,
  prefix: Path,
  ignore: string[],
  remaps: Remap[],
): ContentValue {
  const list = getIn(value, prefix);
  if (!Array.isArray(list)) return value;
  const map: number[] = [];
  const kept = list.filter((row, i) => {
    const keep = !isBlankRow(row, ignore);
    if (keep) map.push(i);
    return keep;
  });
  if (kept.length === list.length) return value;
  remaps.push({ prefix, map });
  return setIn(value, prefix, kept);
}

function remapPath(path: Path, remaps: Remap[]): Path {
  const out = path.slice();
  for (const r of remaps) {
    if (out.length <= r.prefix.length) continue;
    if (!r.prefix.every((p, i) => out[i] === p)) continue;
    const idx = out[r.prefix.length];
    if (typeof idx === 'number' && r.map[idx] !== undefined) out[r.prefix.length] = r.map[idx];
  }
  return out;
}

function toNumberOrUndefined(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

/** Cleans form values into schema input (see file comment). Returns the remaps needed for error paths. */
export function prepareContent(type: QrTypeId, value: ContentValue): { input: ContentValue; remaps: Remap[] } {
  const remaps: Remap[] = [];
  let input: ContentValue = { ...value };

  for (const k of OPTIONAL_FILE_KEYS) if (isBlank(input[k])) delete input[k];
  if (isBlank(input.theme)) delete input.theme;

  switch (type) {
    case 'vcard':
      // Remap-aware pruning; later remaps are applied after earlier ones, prefixes differ so order is irrelevant.
      input = pruneRows(input, ['phones'], ['label'], remaps);
      input = pruneRows(input, ['emails'], ['label'], remaps);
      break;
    case 'menu': {
      const sections = Array.isArray(input.sections) ? input.sections : [];
      sections.forEach((_, i) => {
        input = pruneRows(input, ['sections', i, 'items'], [], remaps);
      });
      // Tags typed as text are split into a list.
      const cleaned = (Array.isArray(input.sections) ? input.sections : []).map((s) => {
        if (!s || typeof s !== 'object') return s;
        const sec = s as Record<string, unknown>;
        const items = Array.isArray(sec.items) ? sec.items : [];
        return {
          ...sec,
          items: items.map((it) => {
            if (!it || typeof it !== 'object') return it;
            const item = { ...(it as Record<string, unknown>) };
            if (Array.isArray(item.tags)) {
              const tags = (item.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean);
              if (tags.length) item.tags = tags;
              else delete item.tags;
            }
            return item;
          }),
        };
      });
      input.sections = cleaned;
      break;
    }
    case 'video':
      if (isBlank(input.fileKey)) delete input.fileKey;
      break;
    case 'event':
      if (isBlank(input.tz)) delete input.tz;
      break;
    case 'location': {
      const lat = toNumberOrUndefined(input.lat);
      const lng = toNumberOrUndefined(input.lng);
      if (lat === undefined) delete input.lat;
      else input.lat = lat;
      if (lng === undefined) delete input.lng;
      else input.lng = lng;
      break;
    }
    default:
      break;
  }
  return { input, remaps };
}

export type ValidateResult =
  | { ok: true; content: ContentValue }
  | { ok: false; errors: FieldErrors };

/**
 * Validates form content with the shared zod schema for `type`.
 * Success → parsed content (URLs normalised, colours upper-cased) ready for the API.
 * Failure → first error message per dotted path (`links.0.url`, `phones.1.number`, `_form` for root errors).
 */
export function validateContent(type: QrTypeId, value: ContentValue): ValidateResult {
  const { input, remaps } = prepareContent(type, value ?? {});
  const result = contentSchemas[type].safeParse(input);
  if (result.success) return { ok: true, content: result.data as ContentValue };
  const errors: FieldErrors = {};
  for (const issue of result.error.issues) {
    const key = pathKey(remapPath(issue.path as Path, remaps));
    if (!(key in errors)) errors[key] = issue.message;
  }
  return { ok: false, errors };
}

