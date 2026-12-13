import { failure, syncValues, storePlan } from './lib/subscription';
import { errorMessage } from '../lib/error-message';
import { getStripeClient } from '../lib/stripe-client';
import { createServiceRoleClient } from '../lib/supabase/admin';

if (process.argv.length !== 2) {
  console.error('❌ Usage: npx tsx scripts/sync-all-subscriptions.ts');
  process.exit(1);
}

async function syncAllSubscriptions() {
  const stripe = getStripeClient();
  const supabase = createServiceRoleClient();

  console.log('\n🔄 Syncing all subscriptions from Stripe to database...\n');

  // Never claim to have synced everyone if the API truncated the response.
  const { data: profiles, count, error: fetchError } = await supabase
    .from('profiles')
    .select('id, email, updated_at, subscription_tier, subscription_status, cancel_at_period_end, stripe_subscription_id, subscription_current_period_start, subscription_current_period_end', { count: 'exact' })
    .eq('subscription_tier', 'pro')
    .not('stripe_subscription_id', 'is', null);

  if (fetchError || !profiles) {
    failure('❌ Failed to fetch profiles:', fetchError);
    return;
  }

  if (count !== profiles.length) throw new Error('Incomplete list of subscriptions; no changes made');
  console.log(`Found ${profiles.length} pro subscriptions in database\n`);

  let synced = 0;
  let errors = 0;
  let mismatches = 0;

  for (const profile of profiles) {
    try {
      console.log(`\n📊 Processing: ${profile.email || profile.id}`);
      console.log(`   Subscription ID: ${profile.stripe_subscription_id}`);

      const subscription = await stripe.subscriptions.retrieve(profile.stripe_subscription_id!);

      const dbCancelFlag = Boolean(profile.cancel_at_period_end);
      const stripeCancelFlag = Boolean(subscription.cancel_at_period_end);

      console.log(`   Stripe: status=${subscription.status}, cancel_at_period_end=${stripeCancelFlag}`);
      console.log(`   DB: status=${profile.subscription_status}, cancel_at_period_end=${dbCancelFlag}`);

      const update = syncValues(profile.id, subscription);
      if (!subscription.metadata?.userId) {
        const owner = await supabase.from('profiles').select('id').eq('stripe_subscription_id', subscription.id).single();
        if (owner.error) throw new Error(`${owner.error.code}: ${owner.error.message}`);
        if (owner.data?.id !== profile.id) throw new Error('No unique subscription owner');
      }
      const samePeriod = (['subscription_current_period_start', 'subscription_current_period_end'] as const)
        .every(field => Date.parse(profile[field]) === Date.parse(update[field] ?? '') || profile[field] === update[field]);
      if (samePeriod && profile.subscription_tier === update.subscription_tier &&
          profile.subscription_status === update.subscription_status && dbCancelFlag === update.cancel_at_period_end) {
        console.log('   ✓ Already in sync');
        continue;
      }

      mismatches++;
      console.log('   ⚠️  MISMATCH DETECTED - syncing...');
      const { error } = await storePlan(supabase, profile, subscription.id, update);
      if (error) {
        console.error('   ❌ Update failed:', error.message);
        errors++;
      } else {
        console.log('   ✅ Synced successfully');
        synced++;
      }
    } catch (error) {
      console.error(`   ❌ Error:`, errorMessage(error));
      errors++;
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log(`\n📈 Sync Summary:`);
  console.log(`   Total subscriptions: ${profiles.length}`);
  console.log(`   Mismatches found: ${mismatches}`);
  console.log(`   Successfully synced: ${synced}`);
  console.log(`   Errors: ${errors}`);
  if (errors) process.exitCode = 1;
  console.log('\n' + '='.repeat(60) + '\n');
}

syncAllSubscriptions().catch(failure);
