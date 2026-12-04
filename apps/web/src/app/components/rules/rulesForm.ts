/**
 * Rules form state ↔ API rules mapping (pure, unit-tested in apps/web/test/rules-form.test.ts).
 *
 * The editor works on strings (what inputs hold); `toRulesInput` turns them into a validated `RulesInput`
 * (SPEC §6) using the shared zod schema, so the client never sends something the worker would reject.
 *
 * Only rule groups the plan allows are included in the output. That way saving on a plan without a feature
 * never wipes rules stored earlier (e.g. after a downgrade) — the server keeps keys we don't send.
 */
import {
  PASSWORD_MIN,
  RulesInputSchema,
  isValidTimeZone,
  issuesToFields,
  timeZoneOffsetMs,
  zonedTimeToUtc,
  type PublicRules,
  type RulesInput,
} from '@qrforge/shared';

export type PasswordAction = 'keep' | 'set' | 'remove';

export interface ScheduleWindowForm {
  /** React list key only (never sent). */
  key: string;
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** 'HH:MM' */
  start: string;
  /** 'HH:MM' */
  end: string;
  url: string;
}

export interface GeoRuleForm {
  key: string;
  /** ISO-2 country codes. */
  countries: string[];
  url: string;
}

export interface LangRuleForm {
  key: string;
  /** Primary language subtags, e.g. "de". */
  langs: string[];
  url: string;
}

export interface AbVariantForm {
  key: string;
  url: string;
  /** Whole percent as typed. */
  weight: string;
}

export interface DeviceForm {
  ios: string;
  android: string;
  desktop: string;
}

export interface RulesFormState {
  expiryEnabled: boolean;
  /** Wall-clock `YYYY-MM-DDTHH:MM` in the editor's time zone (datetime-local value). */
  expiresLocal: string;
  scanLimitEnabled: boolean;
  scanLimit: string;
  /** Whether the saved code currently has a password. */
  hasPassword: boolean;
  passwordAction: PasswordAction;
  password: string;
  scheduleEnabled: boolean;
  scheduleTz: string;
  windows: ScheduleWindowForm[];
  geo: GeoRuleForm[];
  device: DeviceForm;
  lang: LangRuleForm[];
  abEnabled: boolean;
  variants: AbVariantForm[];
}

/** Which rule groups may be edited and sent. */
export interface RulesPermissions {
  /** Plan feature `passwordExpiry` (expiry, scan limit, password). */
  passwordExpiry: boolean;
  /** Plan feature `smartRedirects` AND the code type uses rule URLs (only `url` codes do, SPEC §6). */
  smartRedirects: boolean;
}

let keySeq = 0;
/** Unique key for list rows (React keys only). */
export function newRowKey(prefix = 'r'): string {
  keySeq += 1;
  return `${prefix}${keySeq}`;
}

/** The browser's IANA time zone (falls back to UTC). */
export function browserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && isValidTimeZone(tz) ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

/** ms epoch → `YYYY-MM-DDTHH:MM` wall-clock time in `tz` (value for <input type="datetime-local">). */
export function msToLocalInput(ms: number, tz: string): string {
  const shifted = ms + timeZoneOffsetMs(ms, tz);
  return new Date(shifted).toISOString().slice(0, 16);
}

/** `YYYY-MM-DDTHH:MM` in `tz` → ms epoch; NaN for malformed input. */
export function localInputToMs(value: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return Number.NaN;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return Number.NaN;
  return zonedTimeToUtc({ year, month, day, hour, minute }, tz);
}

