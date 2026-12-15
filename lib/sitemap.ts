import type { SupabaseClient } from '@supabase/supabase-js';
import { checked } from './supabase/result';
import { buildVideoSlug } from './utils';
import { site } from './site';
import { sitemapLimit, sitemapVideos } from './video-cache';

const insertHeadroom = 100;
const partitions = 32;
const uuidSpace = BigInt(2) ** BigInt(128);
const partitionSize = uuidSpace / BigInt(partitions);
const hex = (value: bigint) => value.toString(16).padStart(32, '0');

export function parseChunk(chunk: string) {
  const range = /^([0-9a-f]{32})-([0-9a-f]{32})$/.exec(chunk);
  if (!range) return null;
  const [, first, last] = range;
  const start = BigInt(`0x${first}`);
  const size = BigInt(`0x${last}`) - start + BigInt(1);
  if (size <= 0 || size > partitionSize || partitionSize % size || start % size) return null;
  return { first, last };
}

export async function sitemapChunks(client: SupabaseClient) {
  async function split(start: bigint, end: bigint): Promise<string[]> {
    const first = hex(start);
    const last = hex(end - BigInt(1));
    const { count } = checked(await client.from('video_analyses')
      .select('id', { head: true, count: 'exact' }).gte('id', first).lte('id', last));
    if (count === null) throw new Error('Missing sitemap row count');
    if (!count) return [];
    if (count <= sitemapLimit - insertHeadroom) return [`${first}-${last}`];
    const middle = (start + end) / BigInt(2);
    return [...await split(start, middle), ...await split(middle, end)];
  }

  const chunks = ['pages'];
  const batchSize = 6;
  for (let i = 0; i < partitions; i += batchSize) {
    const length = Math.min(batchSize, partitions - i);
    const batch = await Promise.all(Array.from({ length }, (_, j) =>
      split(BigInt(i + j) * partitionSize, BigInt(i + j + 1) * partitionSize)));
    chunks.push(...batch.flat());
  }
  return chunks;
}

export async function videoUrls(client: SupabaseClient, first: string, last: string) {
  const { data, count } = checked(await sitemapVideos(client, first, last));
  if (!data || count === null || count > data.length) return null;
  return data.flatMap(({ title, youtube_id, slug, updated_at }) => {
    const path = youtube_id && slug?.endsWith(youtube_id) ? slug : buildVideoSlug(title, youtube_id) || slug;
    return path ? [{ url: `${site}/v/${encodeURIComponent(path)}`, lastModified: new Date(updated_at) }] : [];
  });
}
