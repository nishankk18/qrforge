/**
 * Webhooks (public, no session). Mounted at `/api/webhooks` (the origin guard exempts this prefix).
 *
 * POST /polar — Polar Standard Webhooks:
 *   1. verify the signature over the exact raw body (lib/polar verifyWebhook) → 401 when invalid/stale;
 *   2. non-subscription events → 202 (nothing stored);
 *   3. idempotency: `webhook-id` is inserted into webhook_events (INSERT OR IGNORE) → duplicates answer 200 at once;
 *   4. subscription.* → upsert `subscriptions`, set `orgs.polar_customer_id`, reset `orgs.expired_at` /
 *      `expiry_notice` when the workspace has a plan again (lib/expiry.ts), drop the cached org plan.
 * Payloads we cannot use (unknown org, unknown product) answer 202 so Polar stops retrying, and their idempotency row
 * is released again: after fixing the configuration, "Redeliver" in Polar (same webhook-id) is processed instead of
 * being answered as a duplicate (reprocessing is safe: the upsert only applies data at least as recent). Processing
 * errors also release the row and answer 500 so Polar retries later.
 *
 * Which workspace: the existing row for a known subscription; else `metadata.org_id` (set by our checkout — when it is
 * present it is the ONLY candidate, never replaced by `customer.external_id`, which may name another workspace of the
 * same customer); else `customer.external_id`.
 *
 * Orphans (WIPE-01): an access-granting event (active / trialing / past_due) for a workspace that does not exist
 * (e.g. deleted by the retention wipe while the payment was going through) is revoked at Polar at once and logged as
 * `[polar] ALERT orphan subscription …` (console.error) so staff can refund the customer. If Polar can't be reached the
 * delivery fails (503) and Polar retries it; without POLAR_ACCESS_TOKEN only the alert is logged.
 *
 * Events for a subscription we already know always update its status, period end and cancel flag — even when its
 * product id is not (or no longer) configured: a revoke / cancel must never be dropped (the stored plan is kept).
 */
import { ACTIVE_SUBSCRIPTION_STATUSES, isPlanId, type BillingInterval } from '@qrforge/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { changes, first, run, stmt, batch } from '../lib/db';
import { clearExpiryIfActive } from '../lib/expiry';
import { HttpError } from '../lib/http';
import {
  PolarApiError,
  PolarSubscriptionSchema,
  PolarWebhookEnvelopeSchema,
  isSubscriptionEvent,
  planForProductId,
  polarConfigured,
  revokeSubscription,
  toSubscriptionUpdate,
  verifyWebhook,
  type SubscriptionUpdate,
} from '../lib/polar';
import { invalidateOrgPlanCache } from '../scan/cache';

export const webhooksRoutes = new Hono<AppEnv>();

/** Polar payloads are small JSON documents; anything bigger is not from Polar. */
const MAX_WEBHOOK_BYTES = 512 * 1024;

/** Prefix of the staff alert for a subscription whose workspace does not exist (stable: alerting rules match it). */
export const ORPHAN_SUBSCRIPTION_ALERT = '[polar] ALERT orphan subscription';

type HandleResult =
  | { handled: true; orgId: string; subscriptionId: string; unknownProduct?: boolean }
  | { handled: false; reason: 'unknown_org'; namedOrgId: string }
  | { handled: false; reason: 'unknown_product' | 'missing_org' | 'stale_event' };

/** Frees a webhook id so a redelivery of the same event is processed (not answered as a duplicate). */
async function releaseClaim(env: Env, id: string): Promise<void> {
  await run(env.DB, 'DELETE FROM webhook_events WHERE id = ?', id).catch(() => undefined);
}

