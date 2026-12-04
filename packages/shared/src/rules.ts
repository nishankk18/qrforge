/**
 * Dynamic-code behaviour rules (SPEC §6).
 *
 * Three shapes:
 * - `Rules`       — stored in `qr_codes.rules` (includes `passwordHash`), worker-only.
 * - `RulesInput`  — what clients send: `password` (plain text, set) / `password: null` (remove) instead of the hash.
 * - `PublicRules` — what the API returns: `passwordHash` replaced by `hasPassword`.
 */
import * as z from 'zod';
import type { BooleanFeatureKey } from './plans';
import { canonicalizeUrlHost, isSafeHttpUrl, isValidTimeZone, normalizeUrl } from './utils';

const ruleUrl = z
  .string()
  .trim()
  .min(1, 'Enter a URL')
  .transform((v) => canonicalizeUrlHost(normalizeUrl(v)))
  .refine(isSafeHttpUrl, 'Enter a valid http(s) URL');

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24h)');

export const ScheduleWindowSchema = z.object({
  /** 0 = Sunday … 6 = Saturday. */
  days: z.array(z.number().int().min(0).max(6)).min(1, 'Pick at least one day').max(7),
  start: hhmm,
  /** Exclusive; may be earlier than start to span midnight. */
  end: hhmm,
  url: ruleUrl,
});
export type ScheduleWindow = z.infer<typeof ScheduleWindowSchema>;

export const ScheduleSchema = z.object({
  /** IANA time zone, e.g. "Europe/Berlin". */
  tz: z.string().trim().min(1).max(64).refine(isValidTimeZone, 'Unknown time zone'),
  windows: z.array(ScheduleWindowSchema).min(1).max(20),
});

export const GeoRuleSchema = z.object({
  countries: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z]{2}$/, 'Use ISO-2 country codes')
        .transform((c) => c.toUpperCase()),
    )
    .min(1)
    .max(250),
  url: ruleUrl,
});

export const DeviceRuleSchema = z.object({
  ios: ruleUrl.optional(),
  android: ruleUrl.optional(),
  desktop: ruleUrl.optional(),
});

export const LangRuleSchema = z.object({
  /** Primary language subtags, e.g. ["de","fr"]. */
  langs: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z]{2,3}$/, 'Use language codes like "en"')
        .transform((l) => l.toLowerCase()),
    )
    .min(1)
    .max(50),
  url: ruleUrl,
});

export const AbSchema = z.object({
  variants: z
    .array(z.object({ url: ruleUrl, weight: z.number().int().min(1).max(100) }))
    .min(2, 'A/B tests need at least two variants')
    .max(5),
});

const baseRuleShape = {
  /** ms epoch; after → "expired" page (passwordExpiry). */
  expiresAt: z.number().int().positive().nullable().optional(),
  /** After N recorded scans → "expired" page (passwordExpiry). */
  scanLimit: z.number().int().min(1).max(100_000_000).nullable().optional(),
  schedule: ScheduleSchema.nullable().optional(),
  geo: z.array(GeoRuleSchema).max(20).optional(),
  device: DeviceRuleSchema.nullable().optional(),
  lang: z.array(LangRuleSchema).max(20).optional(),
  ab: AbSchema.nullable().optional(),
};

/** Stored rules (worker only). */
export const RulesSchema = z.object({
  ...baseRuleShape,
  /** "pbkdf2$10000$<saltB64>$<hashB64>" (passwordExpiry). */
  passwordHash: z.string().nullable().optional(),
});
export type Rules = z.infer<typeof RulesSchema>;

/**
 * Minimum for new code passwords (existing, shorter passwords keep working until they are changed). Brute force is
 * also bounded by the unlock limits: per client (IPv6 keyed on its /64) and per code whatever the IP (RL_UNLOCK).
 */
export const PASSWORD_MIN = 6;
export const PASSWORD_MAX = 128;

/** Client → server. `password`: string = set/replace, null = remove, undefined = keep current. */
export const RulesInputSchema = z.object({
  ...baseRuleShape,
  password: z
    .string()
    .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters`)
    .max(PASSWORD_MAX)
    .nullable()
    .optional(),
});
export type RulesInput = z.infer<typeof RulesInputSchema>;

/** Server → client. */
export type PublicRules = Omit<Rules, 'passwordHash'> & { hasPassword: boolean };

/**
 * Parses stored JSON (never throws). When the whole object does not validate (e.g. a schema was tightened after
 * the row was written), every rule is salvaged individually so one bad field never drops the others — in
 * particular a stored `passwordHash`, `expiresAt` or `scanLimit` is never silently lost (fail closed).
 */
export function parseStoredRules(json: unknown): Rules {
  let value = json;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const r = RulesSchema.safeParse(value);
  if (r.success) return r.data;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(RulesSchema.shape)) {
    if (!(key in src)) continue;
    const field = (schema as z.ZodType).safeParse(src[key]);
    if (field.success) out[key] = field.data;
  }
  // Keep the password even if it has an unexpected shape: an unverifiable hash locks the code instead of opening it.
  if (!('passwordHash' in out) && typeof src.passwordHash === 'string' && src.passwordHash) {
    out.passwordHash = src.passwordHash;
  }
  return out as Rules;
}

/** Strips the password hash for API responses. */
export function toPublicRules(rules: Rules | null | undefined): PublicRules {
  const { passwordHash, ...rest } = rules ?? {};
  return { ...rest, hasPassword: !!passwordHash };
}

/**
 * Merges client input into stored rules. `passwordHash` is the freshly computed hash when `input.password`
 * is a string (compute it with PBKDF2 in the worker first); null input removes the password.
 */
export function mergeRules(current: Rules, input: RulesInput, newPasswordHash?: string | null): Rules {
  const { password, ...rest } = input;
  const next: Rules = { ...current, ...rest };
  if (password === null) next.passwordHash = null;
  else if (typeof password === 'string') next.passwordHash = newPasswordHash ?? current.passwordHash ?? null;
  return next;
}

/** Plan features a rule set needs (for 402 gating on create/update). */
export function featuresRequiredByRules(rules: RulesInput | Rules | PublicRules): BooleanFeatureKey[] {
  const out = new Set<BooleanFeatureKey>();
  const r = rules as Record<string, unknown>;
  if (r.expiresAt || r.scanLimit || r.password || r.passwordHash || r.hasPassword) out.add('passwordExpiry');
  if (
    r.schedule ||
    (Array.isArray(r.geo) && r.geo.length) ||
    (r.device && Object.values(r.device as object).some(Boolean)) ||
    (Array.isArray(r.lang) && r.lang.length) ||
    r.ab
  ) {
    out.add('smartRedirects');
  }
  return [...out];
}

/** Every destination URL inside the rules (for safety checks). */
export function ruleUrls(rules: RulesInput | Rules): string[] {
  const urls: string[] = [];
  rules.schedule?.windows.forEach((w) => urls.push(w.url));
  rules.geo?.forEach((g) => urls.push(g.url));
  if (rules.device) for (const u of Object.values(rules.device)) if (u) urls.push(u);
  rules.lang?.forEach((l) => urls.push(l.url));
  rules.ab?.variants.forEach((v) => urls.push(v.url));
  return urls;
}
