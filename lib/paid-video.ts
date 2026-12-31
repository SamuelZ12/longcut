import type { SupabaseClient } from '@supabase/supabase-js';
import { required } from './supabase/result';

/** When this person last spent a credit on this video, in any billing period. A video they paid for is never refused. */
export async function lastPaidFor(client: SupabaseClient, userId: string, videoId: string, analysisId?: string) {
  const ids = [`youtube_id.eq.${videoId}`, analysisId && `video_id.eq.${analysisId}`];
  const { data } = await required('generation-history', () => client.from('video_generations')
    .select('created_at').eq('user_id', userId).eq('counted_toward_limit', true)
    .or(ids.filter(Boolean).join(',')).order('created_at', { ascending: false }).limit(1).maybeSingle());
  return data && new Date(data.created_at);
}
