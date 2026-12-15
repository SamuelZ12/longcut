import type { MetadataRoute } from 'next';

export default function robots(): MetadataRoute.Robots {
  const agents = ['*', 'Googlebot', ['Bingbot', 'DuckDuckBot', 'Baiduspider']];
  return {
    rules: agents.map(userAgent => ({
      userAgent, allow: '/', disallow: ['/api/', '/settings/', '/_next/', '/admin/'],
    })),
    sitemap: 'https://www.longcut.ai/sitemap.xml',
    host: 'https://www.longcut.ai',
  };
}
