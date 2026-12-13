import { createClient } from '@/lib/supabase/server';
import { getStripeClient } from '@/lib/stripe-client';
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { required } from './supabase/result';
import type { ProfilesUpdate, SubscriptionStatus, SubscriptionTier } from '@/lib/supabase/types';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

export type { SubscriptionStatus, SubscriptionTier };

type DatabaseClient = SupabaseClient;
type AccountOptions = { client: DatabaseClient; now?: Date };

export const IMAGE_TIER_LIMITS = { free: 1, pro: 100 };

// Checking usage and recording a credit must use the same limit for a given tier.
const allowances = {
  video: {
    limits: { free: 3, pro: 100 }, rpc: 'get_usage_breakdown',
    usage: 'usage', credit: 'credit-record',
  },
  image: {
    limits: IMAGE_TIER_LIMITS, rpc: 'get_image_usage_breakdown',
    usage: 'image-usage', credit: 'image-credit-record',
  },
};
type Allowance = keyof typeof allowances;
const DAY_MS = 24 * 60 * 60 * 1000;
const CYCLE_MS = 30 * DAY_MS;

function asDate(value?: string | null) {
  return value ? new Date(value) : null;
}

export async function getUserSubscriptionStatus(userId: string, { client }: AccountOptions) {
  const { data: profile } = await required('subscription', () => client.from('profiles')
    .select('full_name, created_at, subscription_tier, subscription_status, stripe_customer_id, subscription_current_period_start, subscription_current_period_end, cancel_at_period_end, topup_credits')
    .eq('id', userId)
    .maybeSingle<ProfilesUpdate>());

  // Profiles are optional. A failed read must never grant a default allowance.
  return {
    tier: profile?.subscription_tier ?? 'free',
    status: profile?.subscription_status ?? null,
    stripeCustomerId: profile?.stripe_customer_id ?? null,
    currentPeriodStart: asDate(profile?.subscription_current_period_start),
    currentPeriodEnd: asDate(profile?.subscription_current_period_end),
    cancelAtPeriodEnd: !!profile?.cancel_at_period_end,
    topupCredits: Number(profile?.topup_credits ?? 0),
    userCreatedAt: asDate(profile?.created_at),
    fullName: profile?.full_name ?? '',
  };
}

type Subscription = Awaited<ReturnType<typeof getUserSubscriptionStatus>>;

function billingPeriod(subscription: Subscription, now: Date) {
  const { tier, currentPeriodStart, currentPeriodEnd, userCreatedAt } = subscription;
  if (tier === 'pro' && currentPeriodStart && currentPeriodEnd) {
    return { periodStart: currentPeriodStart, periodEnd: currentPeriodEnd };
  }
  if (!userCreatedAt) return { periodStart: new Date(now.getTime() - CYCLE_MS), periodEnd: now };
  const signup = userCreatedAt.getTime();
  const start = signup + Math.floor((now.getTime() - signup) / CYCLE_MS) * CYCLE_MS;
  return { periodStart: new Date(start), periodEnd: new Date(start + CYCLE_MS) };
}

async function allowance(kind: Allowance, userId: string, { client, now = new Date() }: AccountOptions) {
  const subscription = await getUserSubscriptionStatus(userId, { client });
  const { tier, status } = subscription;
  const { periodStart, periodEnd } = billingPeriod(subscription, now);
  const { limits, usage, rpc } = allowances[kind];
  const baseLimit = limits[tier];
  const resetAt = periodEnd.toISOString();
  const { data } = await required(usage, () => client.rpc(rpc, {
    p_user_id: userId, p_start: periodStart.toISOString(), p_end: resetAt,
  }));
  if (!Array.isArray(data)) throw dependencyUnavailable(`${usage}-response`);

  let counted = 0;
  let cached = 0;
  for (const row of data) {
    counted += Number(row.counted ?? 0);
    cached += Number(row.cached ?? 0);
  }
  const baseRemaining = Math.max(0, baseLimit - counted);
  const stats = { tier, baseLimit, counted, baseRemaining, periodStart, periodEnd, resetAt };
  const inactive = tier === 'pro' && status && !['active', 'trialing', 'past_due'].includes(status);
  return { subscription, stats, cached, inactive };
}

