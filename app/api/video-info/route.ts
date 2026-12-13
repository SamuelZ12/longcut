import { errorMessage } from '@/lib/error-message';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, requestFields } from '@/lib/api-error';
import { extractVideoId } from '@/lib/utils';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import sample from '@/resources/videoInfo/example1.json';
import { fetchYouTubeVideoInfo } from '@/lib/video-info-provider';

async function handler(request: NextRequest) {
  try {
    const { url } = await requestFields(request);

    if (!url || typeof url !== 'string') return apiError(400, 'YouTube URL is required');

    const videoId = extractVideoId(url);

    if (!videoId) return apiError(400, 'Invalid YouTube URL');

    if (process.env.NEXT_PUBLIC_USE_MOCK_VIDEO_INFO === 'true') {
      const { title, channel, thumbnail, duration, description, tags } = sample;
      return NextResponse.json({ videoId, title, author: channel.name, thumbnail, duration, description, tags });
    }

    return NextResponse.json(await fetchYouTubeVideoInfo(videoId));
  } catch (error) {
    console.error('[VIDEO-INFO] Top-level error:', {
      error: errorMessage(error),
      stack: error instanceof Error ? error.stack : undefined
    });
    return apiError(500, 'Failed to fetch video information');
  }
}

export const POST = withSecurity(handler, SECURITY_PRESETS.PUBLIC);
