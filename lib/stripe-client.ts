import Stripe from 'stripe';
import { resolveAppUrl } from '@/lib/utils';

export function stripeId(reference: string | { id: string } | null | undefined) {
  return typeof reference === 'string' ? reference : reference?.id ?? null;
}

// Delay initialization until a request needs Stripe. Local builds have no payment secrets.
let stripeClient: Stripe | null = null;

function createStripeClient(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error(
      'STRIPE_SECRET_KEY is not set. Please add it to your .env.local file.\n' +
        'Get your test key from: https://dashboard.stripe.com/test/apikeys'
    );
  }

  return new Stripe(secretKey, {
    apiVersion: '2025-10-29.clover',
    typescript: true,
    // Cloudflare Workers hang on Stripe's default Node http client; fetch works everywhere.
    httpClient: Stripe.createFetchHttpClient(),
    appInfo: {
      name: 'LongCut',
      version: '1.0.0',
      url: 'https://github.com/SamuelZ12/longcut',
    },
  });
}

export function getStripeClient(): Stripe {
  return stripeClient ??= createStripeClient();
}

export async function checkoutPlan(stripe: Stripe, session: Stripe.Checkout.Session) {
  const ref = session.subscription;
  if (session.mode !== 'subscription' || !ref || session.status !== 'complete' ||
      !['paid', 'no_payment_required'].includes(session.payment_status)) return null;
  const plan = typeof ref === 'string' ? await stripe.subscriptions.retrieve(ref) : ref;
  return plan && ['active', 'trialing'].includes(plan.status) ? plan : null;
}

// A profile may contain an ID edited by its owner. Check the server-created customer metadata.
export async function verifiedCustomer(stripe: Stripe, customerId: string, userId: string) {
  const customer = await stripe.customers.retrieve(customerId);
  return !customer.deleted && customer.metadata?.supabase_user_id === userId && customer.id;
}

export function billingOrigin() {
  // Checkout URLs can include a session ID. Only trust configured deployment origins.
  const local = process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000';
  return new URL(resolveAppUrl() || local).origin;
}

export async function portalUrl(stripe: Stripe, customerId: string | null, userId: string) {
  const customer = customerId && await verifiedCustomer(stripe, customerId, userId);
  if (!customer) return null;
  const { url } = await stripe.billingPortal.sessions.create({ customer, return_url: `${billingOrigin()}/settings` });
  return url;
}

export function isStripeError(error: unknown): error is Stripe.errors.StripeError {
  return !!error && typeof error === 'object' && 'type' in error;
}

export const STRIPE_PRICE_IDS = {
  PRO_SUBSCRIPTION: process.env.STRIPE_PRO_PRICE_ID,
  PRO_SUBSCRIPTION_ANNUAL: process.env.STRIPE_PRO_ANNUAL_PRICE_ID,
  TOPUP_CREDITS: process.env.STRIPE_TOPUP_PRICE_ID,
  TOPUP_CREDITS_CNY: process.env.STRIPE_TOPUP_PRICE_ID_CNY,
} as const;
