import { createClient } from '@supabase/supabase-js';
import { site, sitemapChunks, videoUrls } from '@/lib/sitemap';

export const revalidate = 3600;

function xml(root: 'sitemapindex' | 'urlset', entries: string[]) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</${root}>`, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': `public, s-maxage=${revalidate}`,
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
    const chunks = await sitemapChunks(client);
    return xml('sitemapindex', chunks.map(id =>
      `<sitemap><loc>${site}/sitemap.xml?chunk=${id}</loc></sitemap>`));
  }

  const range = /^([0-9a-f]{32})-([0-9a-f]{32})$/.exec(chunk);
  if (!range || range[1] > range[2]) return new Response(null, { status: 404 });
  const pages = await videoUrls(client, range[1], range[2]);
  return xml('urlset', pages.map(({ url, lastModified }) =>
    `<url><loc>${url}</loc><lastmod>${lastModified.toISOString()}</lastmod><changefreq>monthly</changefreq><priority>0.8</priority></url>`));
}
