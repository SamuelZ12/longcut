import type { SupabaseClient } from '@supabase/supabase-js';
import { checked } from './supabase/result';
import { buildVideoSlug } from './utils';
import { sitemapVideos } from './video-cache';

export const site = 'https://www.longcut.ai';
const partitions = 32;
const uuidSpace = BigInt(2) ** BigInt(128);
const hex = (value: bigint) => value.toString(16).padStart(32, '0');

export async function sitemapChunks(client: SupabaseClient) {
  async function split(start: bigint, end: bigint): Promise<string[]> {
    const first = hex(start);
    const last = hex(end - BigInt(1));
    const { count } = checked(await client.from('video_analyses')
      .select('id', { head: true, count: 'exact' }).gte('id', first).lte('id', last));
    if (count === null) throw new Error('Missing sitemap row count');
    if (!count) return [];
    // Leave room for inserts between the index and chunk requests.
    if (count <= 900) return [`${first}-${last}`];
    const middle = (start + end) / BigInt(2);
    return (await Promise.all([split(start, middle), split(middle, end)])).flat();
  }

  const size = uuidSpace / BigInt(partitions);
  const groups = await Promise.all(Array.from({ length: partitions }, (_, i) =>
    split(BigInt(i) * size, BigInt(i + 1) * size)));
  return ['pages', ...groups.flat()];
}

export async function videoUrls(client: SupabaseClient, first: string, last: string) {
  const { data } = checked(await sitemapVideos(client, first, last));
  return (data ?? []).flatMap(({ title, youtube_id, slug, updated_at }) => {
    const path = youtube_id && slug?.endsWith(youtube_id) ? slug : buildVideoSlug(title, youtube_id) || slug;
    return path ? [{ url: `${site}/v/${encodeURIComponent(path)}`, lastModified: new Date(updated_at) }] : [];
  });
}
