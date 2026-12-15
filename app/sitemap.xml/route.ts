import { createClient } from '@supabase/supabase-js';
import { site, sitemapPath } from '@/lib/site';
import { parseChunk, sitemapChunks, videoUrls } from '@/lib/sitemap';

export const revalidate = 3600;

let cachedIndex: { entries: string[]; expires: number } | undefined;

function xml(root: 'sitemapindex' | 'urlset', entries: string[], ttl = revalidate) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</${root}>`, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, s-maxage=${ttl}`,
    },
  });
}

export async function GET(request: Request) {
  const chunk = new URL(request.url).searchParams.get('chunk');
  if (chunk === 'pages') return xml('urlset', [
    `<url><loc>${site}/</loc><changefreq>daily</changefreq><priority>1</priority></url>`,
    `<url><loc>${site}/pricing</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>`,
  ]);

  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
  if (chunk === null) {
    const now = Math.floor(Date.now() / 1000);
    if (!cachedIndex || cachedIndex.expires <= now) {
      const chunks = await sitemapChunks(client);
      cachedIndex = {
        entries: chunks.map(id => `<sitemap><loc>${site}${sitemapPath}?chunk=${id}</loc></sitemap>`),
        expires: now + revalidate,
      };
    }
    const remaining = cachedIndex.expires - Math.floor(Date.now() / 1000);
    return xml('sitemapindex', cachedIndex.entries, Math.max(0, Math.min(60, remaining)));
  }

  const range = parseChunk(chunk);
  if (!range) return new Response(null, { status: 404 });
  const pages = await videoUrls(client, range.first, range.last);
  if (!pages?.length) {
    if (cachedIndex?.entries.some(entry => entry.includes(chunk))) cachedIndex = undefined;
    return new Response(null, { status: pages ? 404 : 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return xml('urlset', pages.map(({ url, lastModified }) =>
    `<url><loc>${url}</loc><lastmod>${lastModified.toISOString()}</lastmod><changefreq>monthly</changefreq><priority>0.8</priority></url>`));
}
