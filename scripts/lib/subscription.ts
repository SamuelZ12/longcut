import type Stripe from 'stripe';
import { mapStripeSubscriptionToProfileUpdate } from '../../lib/subscription-manager';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ProfilesRow, ProfilesUpdate } from '../../lib/supabase/types';

export function requireSubscriptionId(command: string, example?: string) {
  const id = process.argv[2]?.trim();
  if (process.argv.length === 3 && id && !id.startsWith('-')) return id;
  console.error(`❌ Usage: npx tsx scripts/${command}.ts <subscription_id>`);
  if (example) console.error(example);
  process.exit(1);
}

type Profile = Pick<ProfilesRow, 'id' | 'updated_at' | 'email' | 'subscription_tier' | 'subscription_status' | 'cancel_at_period_end'>;
type Updated = Pick<ProfilesRow, 'subscription_tier' | 'subscription_status' | 'cancel_at_period_end' | 'subscription_current_period_end'>;
const state = 'subscription_tier, subscription_status, cancel_at_period_end';

export function failure(...details: unknown[]) {
  process.exitCode = 1;
  console.error(...details);
}

// The same subscription can renew, pause or end during the remote read.
export function storePlan(client: SupabaseClient, profile: Pick<Profile, 'id' | 'updated_at'>, subscriptionId: string, values: ProfilesUpdate) {
  const write = client.from('profiles').update(values).eq('id', profile.id).eq('stripe_subscription_id', subscriptionId);
  if (profile.updated_at === null) write.is('updated_at', null);
  else write.eq('updated_at', profile.updated_at);
  return write.select(`${state}, subscription_current_period_end`).single<Updated>();
}

export async function syncProfile(
  client: SupabaseClient, subscriptionId: string,
  options: {
    prepare: (profile: Profile) => ProfilesUpdate | Promise<ProfilesUpdate>;
    confirmation: string;
    report?: (updated: Updated) => void;
  },
) {
  const { data: profile, error } = await client.from('profiles').select(`id, email, updated_at, ${state}`)
    .eq('stripe_subscription_id', subscriptionId).maybeSingle<Profile>();
  if (error || !profile) return failure('❌ Could not find user with this subscription:', error);

  const { data, error: failed } = await storePlan(client, profile, subscriptionId, await options.prepare(profile));
  if (failed) return failure('❌ Failed to update database:', failed);
  console.log(options.confirmation);
  options.report?.(data);
}

export function printState(profile: Partial<ProfilesRow>, indent: string, end = '') {
  console.log(`${indent}Tier: ${profile.subscription_tier}`);
  console.log(`${indent}Status: ${profile.subscription_status}`);
  console.log(`${indent}Cancel at period end: ${profile.cancel_at_period_end}${end}`);
}

// Never reconcile a different owner's plan or clear good dates on an ambiguous renewal.
export function syncValues(userId: string, plan: Parameters<typeof mapStripeSubscriptionToProfileUpdate>[0] & Pick<Stripe.Subscription, 'metadata'>) {
  if (plan.metadata?.userId && plan.metadata.userId !== userId) throw new Error('Subscription owner mismatch');
  const values = mapStripeSubscriptionToProfileUpdate(plan);
  if (values.stripe_subscription_id && (!values.subscription_current_period_start || !values.subscription_current_period_end)) {
    if (values.subscription_status === 'incomplete') {
      delete values.subscription_current_period_start;
      delete values.subscription_current_period_end;
      return values;
    }
    throw new Error('No unambiguous subscription period');
  }
  return values;
}
