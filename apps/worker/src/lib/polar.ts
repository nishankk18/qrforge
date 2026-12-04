/**
 * Polar.sh billing API (plain fetch, no SDK) + Standard Webhooks signature verification (SPEC §9).
 *
 *   createCheckout(env, …)          POST /v1/checkouts/          → checkout URL
 *   createCustomerSession(env, …)   POST /v1/customer-sessions/  → customer portal URL
 *   getSubscription(env, id)        GET /v1/subscriptions/{id}   → its current status (null = unknown to Polar)
 *   revokeSubscription(env, id)     DELETE /v1/subscriptions/{id} → ends it now (account deletion, wipe, orphans)
 *   cancelSubscription(env, id)     PATCH  /v1/subscriptions/{id} {cancel_at_period_end:true} → no renewal
 *   verifyWebhook(rawBody, headers, secret)                        → { ok } | { ok:false, reason }
 *   productPlanMap(env)             the 6 POLAR_PRODUCT_* ids     → { plan, interval }
 *   parseSubscriptionEvent(payload) typed view of a `subscription.*` webhook payload
 */
import {
  BILLING_INTERVALS,
  PLAN_IDS,
  type BillingInterval,
  type PlanId,
} from '@qrforge/shared';
import { POLAR_SUBSCRIPTION_EVENTS, type PolarSubscriptionEvent } from '@qrforge/shared/api';
import * as z from 'zod';
import type { Env } from '../env';
import { bytesToBase64, hmacSha256, timingSafeEqual, utf8 } from './crypto';

// ───────────────────────── configuration ─────────────────────────

export const POLAR_PRODUCTION_API = 'https://api.polar.sh';
export const POLAR_SANDBOX_API = 'https://sandbox-api.polar.sh';

export function polarApiBase(env: Pick<Env, 'POLAR_SERVER'>): string {
  return env.POLAR_SERVER === 'sandbox' ? POLAR_SANDBOX_API : POLAR_PRODUCTION_API;
}

/** An access token is configured (the API can be called). */
export function polarConfigured(env: Pick<Env, 'POLAR_ACCESS_TOKEN'>): boolean {
  return !!env.POLAR_ACCESS_TOKEN;
}

type ProductEnvKey = `POLAR_PRODUCT_${'STARTER' | 'ADVANCED' | 'PROFESSIONAL'}_${'MONTH' | 'YEAR'}`;

function productEnvKey(plan: PlanId, interval: BillingInterval): ProductEnvKey {
  return `POLAR_PRODUCT_${plan.toUpperCase() as 'STARTER' | 'ADVANCED' | 'PROFESSIONAL'}_${interval.toUpperCase() as 'MONTH' | 'YEAR'}`;
}

/** Polar product id configured for a plan/interval (undefined when not configured). */
export function productIdFor(
  env: Partial<Record<ProductEnvKey, string>>,
  plan: PlanId,
  interval: BillingInterval,
): string | undefined {
  return env[productEnvKey(plan, interval)]?.trim() || undefined;
}

export interface ProductPlan {
  plan: PlanId;
  interval: BillingInterval;
}

/** Every configured Polar product id → plan + interval (unset env vars are skipped). */
export function productPlanMap(env: Partial<Record<ProductEnvKey, string>>): Map<string, ProductPlan> {
  const map = new Map<string, ProductPlan>();
  for (const plan of PLAN_IDS) {
    for (const interval of BILLING_INTERVALS) {
      const id = productIdFor(env, plan, interval);
      if (id) map.set(id, { plan, interval });
    }
  }
  return map;
}

/** Reverse lookup used by the webhook: Polar product id → plan + interval (null = not one of ours). */
export function planForProductId(
  env: Partial<Record<ProductEnvKey, string>>,
  productId: string,
): ProductPlan | null {
  return productPlanMap(env).get(productId) ?? null;
}

/** Checkout can be started: token set and at least one product configured. */
export function checkoutConfigured(env: Env): boolean {
  return polarConfigured(env) && productPlanMap(env).size > 0;
}

// ───────────────────────── HTTP client ─────────────────────────

/** Non-2xx answer (or network failure / timeout) from the Polar API. */
export class PolarApiError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, message?: string) {
    super(message ?? `Polar API error ${status}`);
    this.name = 'PolarApiError';
    this.status = status;
    this.body = body;
  }
}

const POLAR_TIMEOUT_MS = 10_000;

