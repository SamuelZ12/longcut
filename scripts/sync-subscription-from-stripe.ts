import { failure, printState, requireSubscriptionId, syncProfile } from './lib/subscription';
import { getStripeClient } from '../lib/stripe-client';
import { createServiceRoleClient } from '../lib/supabase/admin';
import { mapStripeSubscriptionToProfileUpdate } from '../lib/subscription-manager';

async function syncSubscriptionFromStripe(subscriptionId: string) {
  const stripe = getStripeClient();
  const supabase = createServiceRoleClient();

  console.log(`\nFetching subscription ${subscriptionId} from Stripe...`);

  try {
    await syncProfile(supabase, subscriptionId, {
      async prepare(profile) {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const updatePayload = mapStripeSubscriptionToProfileUpdate(subscription);

        console.log('\n📊 Stripe Subscription Data:');
        console.log(`  ID: ${subscription.id}`);
        console.log(`  Status: ${subscription.status}`);
        console.log(`  Cancel at period end: ${subscription.cancel_at_period_end}`);
        console.log(`  Current period end: ${updatePayload.subscription_current_period_end ?? 'N/A'}`);

        console.log(`\n👤 Found user: ${profile.email || profile.id}`);
        console.log('  Current DB state:');
        printState(profile, '    ');

        console.log('\n🔄 Updating database with Stripe data...');
        console.log('  Update payload:', JSON.stringify(updatePayload, null, 2));
        return updatePayload;
      },
      confirmation: '✅ Successfully synced subscription from Stripe to database!',
      report(updated) {
        console.log('\n✅ Updated DB state:');
        printState(updated, '  ');
        console.log(`  Period end: ${updated.subscription_current_period_end}`);
      },
    });
  } catch (error) {
    failure('❌ Error syncing subscription:', error);
  }
}

const subscriptionId = requireSubscriptionId('sync-subscription-from-stripe',
  '\nExample: npx tsx scripts/sync-subscription-from-stripe.ts sub_1ABC123...');
syncSubscriptionFromStripe(subscriptionId).catch(failure);
