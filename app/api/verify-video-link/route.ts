import { checked } from '@/lib/supabase/result';
import { NextRequest, NextResponse } from 'next/server';
import { requestFields, apiError, unavailableResponse } from '@/lib/api-error';
import { withUser, type Viewer } from '@/lib/security-middleware';
import { findVideoId, findVideoLink, linkVideo } from '@/lib/video-cache';

async function handler(req: NextRequest, { user, supabase: client }: Viewer) {
  const { videoId } = await requestFields(req);
  if (!videoId || typeof videoId !== 'string') return apiError(400, 'videoId is required');
  try {
    const id = await findVideoId(client, videoId);
    if (!id) return NextResponse.json({ linked: false, error: 'Video not found' }, { status: 404 });
    if (!await findVideoLink(client, user.id, id)) checked(await linkVideo(client, user.id, id), 'library');
    return NextResponse.json({ linked: true, videoId: id });
  } catch {
    return unavailableResponse();
  }
}

export const POST = withUser(handler);
