/**
 * Short-link choices for dynamic codes (Professional): the workspace's own domain (`customDomain`) and a custom
 * ending (`customSlug`). Pure helpers shared by the new-code wizard and the code detail page (unit-tested in
 * apps/web/test/short-link.test.ts). The server re-checks everything: plan features, that the domain belongs to
 * the workspace and is connected, reserved words and whether the ending is free.
 */
import { joinShortUrl, trimTrailingSlashes } from '@qrforge/shared';
import { CustomSlugSchema, type Code, type Domain } from '@qrforge/shared/api';
import { SHORT_URL } from '../../api/client';
import { PREVIEW_SLUG } from '../../lib/render';

/** What the user picked. `domainId` '' = our short domain; `slug` '' = random ending. */
export interface ShortLinkChoice {
  domainId: string;
  slug: string;
}

export type ShortLinkErrors = Partial<Record<keyof ShortLinkChoice, string>>;

export interface ShortLinkPermissions {
  canDomain: boolean;
  canSlug: boolean;
}

/** Domains a code can use: only connected (active) ones. */
export function usableDomains(domains: readonly Domain[] | null | undefined): Domain[] {
  return (domains ?? []).filter((d) => d.status === 'active');
}

/** Preselected domain for a new code: the workspace's connected domain (Professional has one), else ours (''). */
export function defaultDomainId(domains: readonly Domain[] | null | undefined): string {
  return usableDomains(domains)[0]?.id ?? '';
}

/** Hostname of our own short domain (`q.qrforge.example`), for labels. */
export function defaultShortHost(base: string = SHORT_URL): string {
  return trimTrailingSlashes(base.replace(/^https?:\/\//i, ''));
}

/** Base URL of the short link for a domain choice: `https://qr.brand.com`, or our SHORT_URL. */
export function shortBaseFor(
  domainId: string,
  domains: readonly Domain[] | null | undefined,
  fallback: string = SHORT_URL,
): string {
  const domain = domainId ? (domains ?? []).find((d) => d.id === domainId) : undefined;
  return domain ? `https://${domain.hostname}` : fallback;
}

/** The short link as it will be encoded (a same-length placeholder while the ending is random). */
export function shortLinkPreview(base: string, slug: string): string {
  return joinShortUrl(base, slug.trim() || PREVIEW_SLUG);
}

/** Client-side format check of a custom ending. '' is fine when `required` is false (random ending). */
export function customSlugError(slug: string, required = false): string | null {
  const value = slug.trim();
  if (!value) return required ? 'Enter the end of the link (3–32 letters, numbers, - or _)' : null;
  const parsed = CustomSlugSchema.safeParse(value);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Use 3–32 letters, numbers, - or _');
}

/** POST /codes fields for a new dynamic code: only what the plan allows and the user picked. */
export function shortLinkCreateInput(
  choice: ShortLinkChoice,
  perms: ShortLinkPermissions,
): { domainId?: string; slug?: string } {
  const out: { domainId?: string; slug?: string } = {};
  if (perms.canDomain && choice.domainId) out.domainId = choice.domainId;
  const slug = choice.slug.trim();
  if (perms.canSlug && slug) out.slug = slug;
  return out;
}

/** The choice matching a saved code (the detail page's starting point). */
export function shortLinkOfCode(code: Pick<Code, 'domainId' | 'slug'>): ShortLinkChoice {
  return { domainId: code.domainId ?? '', slug: code.slug ?? '' };
}

/** PATCH /codes/:id fields: only what changed and the plan allows. Empty = nothing to save. */
export function shortLinkPatch(
  choice: ShortLinkChoice,
  code: Pick<Code, 'domainId' | 'slug'>,
  perms: ShortLinkPermissions,
): { domainId?: string | null; slug?: string } {
  const out: { domainId?: string | null; slug?: string } = {};
  if (perms.canDomain && (choice.domainId || null) !== (code.domainId ?? null)) {
    out.domainId = choice.domainId || null;
  }
  const slug = choice.slug.trim();
  if (perms.canSlug && slug && slug !== code.slug) out.slug = slug;
  return out;
}

/** `slug` / `domainId` messages from an API error's field map (validation 400 or "already taken" 409). */
export function shortLinkFieldErrors(fields: Record<string, string> | null | undefined): ShortLinkErrors {
  const out: ShortLinkErrors = {};
  if (fields?.slug) out.slug = fields.slug;
  if (fields?.domainId) out.domainId = fields.domainId;
  return out;
}
