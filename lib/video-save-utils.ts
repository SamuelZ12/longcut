import type { NextResponse } from 'next/server';
import { checked } from './supabase/result';
import { errorMessage } from './error-message';
import { createServiceRoleClient } from './supabase/admin';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';
import { checkRateLimit, RATE_LIMITS, rateLimitResponse } from './rate-limiter';
import { videoLength } from './topic-utils';
import { recentCaptions } from './transcript-cache';
import { mergeTranscriptSegmentsIntoSentences } from './transcript-sentence-merger';
import { findVideoId } from './video-cache';
import { fetchYouTubeVideoInfo } from './video-info-provider';
import type { SavableCaptions } from './server-captions';
import { requireServerMade, serverMade, type ServerMade } from './server-made';
import type { Topic } from './types';
import { fetchYouTubeTranscript } from './youtube-transcript-provider';

type VideoDetails = ServerMade<{ title: string; author?: string; thumbnail?: string }>;

interface VideoAnalysisParams {
  youtubeId: string;
  details: VideoDetails;
  captions: SavableCaptions;
  topics: ServerMade<Topic[]>;
  modelUsed?: string | null;
  userId?: string | null;
  fillerTitle?: string;
}

// The save function keeps another account's highlights, and saved filler looks like highlights to it.
// The title check leaves the row alone if someone else saved real ones first.
async function clearFiller(youtubeId: string, title: string) {
  checked(await createServiceRoleClient().from('video_analyses').update({ topics: [] })
    .eq('youtube_id', youtubeId).eq('topics->0->>title', title));
}

export async function lookUpVideoInfo(videoId: string): Promise<VideoDetails> {
  return serverMade(await fetchYouTubeVideoInfo(videoId, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5_000) })));
}

/** The save function leaves a row's owner alone. Whoever paid for its first highlights owns a video that has none. */
export async function claimVideo(id: string, userId: string, topicTitle: string) {
  // The title check fails if someone else's highlights were saved first.
  checked(await createServiceRoleClient().from('video_analyses').update({ created_by: userId })
    .eq('id', id).is('created_by', null).eq('topics->0->>title', topicTitle));
}

/** Replaces a placeholder title once YouTube gives the real one. */
export async function nameVideo(id: string, placeholder: string, details: VideoDetails) {
  requireServerMade(details);
  const { title, author, thumbnail } = details;
  checked(await createServiceRoleClient().from('video_analyses')
    .update({ title, author, thumbnail_url: thumbnail }).eq('id', id).eq('title', placeholder));
}

async function freeCaptions(videoId: string) {
  const captions = await fetchYouTubeTranscript(videoId, undefined, undefined, AbortSignal.timeout(15_000));
  return captions && { ...captions, transcript: mergeTranscriptSegmentsIntoSentences(captions.segments) };
}

/**
 * Saves a video that has no highlights yet, so notes and libraries can point to it. A caller chooses only the video:
 * everyone reads this row, so its captions are the default ones, and they and the title come from this server.
 * It has no owner, charges nobody, and null topics keep it out of the sitemap, public pages and samples.
 */
export async function saveVideoWithoutHighlights(videoId: string): Promise<{ id?: string; limited?: NextResponse }> {
  try {
    const limited = rateLimitResponse(await checkRateLimit('save-video', RATE_LIMITS.AUTH_GENERATION));
    if (limited) return { limited };
    const captions = await recentCaptions(videoId).catch(() => null) ?? await freeCaptions(videoId);
    if (!captions?.transcript.length) return {};
    const { title, author, thumbnail } = await lookUpVideoInfo(videoId);
    const client = createServiceRoleClient();
    // Someone else may be saving the same video, perhaps with its highlights. Theirs stays.
    checked(await client.from('video_analyses').upsert({
      youtube_id: videoId, title, author, thumbnail_url: thumbnail, topics: null,
      duration: videoLength(captions.videoDuration, captions.transcript), transcript: captions.transcript,
      language: captions.language ?? null, available_languages: captions.availableLanguages ?? null,
    }, { onConflict: 'youtube_id', ignoreDuplicates: true }));
    return { id: await findVideoId(client, videoId) };
  } catch (error) {
    console.error('Video not saved without highlights:', errorMessage(error));
    return {};
  }
}

// A just-created account may have to wait for its profile before the foreign key can resolve.
export async function saveVideoAnalysisWithRetry(params: VideoAnalysisParams) {
  const { details, captions, topics } = params;
  requireServerMade(details, captions, topics);
  for (let attempt = 1; ; attempt++) {
    try {
      if (params.fillerTitle) await clearFiller(params.youtubeId, params.fillerTitle);
      const { data } = checked(await createServiceRoleClient().rpc('insert_video_analysis_server', {
        p_youtube_id: params.youtubeId,
        p_title: details.title,
        p_author: details.author || null,
        p_duration: videoLength(captions.duration, captions.transcript),
        p_thumbnail_url: details.thumbnail || null,
        p_transcript: captions.transcript,
        p_topics: topics,
        p_summary: null,
        p_suggested_questions: null,
        p_model_used: params.modelUsed ?? null,
        p_user_id: params.userId ?? null,
        p_language: captions.language || null,
        p_available_languages: captions.availableLanguages || null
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