webhooksRoutes.post('/polar', async (c) => {
  const env = c.env;
  if (!env.POLAR_WEBHOOK_SECRET) {
    console.error('[polar] webhook received but POLAR_WEBHOOK_SECRET is not set');
    throw new HttpError('internal', 'Webhooks are not configured.', { status: 503 });
  }

  const declared = Number(c.req.header('Content-Length') ?? '0');
  if (declared > MAX_WEBHOOK_BYTES) throw new HttpError('payload_too_large');
  const raw = new Uint8Array(await c.req.arrayBuffer());
  if (raw.byteLength > MAX_WEBHOOK_BYTES) throw new HttpError('payload_too_large');

  const verification = await verifyWebhook(raw, c.req.raw.headers, env.POLAR_WEBHOOK_SECRET);
  if (!verification.ok) {
    console.warn(`[polar] rejected webhook: ${verification.reason}`);
    throw new HttpError('unauthenticated', 'Invalid webhook signature.');
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    throw new HttpError('validation', 'Webhook body must be JSON.');
  }
  const envelope = PolarWebhookEnvelopeSchema.safeParse(payload);
  if (!envelope.success) throw new HttpError('validation', 'Unexpected webhook payload.');
  const { type, data } = envelope.data;

  if (!isSubscriptionEvent(type)) {
    return c.json({ ok: true, ignored: true, type }, 202);
  }

  // Idempotency: first delivery claims the webhook id; retries/duplicates stop here.
  const receivedAt = Date.now();
  const claimed = changes(
    await run(
      env.DB,
      'INSERT OR IGNORE INTO webhook_events (id, type, received_at) VALUES (?, ?, ?)',
      verification.id,
      type,
      receivedAt,
    ),
  );
  if (claimed === 0) return c.json({ ok: true, duplicate: true });

  try {
    const sub = PolarSubscriptionSchema.safeParse(data);
    if (!sub.success) {
      console.warn(`[polar] ${type} ${verification.id}: payload is not a subscription`, sub.error.issues[0]);
      await releaseClaim(env, verification.id);
      return c.json({ ok: true, ignored: true, reason: 'invalid_subscription' }, 202);
    }
    const update = toSubscriptionUpdate(type, sub.data, receivedAt);
    const result = await applySubscriptionUpdate(env, update, receivedAt);
    if (!result.handled && result.reason === 'unknown_org' && grantsAccess(update.status)) {
      return await handleOrphan(c, update, result.namedOrgId, verification.id);
    }
    if (!result.handled) {
      console.warn(
        `[polar] ${type} ${verification.id} for subscription ${update.subscriptionId} ignored: ${result.reason}` +
          (result.reason === 'unknown_product' ? ` (product ${update.productId})` : ''),
      );
      // Out-of-order (stale) events are done for good; everything else may become processable after a config fix.
      if (result.reason !== 'stale_event') await releaseClaim(env, verification.id);
      return c.json({ ok: true, ignored: true, reason: result.reason }, 202);
    }
    if (result.unknownProduct) {
      console.warn(
        `[polar] ${type} ${verification.id}: product ${update.productId} is not configured; status of known subscription ` +
          `${update.subscriptionId} updated, plan kept`,
      );
    }
    return c.json({ ok: true });
  } catch (err) {
    // Release the claim so Polar's retry is processed.
    await run(env.DB, 'DELETE FROM webhook_events WHERE id = ?', verification.id).catch(() => undefined);
    throw err;
  }
});

/**
 * Upserts the subscription row and links the org to its Polar customer.
 * Out-of-order deliveries: a row is only overwritten by data at least as recent (Polar `modified_at`, stored in
 * `updated_at`), and a revoked subscription never comes back to life through a late event.
 */
export async function applySubscriptionUpdate(
  env: Env,
  u: SubscriptionUpdate,
  now: number = Date.now(),
): Promise<HandleResult> {
  // Existing row decides the org for known subscriptions (an event can never move a subscription to another org).
  const existing = await first<{ org_id: string }>(
    env.DB,
    'SELECT org_id FROM subscriptions WHERE id = ?',
    u.subscriptionId,
  );
  const candidates = existing ? [existing.org_id] : subscriptionOrgCandidates(u);
  if (candidates.length === 0) return { handled: false, reason: 'missing_org' };
  // First candidate that exists. (With metadata.org_id there is only that one: a deleted metadata workspace makes the
  // subscription an orphan, it is never attached to the customer's other workspace.)
  let orgId: string | null = null;
  for (const id of candidates) {
    if (await first<{ id: string }>(env.DB, 'SELECT id FROM orgs WHERE id = ?', id)) {
      orgId = id;
      break;
    }
  }
  if (!orgId) return { handled: false, reason: 'unknown_org', namedOrgId: candidates[0] };

  const version = u.modifiedAt ?? now;
  const mapped = u.productId ? planForProductId(env, u.productId) : null;
  if (!mapped || !isPlanId(mapped.plan)) {
    if (!existing) return { handled: false, reason: 'unknown_product' };
    // Known subscription, unmapped product (rotated / missing POLAR_PRODUCT_* env): status changes still apply.
    const [update] = await batch(env.DB, [
      stmt(
        env.DB,
        `UPDATE subscriptions SET status = ?1, current_period_end = ?2, cancel_at_period_end = ?3,
                polar_customer_id = COALESCE(?4, polar_customer_id), updated_at = ?5
          WHERE id = ?6 AND ?5 >= updated_at AND (status <> 'revoked' OR ?1 = 'revoked')`,
        u.status,
        u.currentPeriodEnd,
        u.cancelAtPeriodEnd,
        u.customerId,
        version,
        u.subscriptionId,
      ),
    ]);
    await syncExpiry(env, orgId, now);
    await invalidateOrgPlanCache(env, orgId);
    if (changes(update) === 0) return { handled: false, reason: 'stale_event' };
    return { handled: true, orgId, subscriptionId: u.subscriptionId, unknownProduct: true };
  }
  const interval: BillingInterval = mapped.interval;

  const [upsert] = await batch(env.DB, [
    stmt(
      env.DB,
      `INSERT INTO subscriptions (id, org_id, plan, interval, status, current_period_end, cancel_at_period_end,
                                  polar_customer_id, polar_product_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
       ON CONFLICT (id) DO UPDATE SET
         plan = excluded.plan,
         interval = excluded.interval,
         status = excluded.status,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = excluded.cancel_at_period_end,
         polar_customer_id = COALESCE(excluded.polar_customer_id, subscriptions.polar_customer_id),
         polar_product_id = excluded.polar_product_id,
         updated_at = excluded.updated_at
       WHERE excluded.updated_at >= subscriptions.updated_at
         AND (subscriptions.status <> 'revoked' OR excluded.status = 'revoked')`,
      u.subscriptionId,
      orgId,
      mapped.plan,
      interval,
      u.status,
      u.currentPeriodEnd,
      u.cancelAtPeriodEnd,
      u.customerId,
      u.productId,
      now,
      version,
    ),
    stmt(
      env.DB,
      `UPDATE orgs SET polar_customer_id = ?1
        WHERE id = ?2 AND ?1 IS NOT NULL AND (polar_customer_id IS NULL OR polar_customer_id <> ?1)`,
      u.customerId,
      orgId,
    ),
  ]);

  await syncExpiry(env, orgId, now);
  await invalidateOrgPlanCache(env, orgId);
  if (changes(upsert) === 0) return { handled: false, reason: 'stale_event' };
  return { handled: true, orgId, subscriptionId: u.subscriptionId };
}

