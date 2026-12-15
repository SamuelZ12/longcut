import { site, sitemapPath } from '@/lib/site';
import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const agents = ['*', 'Googlebot', ['Bingbot', 'DuckDuckBot', 'Baiduspider']];
  return {
    rules: agents.map(userAgent => ({
      userAgent, allow: '/', disallow: ['/api/', '/settings/', '/_next/', '/admin/'],
    })),
    sitemap: `${site}${sitemapPath}`,
    host: site,
  };
}
