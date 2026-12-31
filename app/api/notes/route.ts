import { NextResponse } from 'next/server';
import { requestFields, apiError } from '@/lib/api-error';
import { z } from 'zod';
import { checked } from '@/lib/supabase/result';
import { type Viewer } from '@/lib/security-middleware';
import { noteDeleteSchema, noteInsertSchema } from '@/lib/validation';
import { linkVideo } from '@/lib/video-cache';
import { saveVideoWithoutHighlights } from '@/lib/video-save-utils';
import { mapNote, noteRoute } from './note';

const query = z.object({
  youtubeId: z.string().optional(),
  videoId: noteInsertSchema.shape.videoId,
}).refine(data => data.youtubeId || data.videoId, { message: 'Either youtubeId or videoId must be provided' });

async function resolveVideoId(client: Viewer['supabase'], { videoId, youtubeId }: z.infer<typeof query>) {
  if (videoId) return videoId;
  const { data } = checked(await client.from('video_analyses').select('id')
    .eq('youtube_id', youtubeId).order('created_at', { ascending: false }).limit(1));
  return data?.[0]?.id;
}

export const GET = noteRoute('fetch notes', async (req, { supabase, user }) => {
  const params = req.nextUrl.searchParams;
  const videoId = await resolveVideoId(supabase, query.parse({
    youtubeId: params.get('youtubeId') ?? undefined,
    videoId: params.get('videoId') || undefined,
  }));
  if (!videoId) return NextResponse.json({ notes: [] });
  const { data } = checked(await supabase.from('user_notes').select('*')
    .eq('user_id', user.id).eq('video_id', videoId).order('created_at', { ascending: false }));
  return NextResponse.json({ notes: (data ?? []).map(mapNote) });
});

export const POST = noteRoute('save note', async (req, { supabase, user }) => {
  const note = noteInsertSchema.parse(await requestFields(req));
  // A CSRF refresh can delay submission until after the browser changes accounts.
  if (note.expectedUserId !== undefined && note.expectedUserId !== user.id) return apiError(409, 'Account changed');
  let videoId = await resolveVideoId(supabase, note);
  if (!videoId) {
    // The first note on a new video saves the video too.
    const saved = await saveVideoWithoutHighlights(note.youtubeId);
    if (saved.limited) return saved.limited;
    videoId = saved.id;
    if (!videoId) return apiError(502, "LongCut couldn't save this video, and a note needs its video. Try again in a few minutes.");
    checked(await linkVideo(supabase, user.id, videoId));
  }
  const { data } = checked(await supabase.from('user_notes').insert({
    user_id: user.id, video_id: videoId, source: note.source, source_id: note.sourceId || null,
    note_text: note.text, metadata: note.metadata || {},
  }).select().single());
  return NextResponse.json({ note: mapNote(data) }, { status: 201 });
});

export const DELETE = noteRoute('delete note', async (req, { supabase, user }) => {
  const { noteId } = noteDeleteSchema.parse(await requestFields(req));
  checked(await supabase.from('user_notes').delete().eq('id', noteId).eq('user_id', user.id));
  return NextResponse.json({ success: true });
});
