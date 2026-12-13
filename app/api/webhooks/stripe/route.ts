import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { apiError } from '@/lib/api-error';
import { checked } from '@/lib/supabase/result';
import { checkoutPlan, getStripeClient, stripeId } from '@/lib/stripe-client';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { endedPlan, mapStripeSubscriptionToProfileUpdate, updateSubscription } from '@/lib/subscription-manager';
import { processTopupCheckout } from '@/lib/stripe-topup';
import { AuditLogger } from '@/lib/audit-logger';
import type { ProfilesUpdate } from '@/lib/supabase/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return apiError(500, 'Webhook secret not configured');

  const client = createServiceRoleClient();
  const stripe = getStripeClient();
  let locked: string | undefined;
  try {
    const body = await req.text();
    const signature = req.headers.get('stripe-signature');
    if (!signature) return apiError(400, 'Missing signature');
    const event = await stripe.webhooks.constructEventAsync(body, signature, secret);
    const { error } = await client.from('stripe_events').insert({ event_id: event.id });
    if (error && error.code !== '23505') throw error;
    if (!error) locked = event.id;
    // A worker can disappear after inserting the event but before granting a
    // purchase. The payment receipt is the authoritative deduplication key.
    const purchase = (event.type === 'checkout.session.async_payment_succeeded' ||
      event.type === 'checkout.session.completed') && event.data.object.mode === 'payment';
    if (locked || purchase) await dispatch(event, client, stripe);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Error processing webhook:', error);
    // Only the worker that inserted the event may release it for retry.
    if (locked) {
      const { error: failure } = await client.from('stripe_events').delete().eq('event_id', locked);
      if (failure) console.error('Failed to release Stripe event lock:', failure);
    }
    if (error instanceof Error && error.message.includes('signature')) {
      return apiError(400, 'Invalid signature');
    }
    return apiError(500, 'Webhook processing failed');
  }
}

async function dispatch(event: Stripe.Event, client: SupabaseClient, stripe: Stripe) {
  switch (event.type) {
    case 'checkout.session.async_payment_succeeded':
      return processTopupCheckout(event.data.object, client);
    case 'checkout.session.completed':
      return checkout(event.data.object, client, stripe);
    case 'customer.subscription.created':
    case 'customer.subscription.paused':
    case 'customer.subscription.resumed':
    case 'customer.subscription.updated': {
      // Delivery order is independent of the subscription's current state.
      const current = await stripe.subscriptions.retrieve(event.data.object.id);
      const activation = event.type === 'customer.subscription.created' || event.data.previous_attributes?.status === 'incomplete';
      return subscriptionChanged(current, client, stripe, activation);
    }
    case 'customer.subscription.deleted':
      return subscriptionChanged({ ...event.data.object, status: 'canceled' }, client, stripe);
    case 'invoice.payment_succeeded':
    case 'invoice.payment_failed':
      return invoicePaid(event.data.object, client, stripe, event.type === 'invoice.payment_succeeded');
  }
}

async function applyPlan(client: SupabaseClient, userId: string, subscription: Stripe.Subscription, stripe: Stripe) {
  const result = await updateSubscription(client, userId, subscription, stripe);
  if (result === null) throw new Error('Profile not found');
  return result;
}

// A customer can replace a subscription before the old cancellation arrives.
async function patchCurrent(client: SupabaseClient, plan: Stripe.Subscription, values: ProfilesUpdate) {
  // Older plans have no owner metadata. Require a unique link before writing.
  const owner = plan.metadata?.userId ?? checked(await client.from('profiles')
    .select('id').eq('stripe_subscription_id', plan.id).maybeSingle()).data?.id;
  if (!owner) return;
  const { data } = checked(await client.from('profiles').update(values)
    .eq('stripe_subscription_id', plan.id).eq('id', owner).select('id'));
  return data?.[0]?.id;
}

async function checkout(session: Stripe.Checkout.Session, client: SupabaseClient, stripe: Stripe) {
  if (session.mode === 'payment') return processTopupCheckout(session, client);
  const userId = session.metadata?.userId;
  const subscription = await checkoutPlan(stripe, session);
  if (!userId || !subscription) return;
  const applied = await applyPlan(client, userId, subscription, stripe);
  if (!applied) return;
  await AuditLogger.log({
    userId, action: 'SUBSCRIPTION_CREATED', resourceType: 'subscription', resourceId: subscription.id,
    details: { tier: 'pro', status: applied.subscription_status },
  }, client);
}

async function subscriptionChanged(subscription: Stripe.Subscription, client: SupabaseClient, stripe: Stripe, activation = false) {
  const { id, metadata, status } = subscription;
  let values = mapStripeSubscriptionToProfileUpdate(subscription);
  if (values.subscription_tier === 'free') {
    const userId = await patchCurrent(client, subscription, endedPlan);
    if (!userId && metadata?.userId) {
      // Invalidate a concurrent first activation even if it has not installed
      // its ID yet. The profiles trigger advances updated_at on every write.
      checked(await client.from('profiles').update({ stripe_subscription_id: null })
        .eq('id', metadata.userId).is('stripe_subscription_id', null));
    }
    if (userId) await AuditLogger.log({
      userId, action: 'SUBSCRIPTION_CANCELED', resourceType: 'subscription', resourceId: id,
      details: { downgradedToFree: true },
    }, client);
    return;
  }
  let userId = metadata?.userId;
  if (activation && userId) {
    if (!['active', 'trialing'].includes(status)) return;
    const applied = await applyPlan(client, userId, subscription, stripe);
    if (!applied) return;
    values = applied;
  } else {
    userId = await patchCurrent(client, subscription, values);
    if (!userId) {
      // A missing profile should retry. A retired plan should not.
      if (metadata?.userId) checked(await client.from('profiles').select('id').eq('id', metadata.userId).single());
      return;
    }
  }
  return AuditLogger.log({
    userId, action: 'SUBSCRIPTION_UPDATED', resourceType: 'subscription', resourceId: id,
    details: { status: values.subscription_status, cancelAtPeriodEnd: values.cancel_at_period_end },
  }, client);
}

async function invoicePaid(invoice: Stripe.Invoice, client: SupabaseClient, stripe: Stripe, paid: boolean) {
  const ref = (invoice as Stripe.Invoice & { subscription?: string | Stripe.Subscription | null }).subscription;
  const subscriptionId = stripeId(ref ?? invoice.parent?.subscription_details?.subscription);
  if (!subscriptionId) return;
  const plan = await stripe.subscriptions.retrieve(subscriptionId);
  const values = mapStripeSubscriptionToProfileUpdate(plan);
  if (values.subscription_tier === 'free') return subscriptionChanged(plan, client, stripe);
  const userId = await patchCurrent(client, plan, values);
  if (!paid && userId) {
    await AuditLogger.log({
      userId, action: 'PAYMENT_FAILED', resourceType: 'invoice',
      resourceId: invoice.id, details: { subscriptionId },
    }, client);
  }
}
