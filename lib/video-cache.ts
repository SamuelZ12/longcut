import { listOrEmpty } from './fields';
import { createServiceRoleClient } from './supabase/admin';
import { checked } from './supabase/result';
import { buildVideoSlug, workspacePath } from './utils';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureMergedFormat, withoutOverlaps } from './transcript-sentence-merger';
import { captionFields, clipsWithinCaptions, isFiller, normalizeTranscript, sameCaptions } from './topic-utils';
import { serverMade } from './server-made';
import type { Topic, TranscriptSegment } from './types';

interface AnalysisRow {
  id: string;
  youtube_id: string;
  slug?: string | null;
  title: string;
  author: string | null;
  duration: number;
  thumbnail_url: string | null;
  transcript: TranscriptSegment[];
  topics: Topic[] | null;
  summary: string | { content?: string } | null;
  suggested_questions: string[] | null;
  language: string | null;
  available_languages: string[] | null;
  created_at: string;
  updated_at: string;
}

type SavedAnalysis = AnalysisRow & { filler?: string };

// Clients may read every column except created_by, so select('*') would be refused.
const analysisColumns: string = 'id,youtube_id,title,author,duration,thumbnail_url,transcript,topics,summary,suggested_questions,language,available_languages,created_at,updated_at';

// Only a successful empty lookup is a miss. Never start generation on a read failure.
export async function findAnalysis(client: SupabaseClient, value: string, column: 'youtube_id' | 'slug' = 'youtube_id') {
  const result = await withOptionalSlug(slug => client.from('video_analyses')
    .select(`${slug}${analysisColumns}`).eq(column, value).maybeSingle<AnalysisRow>());
  if (column === 'slug' && result.error?.code === '42703') return null;
  const row: SavedAnalysis | null = checked(result, 'video-cache').data;
  // Filler counts as no highlights, so every reader offers to generate real ones.
  return row?.topics && isFiller(row.topics, row.created_at) ? { ...row, topics: [], filler: row.topics[0].title } : row;
}

export function cachedAnalysis(row: AnalysisRow) {
  // Existing highlight coordinates refer to the stored rows and their character offsets.
  let topics = row.topics && listOrEmpty(row.topics).filter(topic => topic && typeof topic === 'object' && !Array.isArray(topic));
  const indexed = topics?.some(topic => listOrEmpty(topic.segments).some(segment =>
    segment?.startSegmentIdx !== undefined && segment.startSegmentIdx !== null &&
    segment.endSegmentIdx !== undefined && segment.endSegmentIdx !== null));
  let transcript: TranscriptSegment[];
  if (topics && indexed) {
    const saved = listOrEmpty(row.transcript).map(caption => ({ ...caption, start: Number(caption?.start), duration: Number(caption?.duration) }));
    transcript = withoutOverlaps(saved);
    topics = clipsWithinCaptions(topics, saved, transcript);
  } else {
    transcript = ensureMergedFormat(row.transcript);
  }
  return {
    cached: true,
    videoDbId: row.id,
    topics, transcript,
    videoInfo: {
      title: row.title, author: row.author ?? undefined, duration: row.duration, thumbnail: row.thumbnail_url ?? undefined,
    },
    summary: row.summary,
    suggestedQuestions: row.suggested_questions,
    cacheDate: row.created_at,
  };
}

/** The forms a video's captions can have on screen: as read back, and as they were when the video was saved. */
export function savedCaptions(row: AnalysisRow) {
  return [cachedAnalysis(row).transcript, withoutOverlaps(normalizeTranscript(row.transcript))];
}

export function usesCaptions(row: AnalysisRow, captions: TranscriptSegment[]) {
  return savedCaptions(row).some(saved => sameCaptions(captions, saved));
}

/** The captions on screen, if they are this video's own. */
export function ownCaptions(row: AnalysisRow, transcript: TranscriptSegment[]) {
  return usesCaptions(row, transcript) ? serverMade({
    transcript: captionFields(transcript), language: row.language ?? undefined, availableLanguages: row.available_languages ?? undefined, duration: row.duration,
  }) : null;
}

/** The title, channel and picture a saved video already has. */
export function savedDetails(row: AnalysisRow) {
  return serverMade({ title: row.title, author: row.author ?? undefined, thumbnail: row.thumbnail_url ?? undefined });
}

