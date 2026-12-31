import { checked } from './supabase/result';
import { errorMessage } from './error-message';
import { createServiceRoleClient } from './supabase/admin';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

interface VideoAnalysisParams {
  youtubeId: string;
  title: string;
  author: string | null;
  duration: number;
  thumbnailUrl: string | null;
  transcript: unknown;
  topics: unknown;
  modelUsed?: string | null;
  userId?: string | null;
  language?: string | null;
  availableLanguages?: unknown;
  fillerTitle?: string;
}

// The save function keeps another account's highlights, and saved filler looks like highlights to it.
// The title check leaves the row alone if someone else saved real ones first.
async function clearFiller(youtubeId: string, title: string) {
  checked(await createServiceRoleClient().from('video_analyses').update({ topics: [] })
    .eq('youtube_id', youtubeId).eq('topics->0->>title', title));
}

// A just-created account may have to wait for its profile before the foreign key can resolve.
export async function saveVideoAnalysisWithRetry(params: VideoAnalysisParams) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (params.fillerTitle) await clearFiller(params.youtubeId, params.fillerTitle);
      const { data } = checked(await createServiceRoleClient().rpc('insert_video_analysis_server', {
        p_youtube_id: params.youtubeId,
        p_title: params.title,
        p_author: params.author,
        p_duration: params.duration,
        p_thumbnail_url: params.thumbnailUrl,
        p_transcript: params.transcript,
        p_topics: params.topics,
        p_summary: null,
        p_suggested_questions: null,
        p_model_used: params.modelUsed ?? null,
        p_user_id: params.userId ?? null,
        p_language: params.language ?? null,
        p_available_languages: params.availableLanguages ?? null
      }));
      if (typeof data !== 'string' || !data) throw new Error('Missing saved analysis ID');

      return { success: true, videoId: data } as const;
    } catch (error) {
      const detail = error as { code?: string; message?: string } | null;
      const foreignKey = detail?.code === '23503' ||
        (!detail?.code && /foreign key|user_videos_user_id_fkey/i.test(detail?.message ?? errorMessage(error)));
      if (attempt >= 3 || !foreignKey) {
        dependencyUnavailable('analysis-save', error);
        return { success: false } as const;
      }
      await new Promise(resolve => setTimeout(resolve, 500 * attempt));
    }
  }
}
