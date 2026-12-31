import { stringValue } from '@/lib/fields';
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

const youtubeHost = /^(?:(?:www|m|music|gaming|kids)\.)?(?:youtube(?:-nocookie)?\.com|youtu\.be)$/;
const googleHost = /^(?:www\.)?google\.(?:com?\.)?[a-z]{2,3}$/;

// People paste links without https://. Anything else must be a real YouTube address, not text that contains one.
export function extractVideoId(value: unknown, follow = true): string | null {
  const text = stringValue(value)?.trim();
  if (!text) return null;
  const link = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try { url = new URL(link); }
  catch { return null; }
  const { protocol, hostname, pathname, searchParams } = url;
  if (!/^https?:$/.test(protocol)) return null;
  // A link copied from Google's results or from Gmail names the real address in its query.
  if (googleHost.test(hostname) && pathname === '/url' && follow) {
    return extractVideoId(searchParams.get('q') || searchParams.get('url'), false);
  }
  if (!youtubeHost.test(hostname)) return null;
  const path = hostname.endsWith('youtu.be') ? /^\/(?:live\/|shorts\/)?([^/]+)/ : /^\/(?:live|shorts|embed|e|v)\/([^/]+)/;
  const id = pathname.match(path)?.[1] ?? searchParams.get('v');
  return id?.match(/^[\w-]{11}(?![\w-])/)?.[0] ?? null;
}

export function buildVideoSlug(title?: string | null, videoId?: string | null, existing?: string | null): string {
  if (!videoId) return '';
  const slug = existing?.trim();
  if (slug?.slice(-11) === videoId) return slug;

  const normalizedTitle = (title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  const slugBase = normalizedTitle || 'video';
  return `${slugBase}-${videoId}`;
}

export const workspacePath = (videoId: string, slug: string) =>
  `/analyze/${videoId}?cached=true&slug=${encodeURIComponent(slug)}`;

export function formatCount(count: number, unit: string) {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

export function formatShortDate(date: Date, options?: Intl.DateTimeFormatOptions) {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...options });
}

export function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

// Custom color palette - Soft Pastels (converted from hex to HSL)
const TOPIC_COLORS = [
  '214 48% 65%',  // #7C9DD1 - Soft Blue
  '267 44% 71%',  // #B497D6 - Lavender
  '158 35% 65%',  // #86C5AC - Mint Green
  '15 85% 74%',   // #F4A582 - Coral
  '43 100% 74%',  // #FFD97D - Soft Yellow
  '320 53% 80%',  // #E8B4D4 - Rose Pink
  '192 49% 71%',  // #94CED8 - Sky Blue
];

// Keep a video's seeded order stable across the timeline, topic list and transcript.
export function topicColors(videoId?: string) {
  const colors = [...TOPIC_COLORS];
  if (videoId) {
    let hash = 0;
    for (let i = 0; i < videoId.length; i++) hash = (hash * 31 + videoId.charCodeAt(i)) | 0;
    for (let i = colors.length - 1; i > 0; i--) {
      const random = Math.sin(Math.abs(hash) + i) * 10000;
      const j = Math.floor((random - Math.floor(random)) * (i + 1));
      [colors[i], colors[j]] = [colors[j], colors[i]];
    }
  }
  return (index: number) => colors[index % colors.length];
}

export function resolveAppUrl(origin?: string) {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  const vercel = process.env.VERCEL_URL;
  const fallback = origin || (vercel && `https://${vercel}`);
  if (process.env.VERCEL_ENV === 'preview' && fallback) return fallback;
  if (!configured) return fallback || (typeof window !== 'undefined' && window.location?.origin) || '';

  try {
    const host = new URL(configured).host;
    const current = origin && new URL(origin).host;
    if (origin && host && current && host !== current) return origin;
  } catch { /* Preserve the configured URL if either host cannot be compared. */ }
  return configured;
}
