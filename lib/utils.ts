import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function extractVideoId(url: string): string | null {
  const regex = /(?:youtube\.com\/(?:live\/|[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/(?:live\/)?)([^"&?\/\s]{11})/;
  const match = url.match(regex);
  return match ? match[1] : null;
}

export function buildVideoSlug(title: string | null | undefined, videoId: string | null | undefined): string {
  if (!videoId) {
    return '';
  }

  const normalizedTitle = (title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  const slugBase = normalizedTitle || 'video';
  return `${slugBase}-${videoId}`;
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

// Simple hash function for deterministic randomization
function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash);
}

// Seeded random number generator
function seededRandom(seed: number): number {
  const x = Math.sin(seed) * 10000;
  return x - Math.floor(x);
}

// Deterministic shuffle based on seed
function seededShuffle(array: string[], seed: string): string[] {
  const shuffled = [...array];
  const hashValue = simpleHash(seed);
  
  // Fisher-Yates shuffle with seeded random
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(seededRandom(hashValue + i) * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  
  return shuffled;
}

// Get shuffled colors for a specific video
function getShuffledTopicColors(videoId: string): string[] {
  return seededShuffle(TOPIC_COLORS, videoId);
}

// Get HSL color for dynamic theming
export function getTopicHSLColor(index: number, videoId?: string): string {
  const colors = videoId ? getShuffledTopicColors(videoId) : TOPIC_COLORS;
  return colors[index % colors.length];
}

function safeParseHost(url: string | undefined) {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function resolveAppUrl(fallbackOrigin?: string) {
  // Check if we're in a Vercel preview deployment
  const isVercelPreview = process.env.VERCEL_ENV === 'preview';
  const vercelUrl = process.env.VERCEL_URL;

  // In preview environments, prioritize fallbackOrigin or Vercel URL
  if (isVercelPreview) {
    if (fallbackOrigin) return fallbackOrigin;
    if (vercelUrl) return `https://${vercelUrl}`;
  }

  const configuredUrl = process.env.NEXT_PUBLIC_APP_URL;

  if (!configuredUrl) {
    if (fallbackOrigin) return fallbackOrigin;
    if (vercelUrl) return `https://${vercelUrl}`;
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin;
    }
    return '';
  }

  const configuredHost = safeParseHost(configuredUrl);

  if (!fallbackOrigin) {
    return configuredUrl;
  }

  const fallbackHost = safeParseHost(fallbackOrigin);

  if (configuredHost && fallbackHost && configuredHost !== fallbackHost) {
    return fallbackOrigin;
  }

  return configuredUrl;
}
