import 'server-only';
import { trimmed } from './fields';
import { sameSignature, signature } from './server-captions';
import { getFallbackVideoInfo } from './video-info-provider';
import { createServiceRoleClient } from './supabase/admin';
import { checked } from './supabase/result';
import { findAnalysis, savedCaptions, usesCaptions } from './video-cache';
import { requireServerMade, type ServerMade } from './server-made';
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

// YouTube may not have given a title when the text was written. The stand-in says nothing that could steer the model.
const titles = (video: SavedVideo) => [video, getFallbackVideoInfo(video.youtube_id)];

// Only text made from the saved video itself may be shared. A different title, language or caption could steer the model.
function madeFrom(video: SavedVideo, { title, author, language, captions }: PromptSource) {
  return titles(video).some(known => sameText(title, known.title) && sameText(author, known.author)) && sameText(language, video.language)
    && usesCaptions(video, captions);
}

const empty = { summary: '""', suggested_questions: '[]' };

// Adds what a shared video is missing. Never replaces what it has. Not exported: callers say what they save, and how it was made.
async function fillMissing(id: string, column: keyof typeof empty, value: unknown) {
  checked(await createServiceRoleClient().from('video_analyses')
    .update({ [column]: value, updated_at: new Date().toISOString() }).eq('id', id)
    .or(`${column}.is.null,${column}.in.(null,${JSON.stringify(empty[column])})`));
}

/** Saves questions this server made from a video that sharedVideo returned. */
export async function shareQuestions(id: string, questions: ServerMade<string[]>) {
  requireServerMade(questions);
  return fillMissing(id, 'suggested_questions', questions);
}

/** The saved video these captions belong to, for work whose result can be shared. */
export async function sharedVideo(videoId: string, captions: TranscriptSegment[]) {
  const video = await findAnalysis(createServiceRoleClient(), videoId);
  return video && usesCaptions(video, captions) ? video : null;
}

function receipt(videoId: string, { title, author, language, captions }: PromptSource, summary: string) {
  return signature([
    'summary-receipt-v1', videoId, trimmed(title), trimmed(author), trimmed(language),
    captions.map(({ text, start, duration }) => [text, start, duration]), summary,
  ]);
}

/**
 * Saves a summary this server has just made. A new video has no row yet, so the browser gets a receipt
 * instead: proof that this server wrote exactly this text from exactly these captions.
 */
export async function shareSummary(videoId: string, source: PromptSource, made: ServerMade<{ summary: string }>) {
  requireServerMade(made);
  const { summary } = made;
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
  const { language } = video;
  const valid = savedCaptions(video).some(captions => titles(video).some(({ title, author }) =>
    sameSignature(receipt(videoId, { title, author, language, captions }, summary), claimed)));
  if (!valid) return 'refused';
  await fillMissing(video.id, 'summary', summary);
  return 'saved';
}
