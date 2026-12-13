import { NextRequest, NextResponse } from 'next/server';
import { apiError, requestFields } from '@/lib/api-error';
import { z } from 'zod';

import { checkoutPlan, getStripeClient, isStripeError, stripeId } from '@/lib/stripe-client';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { withUser, type Viewer } from '@/lib/security-middleware';
import { mapStripeSubscriptionToProfileUpdate, updateSubscription } from '@/lib/subscription-manager';
import { processTopupCheckout } from '@/lib/stripe-topup';

const requestSchema = z.object({
  sessionId: z.string().min(1, 'Missing checkout session'),
});

async function handler(req: NextRequest, { user }: Viewer) {
  try {
    const input = requestSchema.safeParse(await requestFields(req));
    if (!input.success) return apiError(400, input.error.issues[0]?.message ?? 'Invalid request');

    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.retrieve(input.data.sessionId, {
      expand: ['subscription'],
    }).catch(error => {
      if (isStripeError(error) && error.code === 'resource_missing') return null;
      throw error;
    });

    if (!session) return apiError(404, 'Checkout session not found');

    const sessionUserId = session.metadata?.userId;
    if (!sessionUserId || sessionUserId !== user.id) return apiError(403, 'Session does not belong to this user');

    const serviceClient = createServiceRoleClient();

    if (session.mode === 'payment' && session.metadata?.priceType === 'topup') {
      const topupResult = await processTopupCheckout(session, serviceClient);

      if (!topupResult) return apiError(400, 'Unable to process top-up purchase');
      return NextResponse.json({ updated: topupResult.creditsAdded > 0, type: 'topup', ...topupResult });
    }

    const subscription = await checkoutPlan(stripe, session);
    if (!subscription) return NextResponse.json({ status: 'noop', updated: false, type: 'unknown' });

    const values = mapStripeSubscriptionToProfileUpdate(subscription);
    const { error, count } = await updateSubscription(serviceClient, user.id, {
      ...values, stripe_customer_id: stripeId(session.customer),
    }, subscription.metadata?.replaces);
    if (error) return apiError(500, 'Failed to update subscription');
    if (count === 0) {
      return NextResponse.json({ error: 'Profile not found', status: 'subscription_pending' }, { status: 404 });
    }
    return NextResponse.json({
      updated: true, type: 'subscription', tier: 'pro', status: subscription.status,
      cancelAtPeriodEnd: values.cancel_at_period_end,
      currentPeriodStart: values.subscription_current_period_start,
      currentPeriodEnd: values.subscription_current_period_end,
    });
  } catch (error) {
    console.error('Error confirming checkout session:', error);
    return apiError(500, 'Failed to confirm checkout');
  }
}

export const POST = withUser(handler);
