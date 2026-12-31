import { listOrEmpty } from './fields';
import { awaitWithSignal } from './promise-utils';
import type { TranscriptSegment } from './types';

export interface TranscriptFetchResult {
  segments: TranscriptSegment[];
  language?: string;
  availableLanguages: string[];
  /** The length YouTube gives for the video, in seconds. */
  videoDuration?: number;
}

interface ClientIdentity {
  name: string;
  clientName: string;
  clientVersion: string;
  userAgent: string;
  // Some clients need an API key from the page, others use a hardcoded one
  apiKey?: string;
}

const webAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const pageHeaders = { 'User-Agent': webAgent, 'Accept-Language': 'en-US,en;q=0.9' };
const CLIENTS: ClientIdentity[] = [
  {
    name: 'Android',
    clientName: 'ANDROID',
    clientVersion: '20.10.38',
    userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14; en_US; Pixel 8 Pro Build/UD1A.231105.004) gzip',
    apiKey: 'AIzaSyA8eiZmM1FaDVjRy-df2KTyQ_vz_yYM39w',
  },
  {
    name: 'Web',
    clientName: 'WEB',
    clientVersion: '2.20250326.00.00',
    userAgent: webAgent,
  },
  {
    name: 'iOS',
    clientName: 'IOS',
    clientVersion: '20.10.4',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)',
    apiKey: 'AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc',
  },
];

const NAMED_HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(parseInt(decimal, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);|&#39;/g, (entity) => NAMED_HTML_ENTITIES[entity] ?? entity);
}

// A deadline also covers the body read, including transports that ignore the signal.
async function read<T>(signal: AbortSignal | undefined, run: () => Promise<T>) {
  signal?.throwIfAborted();
  const value = await awaitWithSignal(run(), signal);
  signal?.throwIfAborted();
  return value;
}

function rethrowCancellation(error: unknown, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    throw error;
  }
}


interface PageData {
  apiKey: string;
  visitorData: string;
}

async function watchPage(videoId: string, signal?: AbortSignal): Promise<PageData | undefined> {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  async function load(headers: Record<string, string>) {
    const page = await read(signal, () => fetch(url, { headers, redirect: 'follow', signal }));
    return read(signal, () => page.text());
  }

  let html = await load(pageHeaders);
  const consent = html.includes('action="https://consent.youtube.com/s"') && html.match(/name="v" value="(.*?)"/);
  if (consent) {
    try { html = await load({ ...pageHeaders, Cookie: `CONSENT=YES+${consent[1]}` }); }
    catch (error) { rethrowCancellation(error, signal); }
  }

  const apiKey = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/)?.[1];
  if (apiKey) return { apiKey, visitorData: html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/)?.[1] ?? '' };
}

interface CaptionTrack {
  baseUrl: string;
  languageCode: string;
  kind?: string;
}

interface PlayerMetadata {
  videoDetails?: { lengthSeconds?: string };
  playabilityStatus?: { status: string; reason?: string };
  captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: CaptionTrack[] } };
}

// A null result means the video itself is unavailable or has no caption tracks.
// Request failures and unusable tracks are specific to the current client.
async function captionTracks(
  videoId: string, client: ClientIdentity, pageData?: PageData, signal?: AbortSignal,
): Promise<{ tracks: CaptionTrack[]; videoDuration?: number } | null> {
  const apiKey = client.apiKey || pageData?.apiKey;
  if (!apiKey) return { tracks: [] };
  const endpoint = `https://www.youtube.com/youtubei/v1/player?key=${apiKey}`;

  const body: Record<string, unknown> = {
    videoId,
    context: {
      client: {
        clientName: client.clientName,
        clientVersion: client.clientVersion,
        userAgent: client.userAgent,
        hl: 'en',
        gl: 'US',
        ...(pageData?.visitorData ? { visitorData: pageData.visitorData } : {}),
      },
    },
  };

  if (client.clientName === 'ANDROID' || client.clientName === 'IOS') {
    body.contentCheckOk = true;
    body.racyCheckOk = true;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': client.userAgent,
  };
  const response = await read(signal, () => fetch(endpoint, {
    method: 'POST', headers, body: JSON.stringify(body), signal,
  }));
  if (!response.ok) throw new Error(`Player returned ${response.status}`);
  const data: PlayerMetadata = await read(signal, () => response.json());
  const { status, reason } = data.playabilityStatus ?? {};
  if (status === 'ERROR' || status === 'UNPLAYABLE') return null;
  if (status === 'LOGIN_REQUIRED') return /age|Sign in/.test(reason ?? '') ? null : { tracks: [] };

  const tracks = data.captions?.playerCaptionsTracklistRenderer?.captionTracks;
  if (tracks === undefined || tracks === null || tracks.length === 0) return null;
  const seconds = Number(data.videoDetails?.lengthSeconds);
  return {
    tracks: listOrEmpty(tracks).filter(t => typeof t?.baseUrl === 'string' && t.baseUrl && typeof t.languageCode === 'string' && t.languageCode),
    // A live stream has a length of 0.
    videoDuration: seconds > 0 ? seconds : undefined,
  };
}