/** Typed JSON request to the Polar API. Throws PolarApiError on non-2xx, network errors and timeouts. */
export async function polarRequest<T>(
  env: Pick<Env, 'POLAR_SERVER' | 'POLAR_ACCESS_TOKEN'>,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  if (!env.POLAR_ACCESS_TOKEN) throw new PolarApiError(0, '', 'Polar is not configured');
  let res: Response;
  try {
    res = await fetch(`${polarApiBase(env)}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(POLAR_TIMEOUT_MS),
    });
  } catch (err) {
    throw new PolarApiError(0, '', `Polar request failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) throw new PolarApiError(res.status, text.slice(0, 2000));
  // Some endpoints may answer 204 / an empty body; callers that need fields validate them.
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new PolarApiError(res.status, text.slice(0, 2000), 'Polar returned invalid JSON');
  }
}

export interface CheckoutParams {
  productId: string;
  /** Our org id — becomes the Polar customer's `external_id` (new customers) and always goes into metadata.org_id. */
  orgId: string;
  customerEmail: string;
  successUrl: string;
  /** Polar customer already linked to this org (orgs.polar_customer_id): reused instead of the external id. */
  customerId?: string | null;
}

/** Creates a Polar checkout session and returns its hosted URL. */
export async function createCheckout(env: Env, input: CheckoutParams): Promise<string> {
  const data = await polarRequest<{ url?: unknown }>(env, 'POST', '/v1/checkouts/', {
    products: [input.productId],
    ...(input.customerId ? { customer_id: input.customerId } : { external_customer_id: input.orgId }),
    customer_email: input.customerEmail,
    success_url: input.successUrl,
    // The one value that always names the workspace that pays (see toSubscriptionUpdate).
    metadata: { org_id: input.orgId },
  });
  if (typeof data.url !== 'string' || !/^https:\/\//.test(data.url)) {
    throw new PolarApiError(200, JSON.stringify(data).slice(0, 500), 'Polar checkout has no url');
  }
  return data.url;
}

/**
 * Creates a customer session and returns the customer-portal URL.
 * Uses the stored Polar customer id when known, else our org id as the external customer id.
 */
export async function createCustomerSession(
  env: Env,
  customer: { customerId?: string | null; orgId: string },
): Promise<string> {
  const body = customer.customerId
    ? { customer_id: customer.customerId }
    : { external_customer_id: customer.orgId };
  const data = await polarRequest<{ customer_portal_url?: unknown }>(
    env,
    'POST',
    '/v1/customer-sessions/',
    body,
  );
  if (typeof data.customer_portal_url !== 'string' || !/^https:\/\//.test(data.customer_portal_url)) {
    throw new PolarApiError(200, '', 'Polar customer session has no customer_portal_url');
  }
  return data.customer_portal_url;
}

// ───────────────────────── subscriptions ─────────────────────────

/** What a cancel/revoke call did. `already` = Polar says it was already canceled/revoked (or no longer exists). */
export type SubscriptionEndResult = 'revoked' | 'canceled' | 'already';

/**
 * Polar refuses to cancel/revoke a subscription that already ended with 403 `AlreadyCanceledSubscription`, and
 * answers 404 for one it no longer knows: for us both mean "nothing will be billed", so they count as done.
 */
function alreadyEnded(err: unknown): boolean {
  return (
    err instanceof PolarApiError &&
    (err.status === 404 || (err.status === 403 && /AlreadyCanceledSubscription/i.test(err.body)))
  );
}

function subscriptionPath(subscriptionId: string): string {
  return `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`;
}

/** A subscription's current state at Polar. */
export interface PolarSubscriptionState {
  status: string;
  cancelAtPeriodEnd: boolean;
}

/**
 * Reads a subscription's CURRENT state at Polar (`GET /v1/subscriptions/{id}`); null when Polar no longer knows it
 * (404). The retention wipe checks it before revoking: a subscription paid a minute ago in the portal still looks
 * unpaid in our database until its webhook arrives. Throws PolarApiError on other failures.
 */
export async function getSubscription(
  env: Pick<Env, 'POLAR_SERVER' | 'POLAR_ACCESS_TOKEN'>,
  subscriptionId: string,
): Promise<PolarSubscriptionState | null> {
  let data: { status?: unknown; cancel_at_period_end?: unknown };
  try {
    data = await polarRequest(env, 'GET', subscriptionPath(subscriptionId));
  } catch (err) {
    if (err instanceof PolarApiError && err.status === 404) return null;
    throw err;
  }
  if (typeof data.status !== 'string' || !data.status) {
    throw new PolarApiError(200, JSON.stringify(data).slice(0, 300), 'Polar subscription has no status');
  }
  return { status: data.status, cancelAtPeriodEnd: data.cancel_at_period_end === true };
}

/**
 * Revokes a subscription right away (`DELETE /v1/subscriptions/{id}`): billing stops now and access ends now.
 * Used when an account and its workspace are deleted, by the retention wipe, and for a subscription whose workspace no
 * longer exists (webhook). Throws PolarApiError on other failures.
 */
