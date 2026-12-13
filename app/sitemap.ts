import type { MetadataRoute } from 'next';
import { createClient } from '@/lib/supabase/server';
import { checked } from '@/lib/supabase/result';
import { sitemapVideos } from '@/lib/video-cache';
import { buildVideoSlug } from '@/lib/utils';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages: MetadataRoute.Sitemap = [
    { url: 'https://longcut.ai', lastModified: new Date(), changeFrequency: 'daily', priority: 1 },
    { url: 'https://longcut.ai/pricing', lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
  ];

  const { data } = checked(await sitemapVideos(await createClient(), 50_000 - pages.length));
  for (const { title, youtube_id, slug, updated_at } of data ?? []) {
    // Keep legacy slugs with the correct suffix, even if the title has changed.
    const path = youtube_id && slug?.endsWith(youtube_id) ? slug : buildVideoSlug(title, youtube_id) || slug;
    if (path) pages.push({
      url: `https://longcut.ai/v/${path}`,
      lastModified: new Date(updated_at), changeFrequency: 'monthly', priority: 0.8,
    });
  }
  return pages;
}

export const revalidate = 3600;
