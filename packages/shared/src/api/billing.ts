/**
 * Billing (owner: W-BILLING). GET: any member; checkout/portal: admin+.
 *
 * - GET  /billing                          → BillingResponse
 * - POST /billing/checkout  CheckoutInput  → CheckoutResponse  (Polar checkout url; success_url = APP_URL/app/billing?checkout=success)
 * - POST /billing/portal                   → PortalResponse    (Polar customer portal url)
 * - POST /webhooks/polar  (public, raw body, Standard Webhooks signature) → 200/202
 */
import * as z from 'zod';
import { BILLING_INTERVALS, PLAN_IDS, type PlanId, type PlanInfo, type PlanPrices } from '../plans';

export interface BillingResponse {
  plan: PlanInfo;
  /** USD cents. */
  prices: Record<PlanId, PlanPrices>;
  /** The org has a Polar customer (portal can be opened). */
  portalAvailable: boolean;
  /** Polar is configured on the server (checkout can be started). */
  checkoutAvailable: boolean;
}

export const CheckoutInputSchema = z.object({
  plan: z.enum(PLAN_IDS),
  interval: z.enum(BILLING_INTERVALS).default('month'),
});
export type CheckoutInput = z.input<typeof CheckoutInputSchema>;

export interface CheckoutResponse {
  url: string;
}

export interface PortalResponse {
  url: string;
}

/** Polar webhook events we act on. Everything else → 202. */
export const POLAR_SUBSCRIPTION_EVENTS = [
  'subscription.created',
  'subscription.updated',
  'subscription.active',
  'subscription.canceled',
  'subscription.uncanceled',
  'subscription.revoked',
] as const;
export type PolarSubscriptionEvent = (typeof POLAR_SUBSCRIPTION_EVENTS)[number];