export async function revokeSubscription(
  env: Pick<Env, 'POLAR_SERVER' | 'POLAR_ACCESS_TOKEN'>,
  subscriptionId: string,
): Promise<SubscriptionEndResult> {
  try {
    await polarRequest<unknown>(env, 'DELETE', subscriptionPath(subscriptionId));
    return 'revoked';
  } catch (err) {
    if (alreadyEnded(err)) return 'already';
    throw err;
  }
}

/**
 * Cancels at the end of the paid period (`PATCH /v1/subscriptions/{id}` `{cancel_at_period_end: true}`): no more
 * renewals, access stays until `current_period_end`. Throws PolarApiError on other failures.
 */
export async function cancelSubscription(
  env: Pick<Env, 'POLAR_SERVER' | 'POLAR_ACCESS_TOKEN'>,
  subscriptionId: string,
): Promise<SubscriptionEndResult> {
  try {
    await polarRequest<unknown>(env, 'PATCH', subscriptionPath(subscriptionId), { cancel_at_period_end: true });
    return 'canceled';
  } catch (err) {
    if (alreadyEnded(err)) return 'already';
    throw err;
  }
}

// ───────────────────────── webhook signatures (Standard Webhooks) ─────────────────────────

/** Allowed clock skew between Polar and us. */
export const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

export type WebhookVerification =
  | { ok: true; id: string; timestamp: number }
  | { ok: false; reason: 'not_configured' | 'missing_headers' | 'bad_timestamp' | 'stale' | 'bad_signature' };

type HeaderSource = Headers | Record<string, string | undefined>;

function header(headers: HeaderSource, name: string): string | null {
  if (headers instanceof Headers) return headers.get(name);
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name);
  return hit?.[1] ?? null;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Verifies a Polar webhook exactly as Polar's SDK does (SPEC §9):
 * - headers `webhook-id`, `webhook-timestamp` (unix seconds), `webhook-signature` (space-separated `v1,<base64>`);
 * - key = the UTF-8 bytes of the secret as configured (Polar's SDK base64-encodes it and the standard-webhooks lib
 *   decodes it again, so the net key is the raw secret string);
 * - signed content = `${id}.${timestamp}.${rawBody}`, HMAC-SHA256, standard base64;
 * - any matching `v1` signature passes (constant-time compare); |now − timestamp| must be ≤ 5 minutes.
 *
 * Pass the body as the exact bytes received (Uint8Array/ArrayBuffer) or the untouched text.
 */
export async function verifyWebhook(
  rawBody: string | Uint8Array | ArrayBuffer,
  headers: HeaderSource,
  secret: string | undefined | null,
  now: number = Date.now(),
): Promise<WebhookVerification> {
  if (!secret) return { ok: false, reason: 'not_configured' };
  const id = header(headers, 'webhook-id')?.trim();
  const ts = header(headers, 'webhook-timestamp')?.trim();
  const sigHeader = header(headers, 'webhook-signature');
  if (!id || !ts || !sigHeader) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(ts)) return { ok: false, reason: 'bad_timestamp' };
  const timestamp = Number(ts);
  if (Math.abs(now - timestamp * 1000) > WEBHOOK_TOLERANCE_MS) return { ok: false, reason: 'stale' };

  const bodyBytes =
    typeof rawBody === 'string'
      ? utf8(rawBody)
      : rawBody instanceof Uint8Array
        ? rawBody
        : new Uint8Array(rawBody);
  const signed = concatBytes(utf8(`${id}.${ts}.`), bodyBytes);
  const expected = bytesToBase64(await hmacSha256(utf8(secret), signed));

  let match = false;
  for (const entry of sigHeader.split(' ')) {
    const comma = entry.indexOf(',');
    if (comma < 0) continue;
    const version = entry.slice(0, comma);
    const signature = entry.slice(comma + 1);
    // No early exit: every candidate is compared so timing does not depend on which one matches.
    if (version === 'v1' && timingSafeEqual(signature, expected)) match = true;
  }
  return match ? { ok: true, id, timestamp } : { ok: false, reason: 'bad_signature' };
}

/** Compatibility wrapper (FOUNDATION stub signature): true when the webhook is authentic and fresh. */
export async function verifyPolarWebhook(
  env: Pick<Env, 'POLAR_WEBHOOK_SECRET'>,
  headers: Headers,
  rawBody: string | Uint8Array,
  now: number = Date.now(),
): Promise<boolean> {
  return (await verifyWebhook(rawBody, headers, env.POLAR_WEBHOOK_SECRET, now)).ok;
}

/** Signs a payload like Polar does — used by tests and local tooling to craft webhook requests. */
export async function signWebhook(
  secret: string,
  id: string,
  timestampSec: number,
  rawBody: string,
): Promise<string> {
  const sig = bytesToBase64(await hmacSha256(utf8(secret), utf8(`${id}.${timestampSec}.${rawBody}`)));
  return `v1,${sig}`;
}

