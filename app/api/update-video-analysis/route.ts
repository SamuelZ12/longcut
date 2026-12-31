import { NextRequest, NextResponse } from 'next/server';
import { requestFields, apiError } from '@/lib/api-error';
import { withUser, type Viewer } from '@/lib/security-middleware';
import { z } from 'zod';
import { createServiceRoleClient } from '@/lib/supabase/admin';
import { required } from '@/lib/supabase/result';

const patch = z.object({
  summary: z.union([z.string(), z.object({ content: z.string() }).passthrough()]).nullish(),
  suggestedQuestions: z.array(z.string()).nullish(),
});

interface UpdateResult {
  success: boolean;
  video_id: string | null;
}

async function handler(req: NextRequest, { user }: Viewer) {
  const { videoId, ...fields } = await requestFields(req);
  if (typeof videoId !== 'string' || !videoId) return apiError(400, 'Video ID is required');
  const result = patch.safeParse(fields);
  if (!result.success) return apiError(400, 'Validation failed');
  const { summary, suggestedQuestions } = result.data;
  const { data } = await required('analysis-update', () => createServiceRoleClient().rpc('update_video_analysis_secure', {
    p_youtube_id: videoId, p_user_id: user.id,
    p_summary: summary ?? null, p_suggested_questions: suggestedQuestions ?? null,
  }).single<UpdateResult>());
  if (!data?.success) return apiError(403, 'Not authorized to update this video analysis');
  return NextResponse.json({ success: true, videoId: data.video_id });
}

export const POST = withUser(handler);
