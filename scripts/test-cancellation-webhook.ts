import { failure, printState, requireSubscriptionId, syncProfile } from './lib/subscription';
import { createServiceRoleClient } from '../lib/supabase/admin';
import { mapStripeSubscriptionToProfileUpdate } from '../lib/subscription-manager';

async function testCancellationWebhook(subscriptionId: string) {
  const supabase = createServiceRoleClient();

  console.log(`\n🧪 Testing cancellation webhook for subscription: ${subscriptionId}\n`);

  await syncProfile(supabase, subscriptionId, {
    prepare(profile) {
      console.log(`👤 Found user: ${profile.email || profile.id}`);
      console.log('📊 Current state:');
      printState(profile, '   ', '\n');

      // Simulate a Stripe subscription object with cancel_at_period_end = true
      const mockCancelledSubscription = {
        id: subscriptionId,
        status: 'active',
        cancel_at_period_end: true,
        current_period_start: Math.floor(Date.now() / 1000) - 86400, // 1 day ago
        current_period_end: Math.floor(Date.now() / 1000) + (29 * 86400), // 29 days from now
      } as const;

      console.log('🔄 Simulating subscription.updated webhook with cancellation...');
      console.log('   Simulated data:');
      console.log(`     status: active`);
      console.log(`     cancel_at_period_end: true`);
      console.log(`     period_end: ${new Date(mockCancelledSubscription.current_period_end * 1000).toISOString()}\n`);

      // Map to database update (same as webhook handler does)
      const updatePayload = mapStripeSubscriptionToProfileUpdate(mockCancelledSubscription);

      console.log('📝 Update payload:', JSON.stringify(updatePayload, null, 2), '\n');
      return updatePayload;
    },
    confirmation: '✅ Database updated successfully!\n',
    report(updated) {
      console.log('✅ New state in database:');
      printState(updated, '   ');
      console.log(`   Period end: ${updated.subscription_current_period_end}`);

      console.log('\n🎯 Expected UI behavior:');
      if (updated.cancel_at_period_end) {
        const endDate = new Date(updated.subscription_current_period_end!);
        console.log(`   - Status should show: "Cancels on ${endDate.toLocaleDateString()}"`);
        console.log(`   - Warning alert should appear`);
        console.log(`   - AlertCircle icon should display`);
      } else {
        console.log(`   - Status should show: "Active"`);
      }

      console.log('\n✅ Test complete! Refresh your settings page to see the changes.\n');
    },
  });
}

const subscriptionId = requireSubscriptionId('test-cancellation-webhook');
testCancellationWebhook(subscriptionId).catch(failure);
