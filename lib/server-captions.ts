import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { errorMessage } from './error-message';
import { stringValue } from './fields';
import { captionFields, normalizeTranscript, sameCaptions, videoLength } from './topic-utils';
import { recentCaptions } from './transcript-cache';
import { serverMade, type ServerMade } from './server-made';
import type { TranscriptSegment } from './types';

export interface Captions {
  transcript: TranscriptSegment[];
  language?: string;
  availableLanguages?: string[];
}
export type SavableCaptions = ServerMade<Captions & { duration: number }>;

/** A keyed fingerprint only this server can make. */
export function signature(made: unknown) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key ? createHmac('sha256', key).update(JSON.stringify(made)).digest('base64url') : undefined;
}

export function sameSignature(expected: string | undefined, claimed: string) {
  if (!expected) return false;
  const [first, second] = [Buffer.from(expected), Buffer.from(claimed)];
  return first.length === second.length && timingSafeEqual(first, second);
}

function captionReceipt(videoId: string, { transcript, language, availableLanguages }: Captions, length: string) {
  const signed = signature(['caption-receipt-v1', videoId, language ?? null, availableLanguages ?? null, length,
    transcript.map(({ text, start, duration }) => [text, start, duration])]);
  return signed && `${length}.${signed}`;
}

/** Lets the browser show later that this server gave it exactly these captions, even once they leave the cache. */
export async function withCaptionReceipt(videoId: string, response: NextResponse) {
  if (!response.ok) return response;
  const body = await response.json();
  const transcript = normalizeTranscript(body.transcript);
  const receipt = captionReceipt(videoId, { ...body, transcript }, String(videoLength(body.videoDuration, transcript)));
  return new NextResponse(JSON.stringify({ ...body, captionReceipt: receipt }), { status: response.status, headers: response.headers });
}

/**
 * The captions a browser sent, if this server fetched them for this video. The receipt settles it alone;
 * pages opened before receipts existed are checked against the shared cache.
 */
export async function serverCaptions(videoId: string, transcript: TranscriptSegment[], info?: {
  language?: unknown; availableLanguages?: unknown; captionReceipt?: unknown;
}): Promise<SavableCaptions | null> {
  const language = stringValue(info?.language);
  const receipt = stringValue(info?.captionReceipt);
  if (receipt) {
    const length = receipt.split('.')[0];
    const captions = { transcript, language, availableLanguages: (info?.availableLanguages ?? undefined) as string[] | undefined };
    if (sameSignature(captionReceipt(videoId, captions, length), receipt)) return serverMade({ ...captions, transcript: captionFields(transcript), duration: Number(length) });
  }
  for (const requested of new Set([undefined, language])) {
    const cached = await recentCaptions(videoId, requested).catch(error => {
      console.error('Cached captions not read:', errorMessage(error));
    });
    if (cached && sameCaptions(transcript, cached.transcript)) {
      return serverMade({ ...cached, duration: videoLength(cached.videoDuration, cached.transcript) });
    }
  }
  return null;
}
