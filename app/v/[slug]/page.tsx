import { site } from '@/lib/site';
import { listOrEmpty, stringValue } from '@/lib/fields';
import { cache } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Metadata } from 'next';
import { notFound, permanentRedirect, redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { findAnalysis } from '@/lib/video-cache';
import { buildVideoSlug, formatDuration, workspacePath } from '@/lib/utils';
import { buttonClass } from '@/components/ui/button';
import { dependencyUnavailable } from '@/lib/dependency-unavailable';
import { RestoreWorkspace } from './restore-workspace';

function videoIdFromSlug(slug: string) {
  return slug.trim().replace(/\/$/, '').match(/[A-Za-z0-9_-]{11}$/)?.[0];
}

// Metadata and server-rendered content use the same lookup within one request.
// A dependency outage throws, so crawlers get a 5xx and retry instead of a 200 noindex page.
const resolveVideoFromSlug = cache(async (slug: string) => {
  let video;
  try {
    const client = await createClient();
    const id = videoIdFromSlug(slug);
    video = id && await findAnalysis(client, id);
    // The database firewall blocks injection probes, which would look like an outage. Stored slugs are always plain.
    if (!video && /^[\w-]+$/.test(slug)) video = await findAnalysis(client, slug, 'slug');
  } catch (error) {
    throw dependencyUnavailable('public-video', error);
  }
  // A first note saves a video without analysis. There is nothing public to show until it has some.
  if (!video || video.topics === null) return {
    missing: true,
    metadata: { title: 'Video Not Found - LongCut', description: 'This video analysis could not be found.' },
  } as const;
  const videoId = video.youtube_id;
  // The stored slug is the one the sitemap and in-app links use.
  const canonicalSlug = buildVideoSlug(video.title, videoId, video.slug) || slug;
  return {
    video, videoId, canonicalSlug, url: `${site}/v/${canonicalSlug}`,
    summary: typeof video.summary === 'string' ? video.summary : stringValue(video.summary?.content) ?? '',
    thumbnail: video.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
  };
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

function isoDuration(seconds: number) {
  const units = { H: Math.floor(seconds / 3600), M: Math.floor(seconds % 3600 / 60), S: Math.floor(seconds % 60) };
  const duration = Object.entries(units).filter(([, value]) => value > 0)
    .map(([unit, value]) => `${value}${unit}`).join('');
  return 'PT' + (duration || `${units.S}S`);
}

// Captions are short fragments, so show about a minute of speech per paragraph.
function transcriptParagraphs(rows: { text: string; start?: number }[]) {
  const paragraphs: { start: number; text: string }[] = [];
  for (const row of rows) {
    const start = Number(row.start) || 0;
    const last = paragraphs.at(-1);
    if (last && start - last.start < 60) last.text += ` ${row.text}`;
    else paragraphs.push({ start, text: row.text });
  }
  return paragraphs;
}

const summaryComponents: Components = {
  h1: 'h3', h2: 'h3',
  ul: ({ children }) => <ul className="mt-3 list-disc space-y-2 pl-5">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="mt-3 list-decimal space-y-2 pl-5">{children}</ol>,
};
const section = 'mt-10 border-t border-slate-100 pt-8';
const heading = 'text-lg font-semibold text-slate-900';

export default async function VideoPage({ params }: PageProps) {
  const { slug } = await params;
  const resolved = await resolveVideoFromSlug(slug);
  if (resolved.missing) {
    const id = videoIdFromSlug(slug);
    if (id && (slug === id || slug.endsWith(`-${id}`))) redirect(`/analyze/${id}`);
    notFound();
  }

  const { video, videoId, canonicalSlug, url, thumbnail, summary } = resolved;
  if (canonicalSlug !== slug) permanentRedirect(`/v/${canonicalSlug}`);

  const workspace = workspacePath(videoId, canonicalSlug);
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
    duration: isoDuration(video.duration || 0),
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

      <article className="mx-auto max-w-3xl px-4 pt-14 pb-16 text-[15px] leading-7 text-slate-700">
        <h1 className="text-2xl font-semibold leading-tight text-slate-900 sm:text-3xl">{video.title}</h1>
        <p className="mt-2 text-sm text-slate-500">
          {[video.author && `By ${video.author}`, video.duration > 0 && formatDuration(video.duration)].filter(Boolean).join(' · ')}
        </p>
        <Link href={workspace} rel="nofollow" prefetch={false} aria-hidden tabIndex={-1}
          className="relative mt-6 block aspect-video overflow-hidden rounded-2xl bg-slate-100">
          <Image src={`/thumbnails/${videoId}.webp`} alt="" fill priority fetchPriority="high" className="object-cover" />
        </Link>
        <Link href={workspace} rel="nofollow" prefetch={false} className={buttonClass({ size: 'lg', className: 'mt-6 w-full sm:w-auto' })}>
          Watch with highlights and chat
        </Link>

        {summary && (
          <section className={section}>
            <h2 className={heading}>Summary</h2>
            {/* Viewers can influence summaries, so a public page shows no links or images from them. */}
            <div className="overflow-x-auto break-words">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={summaryComponents}
                disallowedElements={['a', 'img']} unwrapDisallowed>{summary}</ReactMarkdown>
            </div>
          </section>
        )}
        {topics.length > 0 && (
          <section className={section}>
            <h2 className={heading}>Highlights</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5">
              {topics.slice(0, 10).map((topic, index) => <li key={index}>{topic.title}</li>)}
            </ul>
          </section>
        )}
        {transcript.length > 0 && (
          <section className={section}>
            <h2 className={heading}>Transcript</h2>
            {transcriptParagraphs(transcript).map(({ start, text }) => (
              <div key={start} className="mt-4 flex gap-4">
                <span className="w-14 shrink-0 text-sm tabular-nums text-slate-500">{formatDuration(start)}</span>
                <p className="min-w-0 break-words">{text}</p>
              </div>
            ))}
          </section>
        )}
      </article>

      <RestoreWorkspace videoId={videoId} path={workspace} />
    </>
  );
}

export const revalidate = 86400;