function selectTrack(tracks: CaptionTrack[], preferred?: string) {
  function match(group: CaptionTrack[], language?: string) {
    if (!language) return;
    const code = language.toLowerCase();
    const [base] = code.split('-');
    return group.find(t => t.languageCode.toLowerCase() === code)
      ?? group.find(t => t.languageCode.toLowerCase().split('-')[0] === base);
  }

  const manual = tracks.filter(t => t.kind !== 'asr');
  const auto = tracks.filter(t => t.kind === 'asr');
  const fallback = manual.length ? manual : auto;
  return match(manual, preferred) ?? match(auto, preferred) ?? match(fallback, 'en') ?? fallback[0];
}

// Modern <p> timestamps use milliseconds. Legacy <text> timestamps use seconds.
// A document containing both formats should use the modern track only.
function parseCaptionXml(xml: string) {
  const formats = [
    [/<p\s+t="([^"]*)"(?:\s+d="([^"]*)")?[^>]*>([\s\S]*?)<\/p>/g, 1000],
    [/<text\s+start="([^"]*)"(?:\s+dur="([^"]*)")?[^>]*>([\s\S]*?)<\/text>/g, 1],
  ] as const;
  const segments: TranscriptSegment[] = [];
  for (const [pattern, scale] of formats) {
    let found = false;
    for (const [, time, length, content] of xml.matchAll(pattern)) {
      found = true;
      const text = decodeHtmlEntities(content.replace(/<[^>]*>/g, '').replace(/\n/g, ' ')).trim();
      const start = Number(time) / scale;
      const duration = Number(length ?? 0) / scale;
      if (text && time.trim() && start >= 0 && duration >= 0 && Number.isFinite(start + duration)) {
        segments.push({ text, start, duration });
      }
    }
    if (found) break;
  }
  return segments;
}

async function readCaptions(baseUrl: string, signal?: AbortSignal) {
  const url = baseUrl.includes('fmt=') ? baseUrl : `${baseUrl}&fmt=3`;
  const response = await read(signal, () => fetch(url, { headers: pageHeaders, signal }));
  if (!response.ok) throw new Error(`Caption track returned ${response.status}`);
  return parseCaptionXml(await read(signal, () => response.text()));
}

export async function fetchYouTubeTranscript(
  videoId: string, preferredLanguage?: string, _expectedDuration?: number, signal?: AbortSignal,
): Promise<TranscriptFetchResult | null> {
  let page: PageData | undefined;
  try { page = await watchPage(videoId, signal); }
  catch (error) { rethrowCancellation(error, signal); }

  for (const client of CLIENTS) {
    signal?.throwIfAborted();
    try {
      const video = await captionTracks(videoId, client, page, signal);
      signal?.throwIfAborted();
      if (!video) return null;
      const { tracks, videoDuration } = video;
      const selected = selectTrack(tracks, preferredLanguage);
      if (!selected) continue;
      const segments = await readCaptions(selected.baseUrl, signal);
      signal?.throwIfAborted();
      if (segments.length) {
        const availableLanguages = [...new Set(tracks.map(t => t.languageCode))];
        return { segments, language: selected.languageCode, availableLanguages, videoDuration };
      }
    } catch (error) {
      rethrowCancellation(error, signal);
      console.warn('[YT-TRANSCRIPT] Client failed:', client.name, error instanceof Error && error.name);
    }
  }
  signal?.throwIfAborted();
  return null;
}
