import 'server-only';
import { analysisRpc } from './supabase/analysis-rpc';
import { lastPaidFor } from '@/lib/paid-video';
import { requestUser } from '@/lib/request-identity';
import { createClient } from '@/lib/supabase/server';
import { canGenerateVideo } from '@/lib/subscription-manager';
import { GUEST_LIMIT_MESSAGE, limitMessage } from '@/lib/limit-message';
import { hasUnlimitedVideoAllowance } from '@/lib/access-control';
import { getGuestAccessState, type GuestAccessState } from '@/lib/guest-usage';
import { dependencyUnavailable, requireAcknowledgement } from '@/lib/dependency-unavailable';
import { supadataNativeCacheIdentity } from '@/lib/supadata-transcript-provider';

// Explicit opt-in to the approved matrix, also enforced by the database RPC.
// No defaults and no caller-supplied numerical limits. This policy covers ONLY native transcripts.
const TRANSCRIPT_SPEND_POLICY = 'native-v1';
type Tier = 'guest' | 'free' | 'topup' | 'pro' | 'unlimited';
type Refusal = { reason: string; message: string; resetAt?: string };
// overLimit: only this video is allowed, because this person already paid for it.
export type TranscriptEligibility =
  | { allowed: true; tier: Tier; identifiers: string[]; guest?: GuestAccessState; overLimit?: Refusal }
  | Refusal & { allowed: false; requiresAuth: boolean; guest?: GuestAccessState };

/**
 * Eligibility is read-only: never consume customer credits or mark a guest analysis used.
 * The daily and monthly spend limits still apply to a video that was already paid for.
 */
export async function transcriptEligibility(videoId: string): Promise<TranscriptEligibility> {
  const client = await createClient();
  const user = await requestUser(client);
  if (!user) {
    const guest = await getGuestAccessState();
    return guest.used
      ? { allowed: false, reason: 'AUTH_REQUIRED', requiresAuth: true, message: GUEST_LIMIT_MESSAGE, guest }
      : { allowed: true, tier: 'guest', identifiers: guest.identifiers, guest };
  }
  const identifiers = [`user:${user.id}`];
  if (hasUnlimitedVideoAllowance(user)) return { allowed: true, tier: 'unlimited', identifiers };
  const decision = await canGenerateVideo(user.id, { client });
  const overLimit = decision.allowed ? undefined : {
    reason: decision.reason, message: limitMessage(decision),
    resetAt: decision.reason === 'LIMIT_REACHED' ? decision.stats.resetAt : undefined,
  };
  if (overLimit && !await lastPaidFor(user.id, videoId)) return { allowed: false, requiresAuth: false, ...overLimit };
  const tier = decision.subscription?.tier === 'pro' ? 'pro'
    : (decision.subscription?.topupCredits ?? 0) > 0 ? 'topup' : 'free';
  return { allowed: true, tier, identifiers, overLimit };
}

const rpc = analysisRpc('transcript-spend');

export type SpendAdmission = { allowed: true; reservationId: string } |
  { allowed: false; reason: 'budget' | 'concurrency' | 'cooldown' | 'guest_used'; resetAt: string };

export async function reserveTranscriptSpend(
  identity: Extract<TranscriptEligibility, { allowed: true }>, videoId: string, lang?: string,
): Promise<SpendAdmission> {
  if (process.env.SUPADATA_SPEND_POLICY !== TRANSCRIPT_SPEND_POLICY) {
    throw dependencyUnavailable('transcript-spend-config');
  }
  const data = await rpc('reserve_transcript_spend', {
    p_policy: TRANSCRIPT_SPEND_POLICY, p_tier: identity.tier, p_identifiers: identity.identifiers,
    p_key: supadataNativeCacheIdentity(videoId, lang?.toLowerCase()),
  }) as Record<string, unknown> | null;
  if (data?.allowed === true && typeof data.reservation_id === 'string') {
    return { allowed: true, reservationId: data.reservation_id };
  }
  if (data?.allowed === false && ['budget', 'concurrency', 'cooldown', 'guest_used'].includes(String(data.reason))
    && typeof data.retry_at === 'string' && Number.isFinite(Date.parse(data.retry_at))) {
    return { allowed: false, reason: data.reason as 'budget' | 'concurrency' | 'cooldown' | 'guest_used', resetAt: data.retry_at };
  }
  throw dependencyUnavailable('transcript-spend-response');
}

/** Only reserved, demonstrably undispatched attempts can be released. Lost acknowledgements fail closed. */
export async function transitionTranscriptSpend(id: string, action: 'dispatch' | 'release' | 'complete' | 'uncertain'): Promise<void> {
  const done = await rpc('transition_transcript_spend', { p_id: id, p_action: action });
  requireAcknowledgement('transcript-spend-transition', done);
}