// Who created a video is an account ID, which only the server may read.
export async function createdVideo(videoId: string, userId: string) {
  const { data, error } = await createServiceRoleClient().from('video_analyses')
    .select('id').eq('id', videoId).eq('created_by', userId).maybeSingle();
  if (error) console.error('Failed to check who created a video:', error);
  return !!data;
}

export async function findVideoId(client: SupabaseClient, youtubeId: string) {
  const result = await client.from('video_analyses').select('id').eq('youtube_id', youtubeId).maybeSingle<{ id: string }>();
  return checked(result, 'video-cache').data?.id;
}

/** Whether a video is saved, and whether it has highlights yet. */
export async function findVideoProgress(client: SupabaseClient, youtubeId: string) {
  const result = await client.from('video_analyses').select('id,highlight:topics->0->>title').eq('youtube_id', youtubeId)
    .maybeSingle<{ highlight: string | null }>();
  const row = checked(result, 'video-cache').data;
  return row && { analyzed: row.highlight !== null };
}

export async function findVideoLink(client: SupabaseClient, userId: string, videoId: string) {
  const result = await client.from('user_videos').select('id').eq('user_id', userId).eq('video_id', videoId).maybeSingle<{ id: string }>();
  return checked(result, 'library').data;
}

export function linkVideo(client: SupabaseClient, userId: string, videoId: string, favorite?: boolean) {
  return client.from('user_videos').upsert({
    user_id: userId, video_id: videoId, is_favorite: favorite, accessed_at: new Date().toISOString(),
  }, { onConflict: 'user_id,video_id' });
}

interface LibraryRow {
  id: string;
  accessed_at: string;
  is_favorite: boolean;
  video: Pick<AnalysisRow, 'youtube_id' | 'title' | 'author' | 'duration' | 'thumbnail_url' | 'slug' | 'topics' | 'created_at'>;
}

// The initial schema has no slug column. Only retry an undefined-column error.
async function withOptionalSlug<T extends { error: { code: string } | null }>(
  read: (prefix: 'slug,' | '') => PromiseLike<T>,
) {
  const result = await read('slug,');
  return result.error?.code === '42703' ? read('') : result;
}

export const sitemapLimit = 1000;

function sitemapFilter(slug: string) {
  return slug ? 'youtube_id.neq."",slug.neq.""' : 'youtube_id.neq.""';
}

export async function sitemapCount(client: SupabaseClient, first: string, last: string) {
  const { count } = checked(await withOptionalSlug(slug => client.from('video_analyses')
    .select('id', { count: 'exact' }).or(sitemapFilter(slug)).not('topics', 'is', null)
    .gte('id', first).lte('id', last).limit(1)));
  if (count === null || !Number.isInteger(count)) throw new Error('Missing sitemap row count');
  return count;
}

export function sitemapVideos(client: SupabaseClient, first: string, last: string) {
  type Row = Pick<AnalysisRow, 'title' | 'youtube_id' | 'slug' | 'updated_at'>;
  return withOptionalSlug(slug => client.from('video_analyses')
    .select(`${slug}updated_at,youtube_id,title`, { count: 'exact' })
    .or(sitemapFilter(slug)).not('topics', 'is', null).gte('id', first).lte('id', last).order('id').limit(sitemapLimit)
    .overrideTypes<Row[], { merge: false }>());
}

export async function libraryVideos(client: SupabaseClient, userId: string) {
  const { data } = checked(await withOptionalSlug(slug => client.from('user_videos')
    .select(`id,accessed_at,is_favorite,video:video_analyses(youtube_id,title,author,duration,thumbnail_url,${slug}topics,created_at)`)
    .eq('user_id', userId).order('accessed_at', { ascending: false })
    .overrideTypes<LibraryRow[], { merge: false }>()));

  // Keep the full topic text, transcript and other server-only fields out of the grid payload.
  return data!.map(({ id, accessed_at, is_favorite, video }) => {
    const { youtube_id, title, author, duration, thumbnail_url, topics } = video;
    const slug = buildVideoSlug(title, youtube_id, video.slug);
    return {
      id, title, author, duration, accessedAt: accessed_at, favorite: is_favorite,
      youtubeId: youtube_id, thumbnail: thumbnail_url, topicCount: isFiller(topics, video.created_at) ? 0 : topics?.length,
      href: workspacePath(youtube_id, slug),
    };
  });
}
