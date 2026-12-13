import { createServiceRoleClient } from '../../lib/supabase/admin';
import type { ProfilesRow, ProfilesUpdate } from '../../lib/supabase/types';
import { loadLocalEnv } from './env';

type Command = 'add-credits' | 'grant-pro-access';

const lifetime = '2099-12-31';
// The video RPC adds up to 100 base credits using a signed integer.
const maxCredits = 2147483647 - 100;

function creditAmount(value = '') {
  const amount = Number(value);
  return /^\d+$/.test(value) && amount <= maxCredits ? amount : NaN;
}

function parse(command: Command, help: string) {
  const args = process.argv.slice(2);
  function usage(error?: string): never {
    if (error) console.error(`❌ Error: ${error}\n`);
    console.log(help);
    process.exit(1);
  }
  if (!args.length || args.includes('--help')) usage();
  const email = args.shift();
  if (!email || email.startsWith('--')) return usage('Email address is required as first argument');

  const pro = command === 'grant-pro-access';
  let credits = 0;
  let dryRun = false;
  let expires = new Date(lifetime);
  if (!pro) {
    const amount = args.shift();
    if (!amount || amount.startsWith('--')) return usage('Number of credits is required as second argument');
    credits = creditAmount(amount);
    if (!(credits > 0)) usage('Credits must be a positive number');
  }
  while (args.length) {
    const arg = args.shift();
    if (arg === '--dry-run') dryRun = true;
    else if (pro && arg === '--credits') {
      credits = creditAmount(args.shift());
      if (!(credits >= 0)) {
        console.error('❌ Error: --credits requires a positive number');
        process.exit(1);
      }
    } else if (pro && arg === '--expires') {
      const value = args.shift();
      const date = new Date(value ?? '');
      if (!(date.getTime() > Date.now()) || date.toISOString().slice(0, 10) !== value) {
        console.error(value ? `❌ Error: Invalid date format: ${value}` : '❌ Error: --expires requires a date (YYYY-MM-DD)');
        process.exit(1);
      }
      expires = date;
    } else usage(`Unknown option: ${arg}`);
  }
  return { email, credits, dryRun, pro, expires };
}

function display(profile: ProfilesRow, label: string, pro: boolean) {
  console.log(`\n${label}:`);
  console.log(`  Email: ${profile.email}`);
  console.log(`  Tier: ${profile.subscription_tier || 'none'}`);
  console.log(`  Status: ${profile.subscription_status || 'none'}`);
  if (pro) console.log(`  Period End: ${profile.subscription_current_period_end || 'none'}`);
  console.log(`  Top-up Credits: ${profile.topup_credits}`);
  if (pro) {
    console.log(`  Stripe Customer: ${profile.stripe_customer_id || 'none'}`);
    console.log(`  Stripe Subscription: ${profile.stripe_subscription_id || 'none'}`);
  }
}

async function updateProfile({ email, credits, dryRun, pro, expires }: ReturnType<typeof parse>) {
  const client = createServiceRoleClient();
  const start = new Date().toISOString();
  const fields = pro
    ? 'id, email, subscription_tier, subscription_status, subscription_current_period_end, topup_credits, stripe_customer_id, stripe_subscription_id'
    : 'id, email, subscription_tier, subscription_status, topup_credits';
  console.log(`\n🔍 Looking up user: ${email}`);
  const { data: profile, error } = await client.from('profiles').select(`${fields}, updated_at`).eq('email', email).maybeSingle<ProfilesRow>();
  if (error) throw error;
  if (!profile) {
    console.error(`❌ Error: User not found with email: ${email}`);
    console.error('   Make sure the user has logged in at least once to create a profile.');
    process.exitCode = 1;
    return;
  }
  display(profile, '📋 Current Profile', pro);

  const updates: ProfilesUpdate = {};
  console.log('\n📝 Planned Changes:');
  if (pro) {
    if (profile.stripe_subscription_id) throw new Error('Cannot replace a Stripe subscription with a manual grant');
    updates.subscription_tier = 'pro';
    updates.subscription_status = 'active';
    if (profile.subscription_tier !== 'pro') updates.subscription_current_period_start = start;
    updates.subscription_current_period_end = expires.toISOString();
    updates.cancel_at_period_end = false;
    console.log(`  Subscription Tier: ${profile.subscription_tier || 'none'} → pro`);
    console.log(`  Subscription Status: ${profile.subscription_status || 'none'} → active`);
    if (updates.subscription_current_period_start) console.log(`  Period Start: ${start}`);
    console.log(`  Period End: ${profile.subscription_current_period_end || 'none'} → ${expires.toISOString()}`);
  }
  if (credits) {
    const current = profile.topup_credits || 0;
    if (current + credits > maxCredits) throw new Error('The resulting credit balance exceeds the database limit');
    updates.topup_credits = current + credits;
    console.log(`  Top-up Credits: ${current} → ${updates.topup_credits} (+${credits})`);
  }
  if (!pro) console.log('  (Subscription tier and status will NOT be modified)');
  if (dryRun) return console.log('\n✅ Dry run complete - no changes made');

  console.log('\n⚙️  Applying changes...');
  const write = client.from('profiles').update(updates).eq('id', profile.id);
  if (pro) write.is('stripe_subscription_id', null);
  // A concurrent webhook, purchase or debit invalidates this preview.
  for (const field of ['updated_at', 'topup_credits'] as const) {
    const value = profile[field];
    if (value === null) write.is(field, null);
    else write.eq(field, value);
  }
  const result = await write.select(fields).single<ProfilesRow>();
  if (result.error) {
    console.error('❌ Error updating profile:', result.error.code === 'PGRST116' ? 'Profile changed; retry the command.' : result.error);
    process.exitCode = 1;
    return;
  }
  display(result.data, '✅ Updated Profile', pro);
  if (!pro) return console.log(`\n🎉 Successfully added ${credits} credits to ${email}`);
  console.log(`\n🎉 Successfully granted Pro access to ${email}`);
  const endDay = expires.toISOString().slice(0, 10);
  console.log(endDay === lifetime
    ? '   (Lifetime access granted)'
    : `   (Period ends: ${endDay}. Revoke manually; renewal grace does not expire access.)`);
}

export function runProfileCommand(command: Command, help: string) {
  loadLocalEnv('   Make sure .env.local exists in the project root or environment variables are set via system\n');
  return updateProfile(parse(command, help)).catch(error => {
    console.error('❌ Unexpected error:', error);
    process.exit(1);
  });
}
