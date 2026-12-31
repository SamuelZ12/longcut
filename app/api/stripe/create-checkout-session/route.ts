import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { DependencyUnavailableError } from '@/lib/dependency-unavailable';
import { required } from '@/lib/supabase/result';
import { apiError, requestFields, unavailableResponse } from '@/lib/api-error';
import { z } from 'zod';
import { withUser, type Viewer, SECURITY_PRESETS } from '@/lib/security-middleware';
import { billingOrigin, getStripeClient, isStripeError, portalUrl, STRIPE_PRICE_IDS, verifiedCustomer } from '@/lib/stripe-client';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { endedPlan, planLapsed, updateSubscription } from '@/lib/subscription-manager';
import { formatValidationError } from '@/lib/validation';

const checkout = z.object({
  priceType: z.enum(['subscription', 'subscription_annual', 'topup']),
  currency: z.enum(['usd', 'cny']).default('usd'),
});

// We heard nothing from Stripe after this plan's period ended, so ask whether it is still running.
async function lapsedPlanEnded(planId: string, userId: string) {
  const stripe = getStripeClient();
  const plan = await stripe.subscriptions.retrieve(planId);
  if (plan.status === 'canceled' || plan.status === 'incomplete_expired') {
    await required('billing-customer', () => createServiceRoleClient().from('profiles').update(endedPlan)
      .eq('id', userId).eq('stripe_subscription_id', planId));
    return true;
  }
  await updateSubscription(createServiceRoleClient(), userId, plan, stripe);
  return false;
}

async function customerFor({ user, supabase }: Viewer, email: string, customerId: string | null) {
  const stripe = getStripeClient();
  if (customerId) return verifiedCustomer(stripe, customerId, user.id);
  const customer = await stripe.customers.create({ email, metadata: { supabase_user_id: user.id } }, {
    idempotencyKey: `customer/${user.id}`,
  });
  const { count } = await required('billing-customer', () => supabase.from('profiles')
    .update({ stripe_customer_id: customer.id }, { count: 'exact' })
    .eq('id', user.id).is('stripe_customer_id', null));
  if (count === 1) return customer.id;
  // A concurrent checkout may already have linked the account.
  const { data } = await required('billing-customer', () => supabase.from('profiles').select('stripe_customer_id').eq('id', user.id).maybeSingle());
  return data?.stripe_customer_id && verifiedCustomer(stripe, data.stripe_customer_id, user.id);
}

function checkoutError(error: unknown) {
  if (!isStripeError(error)) return 'Failed to create checkout session';
  if (error.code !== 'resource_missing') return 'Payment processing error. Please try again.';
  if (!error.message?.includes('similar object exists in')) {
    return 'Invalid payment configuration. The selected plan is not available. Please contact support.';
  }
  const [mode, other] = process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_') ? ['test', 'live'] : ['live', 'test'];
  return `Configuration error: This price exists in ${other} mode, but you're using ${mode} mode keys. Please update your environment variables to use the correct price IDs for ${mode} mode.`;
}

async function handler(req: NextRequest, viewer: Viewer) {
  const { user, supabase } = viewer;
  try {
    const { data: profile } = await required('billing-customer', () => supabase.from('profiles')
      .select('email, subscription_tier, subscription_status, stripe_customer_id, stripe_subscription_id, subscription_current_period_end')
      .eq('id', user.id).maybeSingle());
    if (!profile) return apiError(404, 'User profile not found');
    const email = user.email || profile.email;
    if (!email) return apiError(400, 'User email not found');

    const parsed = checkout.safeParse(await requestFields(req));
    if (!parsed.success) return apiError(400, 'Validation failed', formatValidationError(parsed.error));
    const { priceType, currency } = parsed.data;
    // A scheduled cancellation can be resumed. Never open a second renewing plan.
    if (priceType !== 'topup' && profile.stripe_subscription_id && profile.subscription_status !== 'canceled' &&
        !(planLapsed(profile) && await lapsedPlanEnded(profile.stripe_subscription_id, user.id))) {
      const url = await portalUrl(getStripeClient(), profile.stripe_customer_id, user.id);
      if (!url) return apiError(500, 'Unable to process payment setup');
      return NextResponse.json({ url });
    }
    const customer = await customerFor(viewer, email, profile.stripe_customer_id);
    if (!customer) return apiError(500, 'Unable to process payment setup');

    const prices = STRIPE_PRICE_IDS;
    const { price, billingPeriod } = {
      subscription: { price: prices.PRO_SUBSCRIPTION, billingPeriod: 'monthly' },
      subscription_annual: { price: prices.PRO_SUBSCRIPTION_ANNUAL, billingPeriod: 'annual' },
      topup: { price: (currency === 'cny' && prices.TOPUP_CREDITS_CNY) || prices.TOPUP_CREDITS, billingPeriod: null },
    }[priceType];
    if (!price) return apiError(500, 'Subscription configuration error. Please contact support.');

    const settings = `${billingOrigin()}/settings`;
    const purchase: Stripe.Checkout.SessionCreateParams = billingPeriod ? {
      mode: 'subscription',
      payment_method_types: ['card'],
      subscription_data: { metadata: { userId: user.id, billingPeriod } },
    } : {
      mode: 'payment',
      payment_method_types: ['card', 'alipay', 'wechat_pay'],
      payment_method_options: { wechat_pay: { client: 'web' } },
    };
    const session = await getStripeClient().checkout.sessions.create({
      customer, ...purchase,
      line_items: [{ price, quantity: 1 }],
      success_url: `${settings}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${settings}?canceled=true`,
      metadata: { userId: user.id, priceType },
      allow_promotion_codes: true,
    }, billingPeriod ? {
      // Repeated clicks and concurrent tabs should resolve to one hosted checkout.
      idempotencyKey: `checkout/${customer}/${price}/${Math.floor(Date.now() / 600_000)}`,
    } : undefined);
    return NextResponse.json({ url: session.url });
  } catch (error) {
    if (error instanceof DependencyUnavailableError) return unavailableResponse();
    console.error('Error creating checkout session:', error);
    return apiError(500, checkoutError(error));
  }
}

export const POST = withUser(handler, SECURITY_PRESETS.BILLING);