async function videoUsage(userId: string, options: AccountOptions) {
  const { subscription, stats, cached, inactive } = await allowance('video', userId, options);
  const { topupCredits } = subscription;
  const topupRemaining = Math.max(0, topupCredits);
  const totalRemaining = stats.baseRemaining + topupRemaining;
  return {
    subscription, inactive,
    stats: { ...stats, cached, topupCredits, topupRemaining, totalRemaining },
    willConsumeTopup: stats.baseRemaining <= 0 && topupRemaining > 0,
  };
}

export async function getSubscriptionSummary(userId: string, options: AccountOptions) {
  const { subscription, stats, willConsumeTopup } = await videoUsage(userId, options);
  const { tier, status, stripeCustomerId, cancelAtPeriodEnd, currentPeriodEnd, fullName, userCreatedAt } = subscription;
  const { counted, cached, baseLimit, baseRemaining, topupCredits, topupRemaining, totalRemaining, resetAt } = stats;
  const summary = {
    tier, status, stripeCustomerId, cancelAtPeriodEnd,
    isPastDue: status === 'past_due',
    canPurchaseTopup: tier === 'pro',
    nextBillingDate: currentPeriodEnd?.toISOString() ?? null,
    period: { start: stats.periodStart.toISOString(), end: resetAt },
    usage: { counted, cached, baseLimit, baseRemaining, topupCredits, topupRemaining, totalRemaining, resetAt },
    willConsumeTopup,
  };
  return { summary, fullName, createdAt: userCreatedAt?.toISOString() };
}

export type SubscriptionSummary = Awaited<ReturnType<typeof getSubscriptionSummary>>['summary'];

// The analysis route checks whether a saved video was counted in this billing period.
// The existence of a shared cache entry alone doesn't decide whether it costs a credit.
export async function canGenerateVideo(userId: string, options: AccountOptions) {
  const { subscription, stats, inactive, willConsumeTopup } = await videoUsage(userId, options);
  const warning = subscription.status === 'past_due' ? 'PAST_DUE' : undefined;
  const account = { subscription, stats, warning };
  if (inactive) return { ...account, allowed: false, reason: 'SUBSCRIPTION_INACTIVE' } as const;
  if (stats.totalRemaining <= 0) {
    return { ...account, allowed: false, reason: 'LIMIT_REACHED', requiresTopupPurchase: subscription.tier === 'pro' } as const;
  }
  return { ...account, allowed: true, reason: 'OK', willConsumeTopup, requiresTopupPurchase: false } as const;
}

export type GenerationDecision = Awaited<ReturnType<typeof canGenerateVideo>>;

export async function canGenerateImage(userId: string, options: AccountOptions) {
  const { subscription, stats, inactive } = await allowance('image', userId, options);
  if (inactive) return { allowed: false, reason: 'SUBSCRIPTION_INACTIVE', subscription, stats } as const;
  if (stats.baseRemaining <= 0) return { allowed: false, reason: 'LIMIT_REACHED', subscription, stats } as const;
  return { allowed: true, reason: 'OK', subscription, stats } as const;
}

interface CreditOptions {
  client: DatabaseClient;
  userId: string;
  youtubeId: string;
  statsSnapshot: Pick<GenerationDecision['stats'], 'tier' | 'periodStart' | 'periodEnd'>;
  videoAnalysisId?: string | null;
}

