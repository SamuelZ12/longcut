import { stringValue } from '@/lib/fields';
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function extractVideoId(url: unknown): string | null {
  const regex = /(?:youtube\.com\/(?:live\/|[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/(?:live\/)?)([^"&?\/\s]{11})/;
  return stringValue(url)?.match(regex)?.[1] ?? null;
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
