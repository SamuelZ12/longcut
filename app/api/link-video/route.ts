import { NextRequest, NextResponse } from 'next/server';
import { checked } from '@/lib/supabase/result';
import { requestFields, apiError, unavailableResponse } from '@/lib/api-error';
import { withUser, type Viewer, SECURITY_PRESETS } from '@/lib/security-middleware';
import { captionLanguageSchema } from '@/lib/validation';
import { findVideoId, findVideoLink } from '@/lib/video-cache';
import { saveVideoWithoutHighlights } from '@/lib/video-save-utils';

async function handler(req: NextRequest, { user, supabase }: Viewer) {
  try {
    const { videoId, captionLanguage } = await requestFields(req);
    if (typeof videoId !== 'string' || !videoId) return apiError(400, 'Video ID is required');
    let id = await findVideoId(supabase, videoId);

    // A new OAuth profile can lag the sign-in redirect.
    const { data: profile } = checked(await supabase.from('profiles').select('id').eq('id', user.id).maybeSingle(), 'profiles');
    if (!profile) {
      return NextResponse.json({
        error: 'User profile not ready',
        message: 'Your account is being set up. Please refresh the page in a moment.',
        retryable: true,
      }, { status: 503 });
    }

    // A guest can sign in while reading a video that has no highlights yet.
    if (!id && /^[\w-]{11}$/.test(videoId)) {
      id = await saveVideoWithoutHighlights(videoId, captionLanguageSchema.safeParse(captionLanguage).data);
    }
    if (!id) return apiError(404, 'Video could not be saved');
    const videoDbId = id;
    const alreadyLinked = () => NextResponse.json({ success: true, alreadyLinked: true, videoDbId, message: 'Video already in library' });
    const existing = await findVideoLink(supabase, user.id, id);
    const links = supabase.from('user_videos');
    const accessed_at = new Date().toISOString();
    if (existing) {
      checked(await links.update({ accessed_at }).eq('id', existing.id), 'library');
      return alreadyLinked();
    }
    const { error } = await links.insert({ user_id: user.id, video_id: id, accessed_at });
    // A concurrent request may have created the same link since our read.
    if (error?.code === '23505' && await findVideoLink(supabase, user.id, id)) return alreadyLinked();
    checked({ error }, 'library');
    return NextResponse.json({ success: true, alreadyLinked: false, videoDbId, message: 'Video successfully linked to user account' });
  } catch {
    return unavailableResponse();
  }
}

export const POST = withUser(handler, SECURITY_PRESETS.VIDEO);
