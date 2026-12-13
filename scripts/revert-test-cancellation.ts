import { failure, requireSubscriptionId, syncProfile } from './lib/subscription';
import { getStripeClient } from '../lib/stripe-client';
import { createServiceRoleClient } from '../lib/supabase/admin';
import { mapStripeSubscriptionToProfileUpdate } from '../lib/subscription-manager';

async function revertTestCancellation(subscriptionId: string) {
  const stripe = getStripeClient();
  const supabase = createServiceRoleClient();

  console.log(`\n🔄 Reverting test cancellation for subscription: ${subscriptionId}\n`);

  await syncProfile(supabase, subscriptionId, {
    async prepare() {
      // Fetch actual state from Stripe
      const subscription = await stripe.subscriptions.retrieve(subscriptionId);

      console.log('📊 Actual Stripe state:');
      console.log(`   status: ${subscription.status}`);
      console.log(`   cancel_at_period_end: ${subscription.cancel_at_period_end}\n`);

      return mapStripeSubscriptionToProfileUpdate(subscription);
    },
    confirmation: '✅ Database synced with actual Stripe state\n',
  });
}

const subscriptionId = requireSubscriptionId('revert-test-cancellation');
revertTestCancellation(subscriptionId).catch(failure);