// The RPC locks the profile and checks the allowance again before recording a credit.
async function consumeCredit(kind: Allowance, { client, userId, youtubeId, statsSnapshot, videoAnalysisId }: CreditOptions) {
  const { tier, periodStart, periodEnd } = statsSnapshot;
  const { limits, credit } = allowances[kind];
  const { data } = await required(credit, () => client.rpc(`consume_${kind}_credit_atomically`, {
    p_user_id: userId,
    p_youtube_id: youtubeId,
    ...(kind === 'video' && { p_identifier: `user:${userId}` }),
    p_subscription_tier: tier,
    p_base_limit: limits[tier],
    p_period_start: periodStart.toISOString(),
    p_period_end: periodEnd.toISOString(),
    p_video_id: videoAnalysisId ?? null,
    p_counted: true,
  }));
  return {
    success: !!data?.allowed, remaining: data?.base_remaining,
    limitReached: data?.allowed === false && data.reason === 'LIMIT_REACHED',
  };
}

export function consumeVideoCreditAtomic(options: CreditOptions) {
  return consumeCredit('video', options);
}

export function consumeImageCreditAtomic(options: CreditOptions) {
  return consumeCredit('image', options);
}

export async function addTopupCredits(
  userId: string,
  amount: number,
  options?: { client?: DatabaseClient }
): Promise<{ success: boolean; error?: string }> {
  if (amount <= 0) {
    return { success: false, error: 'INVALID_AMOUNT' };
  }

  const supabase = options?.client ?? (await createClient());

  const { error } = await supabase.rpc('increment_topup_credits', {
    p_user_id: userId,
    p_amount: amount,
  });

  if (error) {
    console.error('increment_topup_credits RPC failed, falling back to manual update:', error);

    const { data: profile, error: fetchError } = await supabase
      .from('profiles')
      .select('topup_credits')
      .eq('id', userId)
      .maybeSingle();

    if (fetchError || !profile) {
      console.error('Error fetching profile for manual top-up:', fetchError);
      return { success: false, error: 'PROFILE_NOT_FOUND' };
    }

    const { error: updateError } = await supabase
      .from('profiles')
      .update({ topup_credits: (profile.topup_credits ?? 0) + amount })
      .eq('id', userId);

    if (updateError) {
      console.error('Failed to update top-up credits manually:', updateError);
      return { success: false, error: 'TOPUP_UPDATE_FAILED' };
    }
  }

  return { success: true };
}

export async function createOrRetrieveStripeCustomer(
  userId: string,
  email: string
): Promise<{ customerId: string; error?: string }> {
  const supabase = await createClient();

  const { data: profile } = await supabase
    .from('profiles')
    .select('stripe_customer_id, email')
    .eq('id', userId)
    .maybeSingle();

  if (profile?.stripe_customer_id) {
    return { customerId: profile.stripe_customer_id };
  }

  try {
    const stripe = getStripeClient();
    const customer = await stripe.customers.create({
      email: email || profile?.email,
      metadata: {
        supabase_user_id: userId,
      },
    });

    const { error: updateError } = await supabase
      .from('profiles')
      .update({ stripe_customer_id: customer.id })
      .eq('id', userId);

    if (updateError) {
      console.error('Failed to persist Stripe customer ID:', updateError);
    }

    return { customerId: customer.id };
  } catch (error) {
    console.error('Error creating Stripe customer:', error);
    return { customerId: '', error: 'FAILED_TO_CREATE_CUSTOMER' };
  }
}

export function mapStripeSubscriptionToProfileUpdate(
  subscription: Stripe.Subscription
): ProfilesUpdate {
  const currentPeriodStart = (subscription as Stripe.Subscription & {
    current_period_start?: number | null;
  }).current_period_start;

  const currentPeriodEnd = (subscription as Stripe.Subscription & {
    current_period_end?: number | null;
  }).current_period_end;

  const periodStart = currentPeriodStart
    ? new Date(currentPeriodStart * 1000).toISOString()
    : null;
  const periodEnd = currentPeriodEnd
    ? new Date(currentPeriodEnd * 1000).toISOString()
    : null;

  return {
    stripe_subscription_id: subscription.id,
    subscription_tier: 'pro',
    subscription_status: (subscription.status as SubscriptionStatus) ?? null,
    subscription_current_period_start: periodStart,
    subscription_current_period_end: periodEnd,
    cancel_at_period_end: subscription.cancel_at_period_end ?? false,
  };
}
