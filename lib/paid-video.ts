import 'server-only';
import { createServiceRoleClient } from './supabase/admin';
import { required } from './supabase/result';

/**
 * When this person last spent a credit on this video, in any billing period. A video they paid for is never refused.
 * Clients have no read policy on these rows, so only the server can answer. Always pass the signed-in user's own ID.
 */
export async function lastPaidFor(userId: string, videoId: string, analysisId?: string) {
  const ids = [`youtube_id.eq.${videoId}`, analysisId && `video_id.eq.${analysisId}`];
  const { data } = await required('generation-history', () => createServiceRoleClient().from('video_generations')
    .select('created_at').eq('user_id', userId).eq('counted_toward_limit', true)
    .or(ids.filter(Boolean).join(',')).order('created_at', { ascending: false }).limit(1).maybeSingle());
  return data && new Date(data.created_at);
}
