import { NextRequest, NextResponse } from 'next/server';
import { requestFields, apiError, unavailableResponse } from '@/lib/api-error';
import { checked } from '@/lib/supabase/result';
import { toggleFavoriteRequestSchema, formatValidationError } from '@/lib/validation';
import { withUser, type Viewer, SECURITY_PRESETS } from '@/lib/security-middleware';
import { findVideoId, linkVideo } from '@/lib/video-cache';

async function handler(req: NextRequest, { user, supabase }: Viewer) {
  try {
    const parsed = toggleFavoriteRequestSchema.safeParse(await requestFields(req));
    if (!parsed.success) return apiError(400, 'Validation failed', formatValidationError(parsed.error));
    const { videoId, isFavorite, expectedUserId } = parsed.data;
    if (expectedUserId !== undefined && expectedUserId !== user.id) return apiError(409, 'Account changed');
    const id = await findVideoId(supabase, videoId);
    if (!id) return apiError(404, 'Video not found');

    const { data } = checked(await linkVideo(supabase, user.id, id, isFavorite).select().single(), 'library');
    return NextResponse.json({ success: true, isFavorite: data.is_favorite });
  } catch {
    return unavailableResponse();
  }
}

export const POST = withUser(handler, SECURITY_PRESETS.VIDEO);
