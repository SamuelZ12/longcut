import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceRoleClient } from './supabase/admin';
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
// Stripe retries a failed webhook for up to three days. The rest is time to notice and resend it.
const RENEWAL_GRACE_MS = 7 * DAY_MS;
const paying: SubscriptionStatus[] = ['active', 'trialing', 'past_due'];

function asDate(value?: string | null) {
  return value ? new Date(value) : null;
}

// Every renewal moves the period end, even when the card fails. A Stripe plan still showing an old
// one after the grace period ended without us hearing about it. Manual grants have no Stripe plan.
export function planLapsed(profile: ProfilesUpdate | null, now = new Date()) {
  const end = asDate(profile?.subscription_current_period_end);
  const status = profile?.subscription_status;
  return profile?.subscription_tier === 'pro' && !!profile.stripe_subscription_id && !!end &&
    (!status || paying.includes(status)) && now.getTime() > end.getTime() + RENEWAL_GRACE_MS;
}

export async function getUserSubscriptionStatus(userId: string, { client, now }: AccountOptions) {
  const { data } = await required('subscription', () => client.from('profiles')
    .select('full_name, created_at, subscription_tier, subscription_status, stripe_customer_id, stripe_subscription_id, subscription_current_period_start, subscription_current_period_end, cancel_at_period_end, topup_credits')
    .eq('id', userId)
    .maybeSingle<ProfilesUpdate>());

  const lapsed = planLapsed(data, now);
  // Someone may still be paying: compare the plan in Stripe and resend its last event.
  if (lapsed) console.error('Stripe plan lapsed without news, treated as free', { userId, planId: data?.stripe_subscription_id });
  const profile = lapsed ? { ...data, ...endedPlan } : data;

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
    // Annual subscribers renew once a year but receive a fresh allowance each month.
    let periodStart = currentPeriodStart;
    const days = (currentPeriodEnd.getTime() - periodStart.getTime()) / DAY_MS;
    if ((days >= 365 && days <= 366 || subscription.status === 'trialing' && days > 31) && periodStart <= now) {
      for (let month = 1; month < 12; month++) {
        // Always use the original anchor day, so February 29 can be followed by March 31.
        const boundary = new Date(currentPeriodStart);
        boundary.setUTCMonth(currentPeriodStart.getUTCMonth() + month + 1, 0);
        boundary.setUTCDate(Math.min(currentPeriodStart.getUTCDate(), boundary.getUTCDate()));
        if (boundary >= currentPeriodEnd) break;
        if (boundary > now) return { periodStart, periodEnd: boundary };
        periodStart = boundary;
      }
    }
    return { periodStart, periodEnd: currentPeriodEnd };
  }
  if (!userCreatedAt) return { periodStart: new Date(now.getTime() - CYCLE_MS), periodEnd: now };
  const signup = userCreatedAt.getTime();
  const start = signup + Math.floor((now.getTime() - signup) / CYCLE_MS) * CYCLE_MS;
  return { periodStart: new Date(start), periodEnd: new Date(start + CYCLE_MS) };
}

async function allowance(kind: Allowance, userId: string, { client, now = new Date() }: AccountOptions) {
  const subscription = await getUserSubscriptionStatus(userId, { client, now });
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
  const inactive = tier === 'pro' && status && !paying.includes(status);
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
  /** Always the signed-in user's own ID. */
  userId: string;
  youtubeId: string;
  statsSnapshot: Pick<GenerationDecision['stats'], 'tier' | 'periodStart' | 'periodEnd'>;
  videoAnalysisId?: string | null;
}

