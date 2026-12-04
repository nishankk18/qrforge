/**
 * Billing (SPEC §7 "Analytics & billing", §9 Polar). Mounted at `/api/billing`.
 *
 * - GET  /           any member → BillingResponse (effective plan, prices from shared PLANS, availability flags)
 * - POST /checkout   admin+     → CheckoutResponse (Polar hosted checkout for {plan, interval})
 * - POST /portal     admin+     → PortalResponse (Polar customer portal; needs a Polar customer or subscription)
 *
 * Prices always come from `PLANS` in packages/shared; Polar only knows product ids (env POLAR_PRODUCT_*).
 * All three stay available when the workspace's plan has ended (renewing is how a locked workspace comes back).
 *
 * Checkout and portal stamp `orgs.checkout_started_at` BEFORE calling Polar (WIPE-01): a payment may be under way
 * whose webhook has not arrived yet, so the retention wipe leaves the workspace alone for 24 hours after it. If the
 * workspace was deleted a moment earlier the stamp finds no row and the request answers 404 (no checkout is opened).
 */
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  PLAN_IDS,
  PLANS,
  trimTrailingSlashes,
  type PlanId,
  type PlanPrices,
} from '@qrforge/shared';
import {
  CheckoutInputSchema,
  type BillingResponse,
  type CheckoutResponse,
  type PortalResponse,
} from '@qrforge/shared/api';
import { Hono } from 'hono';
import type { AppEnv, Env } from '../env';
import { getOrgContext, requireOrg } from '../lib/context';
import { changes, count, first, run } from '../lib/db';
import { HttpError, conflict, readJson } from '../lib/http';
import {
  PolarApiError,
  checkoutConfigured,
  createCheckout,
  createCustomerSession,
  polarConfigured,
  productIdFor,
} from '../lib/polar';

export const billingRoutes = new Hono<AppEnv>();

/** 503 with a plain message when payments are not set up on this server. */
const notConfigured = (message = 'Payments are not set up yet. Please try again later or contact support.') =>
  new HttpError('internal', message, { status: 503 });

/** 502 when Polar fails (logged with details, generic message to the user). */
function providerError(err: unknown, action: string): HttpError {
  if (err instanceof PolarApiError) {
    console.error(`[billing] Polar ${action} failed: ${err.status} ${err.message} ${err.body}`);
  } else {
    console.error(`[billing] Polar ${action} failed`, err);
  }
  return new HttpError('internal', "We couldn't reach our payment provider. Please try again in a minute.", {
    status: 502,
  });
}

function allPrices(): Record<PlanId, PlanPrices> {
  return Object.fromEntries(PLAN_IDS.map((id) => [id, { ...PLANS[id].prices }])) as Record<PlanId, PlanPrices>;
}

const ACTIVE_STATUSES_SQL = ACTIVE_SUBSCRIPTION_STATUSES.map((s) => `'${s}'`).join(', ');

/** Subscriptions still billing the org (a second checkout would charge twice). */
async function activeSubscriptionCount(env: Env, orgId: string): Promise<number> {
  return count(
    env.DB,
    `SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = ? AND status IN (${ACTIVE_STATUSES_SQL})`,
    orgId,
  );
}

async function hasAnySubscription(env: Env, orgId: string): Promise<boolean> {
  return (await count(env.DB, 'SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = ?', orgId)) > 0;
}

/**
 * A payment may start now: the retention wipe leaves the workspace alone for 24 h (lib/expiry.ts wipeGuard). Throws
 * 404 when the workspace no longer exists (deleted between the session check and now).
 */
async function stampPaymentStart(env: Env, orgId: string): Promise<void> {
  const res = await run(env.DB, 'UPDATE orgs SET checkout_started_at = ? WHERE id = ?', Date.now(), orgId);
  if (changes(res) === 0) throw new HttpError('not_found', 'This workspace no longer exists.');
}

/** GET /api/billing */
billingRoutes.get('/', requireOrg('viewer', { allowExpired: true }), async (c) => {
  const { org, plan } = getOrgContext(c);
  const hasCustomer = !!org.polar_customer_id || (await hasAnySubscription(c.env, org.id));
  const body: BillingResponse = {
    plan,
    prices: allPrices(),
    portalAvailable: polarConfigured(c.env) && hasCustomer,
    checkoutAvailable: checkoutConfigured(c.env),
  };
  return c.json(body);
});

/** POST /api/billing/checkout {plan, interval} → {url} */
billingRoutes.post('/checkout', requireOrg('admin', { allowExpired: true }), async (c) => {
  const { user, org } = getOrgContext(c);
  const input = await readJson(c, CheckoutInputSchema);
  if (!polarConfigured(c.env)) throw notConfigured();
  const productId = productIdFor(c.env, input.plan, input.interval);
  if (!productId) {
    throw notConfigured(
      `The ${PLANS[input.plan].name} plan with ${input.interval === 'year' ? 'yearly' : 'monthly'} billing is not available right now. Please contact support.`,
    );
  }
  if ((await activeSubscriptionCount(c.env, org.id)) > 0) {
    throw conflict('You already have a subscription. Use "Manage billing" to change your plan or billing period.');
  }
  await stampPaymentStart(c.env, org.id);

  let url: string;
  try {
    url = await createCheckout(c.env, {
      productId,
      orgId: org.id,
      customerId: org.polar_customer_id,
      customerEmail: user.email,
      successUrl: `${trimTrailingSlashes(c.env.APP_URL)}/app/billing?checkout=success`,
    });
  } catch (err) {
    throw providerError(err, 'checkout');
  }
  const body: CheckoutResponse = { url };
  return c.json(body);
});

/** POST /api/billing/portal → {url} */
billingRoutes.post('/portal', requireOrg('admin', { allowExpired: true }), async (c) => {
  const { org } = getOrgContext(c);
  if (!polarConfigured(c.env)) throw notConfigured();
  if (!org.polar_customer_id && !(await hasAnySubscription(c.env, org.id))) {
    throw new HttpError('not_found', 'There is no billing account for this workspace yet. Choose a plan first.');
  }
  // The Polar customer is not always the one whose external_id is this org (Polar reuses customers by email), so
  // fall back to the customer recorded on this org's subscriptions before trying the org id as external id.
  const customerId =
    org.polar_customer_id ??
    (
      await first<{ polar_customer_id: string }>(
        c.env.DB,
        `SELECT polar_customer_id FROM subscriptions WHERE org_id = ? AND polar_customer_id IS NOT NULL
          ORDER BY updated_at DESC LIMIT 1`,
        org.id,
      )
    )?.polar_customer_id ??
    null;
  // The portal can pay an unpaid subscription or resume a canceled one: same 24 h hold on the retention wipe.
  await stampPaymentStart(c.env, org.id);
  let url: string;
  try {
    url = await createCustomerSession(c.env, { customerId, orgId: org.id });
  } catch (err) {
    throw providerError(err, 'customer session');
  }
  const body: PortalResponse = { url };
  return c.json(body);
});
