import type { SupabaseClient } from '@supabase/supabase-js';
import { checked } from './supabase/result';
import { buildVideoSlug } from './utils';
import { site } from './site';
import { sitemapCount, sitemapLimit, sitemapVideos } from './video-cache';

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
  const pending = Array.from({ length: partitions }, (_, i) => ({
    start: BigInt(i) * partitionSize, end: BigInt(i + 1) * partitionSize,
  }));
  const chunks: string[] = [];
  async function readRanges() {
    while (pending.length) {
      const { start, end } = pending.shift()!;
      const first = hex(start);
      const last = hex(end - BigInt(1));
      const count = await sitemapCount(client, first, last);
      if (count > sitemapLimit - insertHeadroom) {
        const middle = (start + end) / BigInt(2);
        pending.push({ start, end: middle }, { start: middle, end });
      } else if (count) {
        chunks.push(`${first}-${last}`);
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, readRanges));
  return ['pages', ...chunks.sort()];
}

export async function videoUrls(client: SupabaseClient, first: string, last: string) {
  const { data, count } = checked(await sitemapVideos(client, first, last));
  if (!data || count !== data.length) return null;
  return data.flatMap(({ title, youtube_id, slug, updated_at }) => {
    const path = youtube_id && slug?.endsWith(youtube_id) ? slug : buildVideoSlug(title, youtube_id) || slug;
    return path ? [{ url: `${site}/v/${encodeURIComponent(path)}`, lastModified: new Date(updated_at) }] : [];
  });
}
