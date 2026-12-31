import { NextRequest, NextResponse } from 'next/server';
import { requestFields, apiError, unavailableResponse } from '@/lib/api-error';
import { createClient } from '@/lib/supabase/server';
import { extractVideoId } from '@/lib/utils';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { cachedAnalysis, createdVideo, findAnalysis, findVideoProgress, linkVideo } from '@/lib/video-cache';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';

async function handler(req: NextRequest) {
  try {
    const { url } = await requestFields(req);
    if (typeof url !== 'string' || !url) return apiError(400, 'URL is required');
    const videoId = extractVideoId(url);
    if (!videoId) return apiError(400, 'Invalid YouTube URL');

    const client = await createClient();
    const absent = () => NextResponse.json({ status: 'absent', cached: false, videoId });
    if (req.headers.get('prefer') === 'return=minimal') {
      const saved = await findVideoProgress(client, videoId);
      if (!saved) return absent();
      return NextResponse.json({ status: 'found', cached: true, videoId, analyzed: saved.analyzed });
    }

    const { data: { user } } = await client.auth.getUser();
    const video = await findAnalysis(client, videoId);
    if (!video) return absent();

    let ownedByCurrentUser = !!user && await createdVideo(video.id, user.id);
    if (user) {
      if (!ownedByCurrentUser) {
        const ids = [video.id && `video_id.eq.${video.id}`, `youtube_id.eq.${videoId}`];
        const { data, error } = await client.from('video_generations')
          .select('id').eq('user_id', user.id).limit(1).or(ids.filter(Boolean).join(',')).maybeSingle();
        if (error) console.error('Failed to check video generations ownership:', error);
        ownedByCurrentUser = !!data;
      }
      await linkVideo(client, user.id, video.id);
    }

    const cached = cachedAnalysis(video);
    return NextResponse.json({
      status: 'found', ...cached, videoId, ownedByCurrentUser,
      videoInfo: {
        ...cached.videoInfo,
        language: video.language ?? undefined,
        availableLanguages: video.available_languages ?? undefined,
      },
    });
  } catch (error) {
    dependencyUnavailable('video-cache', error);
    return unavailableResponse();
  }
}

export const POST = withSecurity(handler, SECURITY_PRESETS.PUBLIC);
