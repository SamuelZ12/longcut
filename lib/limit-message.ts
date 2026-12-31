import type { GenerationDecision } from './subscription-manager';

export const GUEST_LIMIT_MESSAGE = "You've used your free preview. Create a free account for 3 videos/month.";

/** Why a signed-in viewer cannot start another video, how to continue, and when the allowance resets. */
export function limitMessage({ reason, stats, subscription }: Pick<GenerationDecision, 'reason' | 'stats' | 'subscription'>) {
  if (reason === 'SUBSCRIPTION_INACTIVE') {
    return 'Your subscription is not active. Visit the billing portal to reactivate and continue generating videos.';
  }
  const reset = new Date(stats.resetAt);
  // Without a sign-up date, the period is a rolling window that ends now.
  const when = reset.getTime() > Date.now() + 60_000
    ? `until ${reset.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}, when your videos reset`
    : 'for your videos to reset';
  return subscription.tier === 'pro'
    ? `You have used all Pro videos this period. Purchase a Top-Up (+20 videos for $2.99) or wait ${when}.`
    : `You've used all 3 free videos this month. Upgrade to Pro for 100 videos/month ($9.99/mo) or wait ${when}.`;
}
