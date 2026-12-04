/**
 * Value helpers for editors: order-insensitive equality (dirty checks) and API error mapping.
 * Pure — unit-tested in apps/web/test/code-values.test.ts.
 */

/**
 * JSON with object keys sorted and `undefined` / empty-string-vs-missing normalised, so two drafts that only
 * differ in key order or in `''` vs absent optional text are considered equal.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(normalize(value)) ?? 'null';
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : normalize(v)));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined || v === '' || v === null) continue;
      out[key] = normalize(v);
    }
    return out;
  }
  return value;
}

/** Deep, order-insensitive equality for editor drafts. */
export function sameValue(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

/**
 * Server validation paths are relative to the request body (`content.url`, `rules.geo.0.url`).
 * Returns only the fields under `prefix`, with the prefix removed. A bare `prefix` error is keyed `_`.
 */
export function fieldsUnder(
  fields: Record<string, string> | undefined,
  prefix: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    if (k.startsWith(`${prefix}.`)) out[k.slice(prefix.length + 1)] = v;
    else if (k === prefix) out._ = v;
  }
  return out;
}