/**
 * Workspaces a NEW subscription may belong to, most reliable first: `metadata.org_id` alone when present (our checkout
 * always sets it to the workspace that pays), else `customer.external_id`. (Updates built without the split fields —
 * older callers — fall back to orgIdCandidates.)
 */
function subscriptionOrgCandidates(u: SubscriptionUpdate): string[] {
  if (u.metadataOrgId !== undefined || u.externalOrgId !== undefined) {
    if (u.metadataOrgId) return [u.metadataOrgId];
    return u.externalOrgId ? [u.externalOrgId] : [];
  }
  return u.orgIdCandidates ?? (u.orgId ? [u.orgId] : []);
}

/** The subscription status grants access (and so bills): active, trialing, past_due. */
function grantsAccess(status: string): boolean {
  return (ACTIVE_SUBSCRIPTION_STATUSES as readonly string[]).includes(status);
}

/**
 * An access-granting subscription whose workspace does not exist (deleted — e.g. by the retention wipe while the
 * payment was going through — or never ours): nothing can serve it, so it is revoked at Polar right away and staff are
 * alerted (ORPHAN_SUBSCRIPTION_ALERT, console.error) to refund the customer. Revoked → 202 (done; the webhook id stays
 * claimed). Polar unreachable → the claim is released and the delivery fails (503), so Polar retries it. Without
 * POLAR_ACCESS_TOKEN nothing can be revoked: alert only, 202.
 */
async function handleOrphan(
  c: Context<AppEnv>,
  u: SubscriptionUpdate,
  namedOrgId: string,
  webhookId: string,
): Promise<Response> {
  const env = c.env;
  const what =
    `subscription ${u.subscriptionId} (status ${u.status}, customer ${u.customerId ?? 'unknown'}, product ` +
    `${u.productId ?? 'unknown'}) names workspace ${namedOrgId}, which does not exist (deleted?)`;
  if (!polarConfigured(env)) {
    console.error(
      `${ORPHAN_SUBSCRIPTION_ALERT}: ${what}. NOT revoked: POLAR_ACCESS_TOKEN is not set. Revoke it in the Polar ` +
        'dashboard and refund the customer.',
    );
    await releaseClaim(env, webhookId);
    return c.json({ ok: true, ignored: true, reason: 'unknown_org', revoked: false }, 202);
  }
  try {
    const result = await revokeSubscription(env, u.subscriptionId);
    console.error(
      `${ORPHAN_SUBSCRIPTION_ALERT}: ${what}. Revoked at Polar (${result}). Check whether the customer was charged ` +
        'and refund them.',
    );
    return c.json({ ok: true, ignored: true, reason: 'unknown_org', revoked: true }, 202);
  } catch (err) {
    console.error(
      `${ORPHAN_SUBSCRIPTION_ALERT}: ${what}. Revoking it at Polar failed ` +
        `(${err instanceof PolarApiError ? `${err.status} ${err.body.slice(0, 200)}` : String(err)}); Polar will retry this webhook.`,
    );
    await releaseClaim(env, webhookId);
    throw new HttpError('internal', 'This subscription could not be revoked yet. Please retry.', { status: 503 });
  }
}

/**
 * A subscription that grants access again ends the workspace's expiry at once: expired_at and the expiry emails are
 * reset (the plan cache is dropped right after, so its codes, files and dashboard come back). Best effort: the daily
 * cron clears it too, and the plan itself never depends on expired_at.
 */
async function syncExpiry(env: Env, orgId: string, now: number): Promise<void> {
  try {
    await clearExpiryIfActive(env, orgId, now);
  } catch (err) {
    console.error(`[polar] could not clear the recorded expiry of org ${orgId}`, err);
  }
}
