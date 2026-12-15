import { site } from '@/lib/site';
import { listOrEmpty, stringValue } from '@/lib/fields';
import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { findAnalysis } from '@/lib/video-cache';
import { buildVideoSlug } from '@/lib/utils';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';
import { ServiceUnavailable } from '@/components/service-unavailable';
import { VideoPageClient } from './video-page-client';

function videoIdFromSlug(slug: string) {
  return slug.trim().replace(/\/$/, '').match(/[A-Za-z0-9_-]{11}$/)?.[0];
}

// Metadata and server-rendered content use the same lookup within one request.
const resolveVideoFromSlug = cache(async (slug: string) => {
  try {
    const client = await createClient();
    const id = videoIdFromSlug(slug);
    const byId = id && await findAnalysis(client, id);
    const video = byId || await findAnalysis(client, slug, 'slug');
    if (!video) return {
      missing: true,
      metadata: { title: 'Video Not Found - LongCut', description: 'This video analysis could not be found.' },
    } as const;
    const videoId = video.youtube_id;
    const canonicalSlug = buildVideoSlug(video.title, videoId) || slug;
    return {
      video, videoId, canonicalSlug, url: `${site}/v/${canonicalSlug}`,
      summary: typeof video.summary === 'string' ? video.summary : stringValue(video.summary?.content) ?? '',
      thumbnail: video.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
    };
  } catch (error) {
    dependencyUnavailable('public-video', error);
    return {
      unavailable: true,
      metadata: { title: 'Service temporarily unavailable - LongCut', robots: { index: false } },
    } as const;
  }
});

type PageProps = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const resolved = await resolveVideoFromSlug(slug);
  if (resolved.metadata) return resolved.metadata;

  const { video, videoId, url, thumbnail, summary } = resolved;
  const description = summary
    ? summary.slice(0, 160).trim() + (summary.length > 160 ? '...' : '')
    : `Watch highlights, browse the full transcript, and get AI-generated insights for ${video.title}`;

  return {
    title: `${video.title} - Transcript & Analysis | LongCut`,
    description,
    keywords: [
      video.title, `${video.title} transcript`, video.author, video.author && `${video.author} videos`,
      'video transcript', 'video summary', 'AI analysis', 'highlights',
    ].filter(Boolean).join(', '),
    openGraph: {
      title: video.title, description, type: 'video.other', url, siteName: 'LongCut',
      images: [{ url: thumbnail, width: 1280, height: 720, alt: video.title }],
      videos: [{ url: `https://www.youtube.com/watch?v=${videoId}` }],
    },
    twitter: { card: 'summary_large_image', title: video.title, description, images: [thumbnail] },
    alternates: { canonical: url },
    robots: {
      index: true, follow: true,
      googleBot: { index: true, follow: true, 'max-video-preview': -1, 'max-image-preview': 'large', 'max-snippet': -1 },
    },
  };
}

function formatDuration(seconds: number) {
  const units = { H: Math.floor(seconds / 3600), M: Math.floor(seconds % 3600 / 60), S: Math.floor(seconds % 60) };
  const duration = Object.entries(units).filter(([, value]) => value > 0)
    .map(([unit, value]) => `${value}${unit}`).join('');
  return 'PT' + (duration || `${units.S}S`);
}

export default async function VideoPage({ params }: PageProps) {
  const { slug } = await params;
  const resolved = await resolveVideoFromSlug(slug);
  if (resolved.unavailable) return <ServiceUnavailable />;
  if (resolved.missing) {
    const id = videoIdFromSlug(slug);
    if (id && (slug === id || slug.endsWith(`-${id}`))) redirect(`/analyze/${id}`);
    notFound();
  }

  const { video, videoId, canonicalSlug, url, thumbnail, summary } = resolved;
  if (canonicalSlug !== slug) redirect(`/v/${canonicalSlug}`);

  const transcript = listOrEmpty(video.transcript).filter(row => typeof row?.text === 'string');
  const topics = listOrEmpty(video.topics).filter(row => typeof row?.title === 'string');
  const author = { '@type': 'Person', name: video.author };
  const publisher = { '@type': 'Organization', name: 'LongCut', url: site };

  const structuredData = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name: video.title,
    description: summary || `Analysis and transcript of ${video.title}`,
    thumbnailUrl: thumbnail,
    uploadDate: video.created_at,
    duration: formatDuration(video.duration || 0),
    contentUrl: `https://www.youtube.com/watch?v=${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}`,
    interactionStatistic: {
      '@type': 'InteractionCounter', interactionType: 'https://schema.org/WatchAction', userInteractionCount: 0,
    },
    publisher, author,
  };
  const articleStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: `${video.title} - Transcript & Analysis`,
    description: summary || `Full transcript and AI-generated highlights for ${video.title}`,
    image: thumbnail,
    datePublished: video.created_at,
    dateModified: video.updated_at,
    author, publisher,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    articleBody: transcript.map(segment => segment.text).join(' ').slice(0, 5000),
  };

  return (
    <>
      {[structuredData, articleStructuredData].map(record => (
        <script
          key={record['@type']}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(record).replace(/</g, '\\u003c') }}
        />
      ))}

      {/* Server-rendered content for SEO */}
      <div className="sr-only">
        <h1>{video.title}</h1>
        <p>By {video.author}</p>
        <h2>Summary</h2>
        <p>{summary}</p>
        <h2>Topics Covered</h2>
        <ul>
          {topics.slice(0, 10).map((topic, index) => (
            <li key={index}>{topic.title}</li>
          ))}
        </ul>
        <h2>Full Transcript</h2>
        <div>
          {transcript.map((segment, index) => (
            <p key={index}>{segment.text}</p>
          ))}
        </div>
      </div>

      <VideoPageClient videoId={videoId} slug={slug} />
    </>
  );
}

export const revalidate = 86400;