/** Splits 100 % into `n` whole-number weights (remainder goes to the first variants). */
export function evenWeights(n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(100 / n);
  const rest = 100 - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

export function emptyWindow(): ScheduleWindowForm {
  return { key: newRowKey('w'), days: [1, 2, 3, 4, 5], start: '09:00', end: '17:00', url: '' };
}

export function emptyGeoRule(): GeoRuleForm {
  return { key: newRowKey('g'), countries: [], url: '' };
}

export function emptyLangRule(): LangRuleForm {
  return { key: newRowKey('l'), langs: [], url: '' };
}

/** Two variants with a 50/50 split. */
export function defaultVariants(): AbVariantForm[] {
  return evenWeights(2).map((w) => ({ key: newRowKey('v'), url: '', weight: String(w) }));
}

/** API rules (as returned by GET /codes/:id) → editable form state. */
export function rulesToForm(
  rules: PublicRules | null | undefined,
  tz: string = browserTimeZone(),
): RulesFormState {
  const r = rules ?? { hasPassword: false };
  return {
    expiryEnabled: !!r.expiresAt,
    expiresLocal: r.expiresAt ? msToLocalInput(r.expiresAt, tz) : '',
    scanLimitEnabled: !!r.scanLimit,
    scanLimit: r.scanLimit ? String(r.scanLimit) : '',
    hasPassword: !!r.hasPassword,
    passwordAction: 'keep',
    password: '',
    scheduleEnabled: !!r.schedule,
    scheduleTz: r.schedule?.tz ?? tz,
    windows: (r.schedule?.windows ?? []).map((w) => ({
      key: newRowKey('w'),
      days: [...w.days].sort((a, b) => a - b),
      start: w.start,
      end: w.end,
      url: w.url,
    })),
    geo: (r.geo ?? []).map((g) => ({ key: newRowKey('g'), countries: [...g.countries], url: g.url })),
    device: { ios: r.device?.ios ?? '', android: r.device?.android ?? '', desktop: r.device?.desktop ?? '' },
    lang: (r.lang ?? []).map((l) => ({ key: newRowKey('l'), langs: [...l.langs], url: l.url })),
    abEnabled: !!r.ab,
    variants: (r.ab?.variants ?? []).map((v) => ({
      key: newRowKey('v'),
      url: v.url,
      weight: String(v.weight),
    })),
  };
}

/** Form state without React keys — for "has anything changed?" comparisons. */
export function comparableRulesForm(state: RulesFormState): unknown {
  const strip = <T extends { key: string }>(rows: T[]) => rows.map(({ key: _key, ...rest }) => rest);
  return {
    ...state,
    windows: strip(state.windows),
    geo: strip(state.geo),
    lang: strip(state.lang),
    variants: strip(state.variants),
  };
}

export type RulesInputResult =
  { ok: true; rules: RulesInput } | { ok: false; errors: Record<string, string> };

export interface ToRulesInputOptions {
  permissions: RulesPermissions;
  /** Time zone the expiry input is expressed in (default: browser). */
  tz?: string;
  /** For "must be in the future" (default Date.now()). */
  now?: number;
  /** Saved expiry — an unchanged past expiry is allowed so other rules can still be saved. */
  initialExpiresAt?: number | null;
}

const blank = (s: string) => s.trim() === '';

/** Parses a whole number ("1,000" and spaces allowed); NaN otherwise. */
export function parseWholeNumber(value: string): number {
  const cleaned = value.replace(/[\s,_]/g, '');
  return /^\d+$/.test(cleaned) ? Number(cleaned) : Number.NaN;
}

/**
 * Validates the form and builds the `rules` body for PATCH /codes/:id.
 * Error keys mirror RulesInput paths (e.g. `geo.0.url`, `ab.variants.1.weight`, `schedule.windows.0.days`).
 */
export function toRulesInput(state: RulesFormState, opts: ToRulesInputOptions): RulesInputResult {
  const tz = opts.tz ?? browserTimeZone();
  const now = opts.now ?? Date.now();
  const errors: Record<string, string> = {};
  const draft: Record<string, unknown> = {};

  if (opts.permissions.passwordExpiry) {
    // expiry
    if (state.expiryEnabled) {
      const ms = localInputToMs(state.expiresLocal, tz);
      if (Number.isNaN(ms)) errors.expiresAt = 'Pick a date and time';
      else if (ms <= now && ms !== opts.initialExpiresAt) errors.expiresAt = 'Pick a time in the future';
      else draft.expiresAt = ms;
    } else {
      draft.expiresAt = null;
    }
    // scan limit
    if (state.scanLimitEnabled) {
      const n = parseWholeNumber(state.scanLimit);
      if (Number.isNaN(n) || n < 1) errors.scanLimit = 'Enter a whole number, 1 or more';
      else draft.scanLimit = n;
    } else {
      draft.scanLimit = null;
    }
    // password: undefined = keep, string = set/replace, null = remove
    if (state.passwordAction === 'set') {
      if (state.password.length < PASSWORD_MIN) {
        errors.password = `Use at least ${PASSWORD_MIN} characters`;
      } else draft.password = state.password;
    } else if (state.passwordAction === 'remove' && state.hasPassword) {
      draft.password = null;
    }
  }

  if (opts.permissions.smartRedirects) {
    // schedule
    if (state.scheduleEnabled) {
      if (!isValidTimeZone(state.scheduleTz)) errors['schedule.tz'] = 'Pick a time zone';
      if (state.windows.length === 0) errors.schedule = 'Add at least one time window';
      state.windows.forEach((w, i) => {
        if (w.start === w.end) errors[`schedule.windows.${i}.end`] = 'End must differ from start';
      });
      draft.schedule = {
        tz: state.scheduleTz,
        windows: state.windows.map((w) => ({ days: w.days, start: w.start, end: w.end, url: w.url })),
      };
    } else {
      draft.schedule = null;
    }
    // geo: fully blank rows are ignored
    const geoRows = state.geo
      .map((g, index) => ({ g, index }))
      .filter(({ g }) => g.countries.length > 0 || !blank(g.url));
    geoRows.forEach(({ g, index }) => {
      if (g.countries.length === 0) errors[`geo.${index}.countries`] = 'Pick at least one country';
    });
    draft.geo = geoRows.map(({ g }) => ({ countries: g.countries, url: g.url }));
    // device
    const device: Record<string, string> = {};
    for (const k of ['ios', 'android', 'desktop'] as const)
      if (!blank(state.device[k])) device[k] = state.device[k];
    draft.device = Object.keys(device).length ? device : null;
    // language
    const langRows = state.lang
      .map((l, index) => ({ l, index }))
      .filter(({ l }) => l.langs.length > 0 || !blank(l.url));
    langRows.forEach(({ l, index }) => {
      if (l.langs.length === 0) errors[`lang.${index}.langs`] = 'Pick at least one language';
    });
    draft.lang = langRows.map(({ l }) => ({ langs: l.langs, url: l.url }));
    // A/B
    if (state.abEnabled) {
      const weights = state.variants.map((v) => parseWholeNumber(v.weight));
      weights.forEach((w, i) => {
        if (Number.isNaN(w) || w < 1 || w > 100) errors[`ab.variants.${i}.weight`] = 'Use 1 to 100';
      });
      if (state.variants.length < 2) errors.ab = 'Add at least two variants';
      else if (weights.every((w) => !Number.isNaN(w)) && weights.reduce((a, b) => a + b, 0) !== 100) {
        errors.ab = 'Weights must add up to 100 %';
      }
      draft.ab = {
        variants: state.variants.map((v, i) => ({
          url: v.url,
          weight: Number.isNaN(weights[i]) ? 0 : weights[i],
        })),
      };
    } else {
      draft.ab = null;
    }
  }

  const parsed = RulesInputSchema.safeParse(draft);
  if (!parsed.success) {
    const fields = issuesToFields(parsed.error.issues);
    // geo/lang indices in the payload skip blank rows → map them back to the form rows
    for (const [path, message] of Object.entries(fields)) {
      const key = remapIndex(path, state);
      if (!(key in errors)) errors[key] = message;
    }
    return { ok: false, errors };
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, rules: parsed.data };
}

/** Maps `geo.<payloadIndex>.x` back to the form row index (blank rows are dropped from the payload). */
function remapIndex(path: string, state: RulesFormState): string {
  const m = /^(geo|lang)\.(\d+)(\..*)?$/.exec(path);
  if (!m) return path;
  const rows =
    m[1] === 'geo'
      ? state.geo.map((g, i) => (g.countries.length > 0 || !blank(g.url) ? i : -1))
      : state.lang.map((l, i) => (l.langs.length > 0 || !blank(l.url) ? i : -1));
  const formIndex = rows.filter((i) => i >= 0)[Number(m[2])];
  return formIndex === undefined ? path : `${m[1]}.${formIndex}${m[3] ?? ''}`;
}

/** Plain-language one-liners describing the active rules (for summaries). */
export function describeRules(rules: PublicRules | null | undefined, locale = 'en-US'): string[] {
  if (!rules) return [];
  const out: string[] = [];
  if (rules.hasPassword) out.push('Password protected');
  if (rules.expiresAt) {
    out.push(
      `Expires ${new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(rules.expiresAt)}`,
    );
  }
  if (rules.scanLimit) out.push(`Stops after ${rules.scanLimit.toLocaleString(locale)} scans`);
  if (rules.schedule) out.push('Time schedule');
  if (rules.geo?.length) out.push('Country rules');
  if (rules.device && Object.values(rules.device).some(Boolean)) out.push('Device rules');
  if (rules.lang?.length) out.push('Language rules');
  if (rules.ab) out.push(`A/B test (${rules.ab.variants.length} variants)`);
  return out;
}