// The RPC locks the profile and checks the allowance again before recording a credit.
async function consumeCredit(kind: Allowance, { userId, youtubeId, statsSnapshot, videoAnalysisId }: CreditOptions) {
  const { tier, periodStart, periodEnd } = statsSnapshot;
  const { limits, credit } = allowances[kind];
  const { data } = await required(credit, () => createServiceRoleClient().rpc(`consume_${kind}_credit_atomically`, {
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

type BillingSubscription = Pick<Stripe.Subscription, 'id' | 'status' | 'cancel_at_period_end'> & {
  items?: Stripe.Subscription['items'];
  cancel_at?: number | null;
  current_period_start?: number | null;
  current_period_end?: number | null;
};

// The local status constraint has one non-terminal inactive state.
// Keep the plan ID for reactivation, but release it for a terminal plan.
const planStatus: Record<Stripe.Subscription.Status, SubscriptionStatus> = {
  active: 'active', trialing: 'trialing', past_due: 'past_due', incomplete: 'incomplete',
  unpaid: 'incomplete', paused: 'incomplete', canceled: null, incomplete_expired: null,
};

export const endedPlan: ProfilesUpdate = {
  subscription_tier: 'free', subscription_status: null, stripe_subscription_id: null,
  subscription_current_period_start: null, subscription_current_period_end: null, cancel_at_period_end: false,
};

export function mapStripeSubscriptionToProfileUpdate(subscription: BillingSubscription): ProfilesUpdate {
  const status = planStatus[subscription.status];
  if (status === null) return endedPlan;
  // Checkout creates one recurring line. Mixed-interval plans have no single item period.
  const items = subscription.items?.data;
  const item = items?.length === 1 ? items[0] : undefined;
  const iso = (time?: number | null) => time ? new Date(time * 1000).toISOString() : null;
  const end = subscription.current_period_end ?? item?.current_period_end;
  // The billing portal schedules a cancellation by date and leaves cancel_at_period_end false.
  // A date after this period means the plan still renews first.
  const { cancel_at: cancelAt } = subscription;
  const endsByDate = !!cancelAt && !!end && cancelAt <= end;
  return {
    stripe_subscription_id: subscription.id,
    subscription_tier: 'pro',
    subscription_status: status ?? 'incomplete',
    subscription_current_period_start: iso(subscription.current_period_start ?? item?.current_period_start),
    subscription_current_period_end: iso(end),
    cancel_at_period_end: subscription.cancel_at_period_end || endsByDate,
  };
}

// Order both the Stripe read and write after observing the profile version.
// Checkout confirmation and the two activation webhooks can all arrive together.
export async function updateSubscription(client: SupabaseClient, userId: string, plan: Stripe.Subscription, stripe: Stripe) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: profile } = await required('subscription', () => client.from('profiles')
      .select('stripe_subscription_id, stripe_customer_id, cancel_at_period_end, subscription_current_period_end, updated_at')
      .eq('id', userId).maybeSingle<ProfilesUpdate>());
    if (!profile) return null;
    const current = profile.stripe_subscription_id;
    const fresh = await stripe.subscriptions.retrieve(plan.id);
    const customer = typeof fresh.customer === 'string' ? fresh.customer : fresh.customer.id;
    if (!['active', 'trialing'].includes(fresh.status) || (fresh.metadata?.userId && fresh.metadata.userId !== userId)) return false;
    if (current && current !== fresh.id) {
      if (profile.stripe_customer_id !== customer) return false;
      // A legacy profile can retain its terminal ID. Old replacement sessions
      // carried a trial ending exactly at the outgoing plan's renewal.
      const old = await stripe.subscriptions.retrieve(current);
      const owner = typeof old.customer === 'string' ? old.customer : old.customer.id;
      if (owner !== customer || (old.metadata?.userId && old.metadata.userId !== userId)) return false;
      const end = Date.parse(profile.subscription_current_period_end ?? '');
      const replaces = fresh.metadata?.replaces;
      const matches = replaces ? replaces === current : !!fresh.trial_end && fresh.trial_end === Math.floor(end / 1000);
      if (old.status !== 'canceled' && old.status !== 'incomplete_expired' &&
          !(matches && profile.cancel_at_period_end && old.cancel_at_period_end)) return false;
    }
    const values = { ...mapStripeSubscriptionToProfileUpdate(fresh), stripe_customer_id: customer };
    const write = client.from('profiles').update(values, { count: 'exact' }).eq('id', userId);
    if (current) write.eq('stripe_subscription_id', current);
    else write.is('stripe_subscription_id', null);
    if (profile.updated_at) write.eq('updated_at', profile.updated_at);
    else write.is('updated_at', null);
    const { count } = await required('subscription', () => write);
    if (count === 1) return values;
  }
  throw dependencyUnavailable('subscription-changed');
}
