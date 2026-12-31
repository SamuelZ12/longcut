import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { trimmed } from './fields';
import { createServiceRoleClient } from './supabase/admin';
import { checked } from './supabase/result';
import { findAnalysis, savedCaptions, usesCaptions } from './video-cache';
import type { TranscriptSegment } from './types';

/** Everything the browser supplies to a prompt whose result other viewers will read. */
interface PromptSource {
  title?: unknown;
  author?: unknown;
  language?: unknown;
  captions: TranscriptSegment[];
}
type SavedVideo = NonNullable<Awaited<ReturnType<typeof findAnalysis>>>;

const sameText = (a: unknown, b: unknown) => trimmed(a) === trimmed(b);

// Only text made from the saved video itself may be shared. A different title, language or caption could steer the model.
function madeFrom(video: SavedVideo, { title, author, language, captions }: PromptSource) {
  return sameText(title, video.title) && sameText(author, video.author) && sameText(language, video.language)
    && usesCaptions(video, captions);
}

const empty = { summary: '""', suggested_questions: '[]' };

/** Adds what a shared video is missing. Never replaces what it has. */
export async function fillMissing(id: string, column: keyof typeof empty, value: unknown) {
  checked(await createServiceRoleClient().from('video_analyses')
    .update({ [column]: value, updated_at: new Date().toISOString() }).eq('id', id)
    .or(`${column}.is.null,${column}.in.(null,${JSON.stringify(empty[column])})`));
}

/** The saved video these captions belong to, for work whose result can be shared. */
export async function sharedVideo(videoId: string, captions: TranscriptSegment[]) {
  const video = await findAnalysis(createServiceRoleClient(), videoId);
  return video && usesCaptions(video, captions) ? video : null;
}

function sameBytes(a: string, b: string) {
  const [first, second] = [Buffer.from(a), Buffer.from(b)];
  return first.length === second.length && timingSafeEqual(first, second);
}

function receipt(videoId: string, { title, author, language, captions }: PromptSource, summary: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return;
  const made = [
    'summary-receipt-v1', videoId, trimmed(title), trimmed(author), trimmed(language),
    captions.map(({ text, start, duration }) => [text, start, duration]), summary,
  ];
  return createHmac('sha256', key).update(JSON.stringify(made)).digest('base64url');
}

/**
 * Saves a summary this server has just made. A new video has no row yet, so the browser gets a receipt
 * instead: proof that this server wrote exactly this text from exactly these captions.
 */
export async function shareSummary(videoId: string, source: PromptSource, summary: string) {
  try {
    const video = await findAnalysis(createServiceRoleClient(), videoId);
    if (video && madeFrom(video, source)) {
      await fillMissing(video.id, 'summary', summary);
      return;
    }
  } catch (error) {
    console.error('Summary not saved:', error instanceof Error ? error.name : 'database error');
  }
  return receipt(videoId, source, summary);
}

/** Saves a summary the browser kept until its video was saved. */
export async function redeemSummary(videoId: string, summary: string, claimed: string) {
  const video = await findAnalysis(createServiceRoleClient(), videoId);
  if (!video) return 'missing';
  const valid = savedCaptions(video).some(captions => {
    const expected = receipt(videoId, { ...video, captions }, summary);
    return !!expected && sameBytes(expected, claimed);
  });
  if (!valid) return 'refused';
  await fillMissing(video.id, 'summary', summary);
  return 'saved';
}
