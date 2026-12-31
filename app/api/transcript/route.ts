import { errorMessage } from '@/lib/error-message';
import { NextRequest, NextResponse } from 'next/server';
import { withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { retryDetails } from '@/lib/api-error';
import { extractVideoId } from '@/lib/utils';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import sample from '@/resources/transcripts/example_1.json';
import type { TranscriptSegment } from '@/lib/types';
import { mergeTranscriptSegmentsIntoSentences } from '@/lib/transcript-sentence-merger';
import { GUEST_LIMIT_MESSAGE } from '@/lib/limit-message';
import { NO_CREDITS_USED_MESSAGE } from '@/lib/no-credits-message';
import { fetchYouTubeTranscript } from '@/lib/youtube-transcript-provider';
import { fetchSupadataTranscript } from '@/lib/supadata-transcript-provider';
import { transcriptEligibility, reserveTranscriptSpend, transitionTranscriptSpend } from '@/lib/transcript-spend';
import { setGuestCookies } from '@/lib/guest-usage';
import { rethrowUnavailable } from '@/lib/dependency-unavailable';
import { withCaptionReceipt } from '@/lib/server-captions';
import { assertTranscriptCacheOwner, reuseTranscript } from '@/lib/transcript-cache';

const failure = {
  unavailable: { status: 404, error: 'No existing captions are available for this video.' },
  dependency_failure: { status: 502, error: 'The transcript provider could not return usable captions.' },
  unknown_upstream_acceptance: {
    status: 502,
    error: 'The transcript request did not complete. The provider may have accepted work; Longcut will not automatically resubmit this request.',
  },
};

type Captions = { segments: TranscriptSegment[]; language?: string; availableLanguages?: string[]; videoDuration?: number };

function transcriptBody({ segments, language, availableLanguages, videoDuration }: Captions, expectedDuration?: number) {
  const last = segments.at(-1)!;
  const duration = last.start + last.duration;
  const transcript = mergeTranscriptSegmentsIntoSentences(segments);
  const ratio = expectedDuration && duration / expectedDuration;
  return {
    transcript, language, availableLanguages, videoDuration,
    transcriptDuration: Math.round(duration),
    segmentCount: transcript.length,
    rawSegmentCount: segments.length,
    isPartial: Boolean(expectedDuration && duration < expectedDuration * 0.5),
    coverageRatio: ratio ? Math.round(ratio * 100) : undefined,
  };
}

async function handler(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const { signal } = request;
  function noCredits(payload: Record<string, unknown>, status: number, headers = retryDetails().headers) {
    headers.set('x-request-id', requestId);
    return NextResponse.json({
      ...payload, requestId, creditsMessage: NO_CREDITS_USED_MESSAGE,
      creditsScope: 'longcut_allowance', noCreditsUsed: true,
    }, { status, headers });
  }

  try {
    signal.throwIfAborted();
    const { url, lang: requestedLang, expectedDuration } = await request.json();
    if (typeof url !== 'string' || (requestedLang !== undefined &&
      (typeof requestedLang !== 'string' || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(requestedLang)))) {
      return noCredits({ error: 'Invalid transcript request' }, 400);
    }
    if (!url) return noCredits({ error: 'YouTube URL is required' }, 400);
    const videoId = extractVideoId(url);
    if (!videoId) return noCredits({ error: 'Invalid YouTube URL' }, 400);
    const lang: string | undefined = requestedLang?.toLowerCase();

    if (process.env.NEXT_PUBLIC_USE_MOCK_DATA === 'true') {
      return NextResponse.json({
        videoId, ...transcriptBody({ segments: sample, language: 'en', availableLanguages: ['en'] }),
      });
    }

    const eligibility = await transcriptEligibility(videoId);
    function withGuest(response: NextResponse) {
      setGuestCookies(response, eligibility.guest);
      return response;
    }
    const respond = (...args: Parameters<typeof noCredits>) => withGuest(noCredits(...args));
    if (!eligibility.allowed) {
      const { reason, requiresAuth, message, resetAt } = eligibility;
      return respond({ code: 'TRANSCRIPT_ELIGIBILITY_REQUIRED', reason, requiresAuth, error: message, resetAt }, requiresAuth ? 401 : 403);
    }

    function success(source: 'youtube-direct' | 'supadata', captions: Captions) {
      const body = transcriptBody(captions, expectedDuration);
      console.log(`[TRANSCRIPT] Using ${source} result:`, {
        videoId, segmentCount: body.rawSegmentCount, transcriptDuration: body.transcriptDuration,
        language: captions.language, availableLanguages: captions.availableLanguages,
      });
      return withGuest(NextResponse.json({ videoId, requestId, source, outcome: 'success', ...body },
        { headers: { 'x-request-id': requestId } }));
    }

    // Direct captions are free. Never start paid work after a cancellation.
    const direct = await fetchYouTubeTranscript(videoId, lang, expectedDuration, signal).catch(error => {
      signal.throwIfAborted();
      console.warn('[TRANSCRIPT] YouTube direct failed:', errorMessage(error));
    });
    if (direct?.segments.length) return success('youtube-direct', direct);

    const apiKey = process.env.SUPADATA_API_KEY;
    if (!apiKey) return noCredits({
      error: 'The transcript service is unavailable. Existing captions could not be checked.',
      code: 'TRANSCRIPT_DEPENDENCY_FAILURE', outcome: 'dependency_failure',
    }, 502);

    await assertTranscriptCacheOwner();
    const admission = await reserveTranscriptSpend(eligibility, videoId, lang);
    if (!admission.allowed) {
      const { reason, resetAt } = admission;
      if (reason === 'guest_used') return respond({
        code: 'TRANSCRIPT_ELIGIBILITY_REQUIRED', requiresAuth: true, error: GUEST_LIMIT_MESSAGE,
      }, 401);
      const { headers, retryAfter } = retryDetails(resetAt);
      return respond({
        code: 'TRANSCRIPT_SPEND_THROTTLED', reason,
        error: reason === 'cooldown' ? 'A transcript request may still be processing. Please wait before retrying.'
          : 'Fresh transcript requests are temporarily limited. Cached videos remain available.',
        resetAt, retryAfter, retryable: true,
      }, 429, headers);
    }

    const { reservationId } = admission;
    try {
      signal.throwIfAborted();
      await assertTranscriptCacheOwner(true);
      signal.throwIfAborted();
    } catch (error) {
      await transitionTranscriptSpend(reservationId, 'release');
      if (!signal.aborted) throw error;
      return respond({ code: 'TRANSCRIPT_DEPENDENCY_FAILURE', error: 'Transcript request cancelled before dispatch.' }, 503);
    }
    // Commit possible dispatch BEFORE invoking the provider. No refund after this boundary.
    await transitionTranscriptSpend(reservationId, 'dispatch');
    const result = await fetchSupadataTranscript({ videoId, lang, apiKey, requestId, signal });
    const { outcome, reason } = result;
    await transitionTranscriptSpend(reservationId, outcome === 'unknown_upstream_acceptance' ? 'uncertain' : 'complete');
    if (outcome === 'success') return success('supadata', result);

    const error = reason === 'unexpected_job'
      ? 'The transcript provider unexpectedly accepted background work. No transcript is available; Longcut will not automatically resubmit this request.'
      : failure[outcome].error;
    return respond({
      error, code: `TRANSCRIPT_${outcome.toUpperCase()}`, outcome, reason, source: 'supadata', retryable: false,
    }, reason === 'timeout' ? 504 : failure[outcome].status);
  } catch (error) {
    rethrowUnavailable(error);
    if (signal.aborted) return noCredits({ code: 'TRANSCRIPT_DEPENDENCY_FAILURE',
      error: 'Transcript request cancelled or timed out.' }, 503);
    console.error('[TRANSCRIPT] Error processing transcript:', errorMessage(error));
    return noCredits({ error: 'Failed to fetch transcript' }, 500);
  }
}

const reuse: typeof reuseTranscript = async (request, fresh) => {
  const { url } = await request.clone().json();
  const response = await reuseTranscript(request, fresh);
  const videoId = extractVideoId(url);
  return videoId ? withCaptionReceipt(videoId, response) : response;
};

export const POST = withSecurity(withInitialAnalysis('transcript', handler, { reuse }), SECURITY_PRESETS.PAID);
