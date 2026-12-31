import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A separate stylesheet competes with the scripts, and nothing shows until it arrives.
  experimental: { inlineCss: true },
  eslint: {
    // Avoid ESLint patch incompatibility failures during CI/production builds
    ignoreDuringBuilds: true,
  },
  images: {
    // Thumbnails come from YouTube already sized and compressed, so serve
    // them as-is rather than paying for a resizing service.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'i.ytimg.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'longcut.ai' }],
        destination: 'https://www.longcut.ai/:path*',
        permanent: false,
      },
    ];
  },
};

export default nextConfig;

import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
// Build workers must not compete for the local Miniflare SQLite cache.
if (process.env.NODE_ENV === "development") initOpenNextCloudflareForDev();
