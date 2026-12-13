import { NextResponse } from 'next/server';
import { checked } from '@/lib/supabase/result';
import { mapNote, noteRoute, type NoteRow } from '../note';

interface JoinedNote extends NoteRow {
  video_analyses: {
    youtube_id: string;
    title: string;
    author: string;
    thumbnail_url: string;
    duration: number;
    slug: string | null;
  } | null;
}

export const GET = noteRoute('fetch notes', async (_, { user, supabase }) => {
  const { data } = checked(await supabase.from('user_notes')
    .select('*, video_analyses!inner(youtube_id, title, author, thumbnail_url, duration, slug)')
    .eq('user_id', user.id).order('created_at', { ascending: false }).overrideTypes<JoinedNote[], { merge: false }>());
  const notes = (data ?? []).map(row => {
    const video = row.video_analyses;
    return {
      ...mapNote(row),
      video: video && {
        youtubeId: video.youtube_id, title: video.title, author: video.author,
        thumbnailUrl: video.thumbnail_url, duration: video.duration, slug: video.slug,
      },
    };
  });
  return NextResponse.json({ notes });
});