// ───────────────────────── webhook payloads ─────────────────────────

const isoDate = z
  .string()
  .nullish()
  .transform((v, ctx) => {
    if (!v) return null;
    const ms = Date.parse(v);
    if (Number.isNaN(ms)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid date' });
      return z.NEVER;
    }
    return ms;
  });

const metadata = z
  .record(z.string(), z.unknown())
  .nullish()
  .transform((v) => v ?? {});

/** The subset of Polar's `Subscription` object we rely on (unknown fields are ignored). */
export const PolarSubscriptionSchema = z.object({
  id: z.string().min(1).max(128),
  status: z.string().min(1).max(40),
  current_period_end: isoDate,
  cancel_at_period_end: z.boolean().nullish().transform((v) => !!v),
  ended_at: isoDate,
  created_at: isoDate,
  modified_at: isoDate,
  recurring_interval: z.string().nullish(),
  customer_id: z.string().max(128).nullish(),
  product_id: z.string().max(128).nullish(),
  metadata,
  customer: z
    .object({
      id: z.string().max(128).nullish(),
      external_id: z.string().max(128).nullish(),
      email: z.string().nullish(),
    })
    .nullish(),
  product: z.object({ id: z.string().max(128) }).nullish(),
});
export type PolarSubscription = z.output<typeof PolarSubscriptionSchema>;

/** Top-level webhook envelope `{ type, timestamp?, data }`. */
export const PolarWebhookEnvelopeSchema = z.object({
  type: z.string().min(1).max(100),
  timestamp: isoDate.optional(),
  data: z.unknown(),
});

export function isSubscriptionEvent(type: string): type is PolarSubscriptionEvent {
  return (POLAR_SUBSCRIPTION_EVENTS as readonly string[]).includes(type);
}

/** Normalised subscription state extracted from a webhook payload. */
export interface SubscriptionUpdate {
  subscriptionId: string;
  /** Org from `metadata.org_id`, else `customer.external_id` (null when neither is present). */
  orgId: string | null;
  /**
   * Every org id the payload names, most reliable first: `metadata.org_id` (copied from OUR checkout, so it is always the
   * workspace that paid), then `customer.external_id`. Polar reuses an existing customer found by EMAIL at checkout
   * and keeps that customer's external_id, so for someone who pays for a second workspace (or re-subscribes after
   * deleting an account) external_id names another — or a deleted — workspace.
   */
  orgIdCandidates: string[];
  /**
   * `metadata.org_id` (set by OUR checkout: always the workspace that paid). When present it is the ONLY workspace the
   * subscription may be attached to — if that workspace no longer exists, it is an orphan (never the external_id one).
   */
  metadataOrgId?: string | null;
  /** `customer.external_id` (used only when the payload has no metadata.org_id). */
  externalOrgId?: string | null;
  productId: string | null;
  customerId: string | null;
  /** Polar status; `subscription.revoked` is always stored as 'revoked' (access ends now). */
  status: string;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  recurringInterval: string | null;
  /** Polar's last-modified time (ms) — orders out-of-order deliveries. */
  modifiedAt: number | null;
}

export function toSubscriptionUpdate(
  type: PolarSubscriptionEvent,
  sub: PolarSubscription,
  now: number = Date.now(),
): SubscriptionUpdate {
  const metaOrg = sub.metadata.org_id;
  const metadataOrgId = (typeof metaOrg === 'string' ? metaOrg.trim() : '') || null;
  const externalOrgId = sub.customer?.external_id?.trim() || null;
  const orgIdCandidates = [...new Set([metadataOrgId ?? '', externalOrgId ?? ''].filter(Boolean))];
  const orgId = orgIdCandidates[0] ?? null;

  let status = sub.status;
  let currentPeriodEnd = sub.current_period_end;
  if (type === 'subscription.revoked') {
    // Revoked = access is gone now, even if Polar still reports a future period end.
    status = 'revoked';
  } else if (sub.ended_at !== null && sub.ended_at <= now) {
    // Ended subscriptions keep no access past `ended_at`.
    currentPeriodEnd = currentPeriodEnd === null ? sub.ended_at : Math.min(currentPeriodEnd, sub.ended_at);
    if (status === 'active' || status === 'trialing' || status === 'past_due') status = 'canceled';
  }
  return {
    subscriptionId: sub.id,
    orgId,
    orgIdCandidates,
    metadataOrgId,
    externalOrgId,
    productId: sub.product_id ?? sub.product?.id ?? null,
    customerId: sub.customer_id ?? sub.customer?.id ?? null,
    status,
    currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    recurringInterval: sub.recurring_interval ?? null,
    modifiedAt: sub.modified_at ?? sub.created_at ?? null,
  };
}
