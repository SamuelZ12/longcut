import { CAPTIONS_DIFFER, NO_CREDITS_USED_MESSAGE } from '@/lib/no-credits-message';
import { getLanguageName } from '@/lib/language-utils';
import { sameCaptions, videoLength } from '@/lib/topic-utils';
import { lastPaidFor } from '@/lib/paid-video';
import { requestUser } from '@/lib/request-identity';
import { NextRequest, NextResponse } from 'next/server';
import type { z } from 'zod';
import { required } from '@/lib/supabase/result';
import { hasSavedHighlights, initialAnalysisErrorResponse, initialThemeDiscovery, requireInitialAnalysisContext, withInitialAnalysis } from '@/lib/initial-analysis-spend';
import { assertInitialAIAdmission } from '@/lib/initial-ai-context';
import { createClient } from '@/lib/supabase/server';
import { videoAnalysisRequestSchema, formatValidationError } from '@/lib/validation';
import { withSecurity, SECURITY_PRESETS } from '@/lib/security-middleware';
import { generateTopicsFromTranscript, generateThemesFromTranscript } from '@/lib/ai-processing';
import { hasUnlimitedVideoAllowance } from '@/lib/access-control';
import { canGenerateVideo, consumeVideoCreditAtomic, type GenerationDecision } from '@/lib/subscription-manager';
import { limitMessage } from '@/lib/limit-message';
import { getGuestAccessState, recordGuestUsage, setGuestCookies, type GuestAccessState } from '@/lib/guest-usage';
import { claimVideo, lookUpVideoInfo, nameVideo, saveVideoAnalysisWithRetry } from '@/lib/video-save-utils';
import { serverCaptions } from '@/lib/server-captions';
import { isPlaceholderTitle } from '@/lib/video-info-provider';
import { cachedAnalysis, findAnalysis, linkVideo, usesCaptions } from '@/lib/video-cache';
import { rethrowUnavailable, dependencyUnavailable } from '@/lib/dependency-unavailable';

type Input = z.infer<typeof videoAnalysisRequestSchema>;
type Cached = Awaited<ReturnType<typeof findAnalysis>>;

function noCredits(payload: Record<string, unknown>, status: number) {
  return NextResponse.json({ ...payload, creditsMessage: NO_CREDITS_USED_MESSAGE, noCreditsUsed: true }, { status });
}

function denied({ reason, stats, warning, subscription }: Pick<GenerationDecision, 'reason' | 'stats' | 'warning' | 'subscription'>) {
  const { tier } = subscription;
  const { baseLimit, totalRemaining, resetAt } = stats;
  const message = limitMessage({ reason, stats, subscription });
  const { status, error, requiresTopup } = reason === 'SUBSCRIPTION_INACTIVE'
    ? { status: 402, error: 'Subscription inactive', requiresTopup: false }
    : { status: 429, error: 'Monthly limit reached', requiresTopup: tier === 'pro' };
  return NextResponse.json({
    error, message, code: reason, tier, limit: baseLimit, remaining: totalRemaining, resetAt,
    isAuthenticated: true, warning, requiresTopup,
  }, {
    status,
    headers: { 'X-RateLimit-Remaining': String(Math.max(totalRemaining, 0)), 'X-RateLimit-Reset': resetAt },
  });
}

// The shared highlights point into one set of captions. Asking again with another set can never work.
function captionConflict(saved?: string | null, shown?: string | null) {
  return noCredits({ code: CAPTIONS_DIFFER, error: saved && shown && saved !== shown
    ? `Highlights for this video only work with its ${getLanguageName(saved)} captions. Switch back to ${getLanguageName(saved)} to see or make them.`
    : 'This video was saved with different captions. Reload the page to see its highlights.' }, 409);
}

async function generate(input: Input, signal: AbortSignal, cached?: Cached) {
  const { theme, mode, excludeTopicKeys, includeCandidatePool } = input;
  let transcript = input.transcript;
  let videoInfo: Partial<Input['videoInfo']> = input.videoInfo;
  // A cached theme may only use the server's transcript and metadata.
  if (cached) {
    transcript = cachedAnalysis(cached).transcript;
    videoInfo = {
      title: cached.title, author: cached.author ?? undefined, duration: cached.duration,
      language: cached.language ?? undefined,
    };
  }
  requireInitialAnalysisContext(cached?.topics);
  const result = await generateTopicsFromTranscript(transcript, {
    signal, videoInfo, theme, mode, language: videoInfo.language,
    includeCandidatePool: theme ? false : includeCandidatePool,
    excludeTopicKeys: new Set(excludeTopicKeys),
  });
  assertInitialAIAdmission();
  return result;
}

async function themedHighlights(input: Input, cached: Cached, guest: GuestAccessState | null, signal: AbortSignal) {
  try {
    const { topics, failed } = await generate(input, signal, cached);
    if (failed) return noCredits({ error: "We couldn't make highlights for this theme. Please try again." }, 502);
    const result = { topics, theme: input.theme, cached: false };
    if (!topics.length) {
      return NextResponse.json({ ...result, error: `No content found for theme: "${input.theme}"` });
    }
    const response = NextResponse.json(result);
    if (guest && !cached) await recordGuestUsage(guest);
    setGuestCookies(response, guest, { markUsed: !cached });
    return response;
  } catch (error) {
    if (signal.aborted) return noCredits({ error: 'Request cancelled' }, 499);
    return initialAnalysisErrorResponse(error)
      ?? noCredits({ error: 'Failed to generate themed topics. Please try again.' }, 500);
  }
}

async function handler(req: NextRequest) {
  try {
    const result = videoAnalysisRequestSchema.safeParse(await req.json());
    if (!result.success) {
      return noCredits({ error: 'Validation failed', details: formatValidationError(result.error) }, 400);
    }
    const input = result.data;
    const { videoId, videoInfo, transcript, theme } = input;
    const client = await createClient();
    const user = await requestUser(client);
    const guest = user ? null : await getGuestAccessState();
    const row = await findAnalysis(client, videoId);
    // A saved transcript without highlights still needs its first generation.
    const unfinished = row && (!row.topics || (Array.isArray(row.topics) && !row.topics.length)) ? row : null;
    const cached = row?.topics && !input.forceRegenerate && (theme || !unfinished) ? row : null;

    if (guest?.used && !cached) {
      const response = noCredits({
        error: 'Sign in to analyze videos',
        message: theme
          ? 'You have used your free preview. Create a free account to keep analyzing videos.'
          : 'You have used your free preview. Create a free account for 3 videos/month or upgrade for more.',
        requiresAuth: true, redirectTo: '/?auth=signup',
      }, 401);
      setGuestCookies(response, guest);
      return response;
    }
    if (theme) return await themedHighlights(input, cached, guest, req.signal);

    let charge: GenerationDecision | undefined;
    if (user && !hasUnlimitedVideoAllowance(user)) {
      const decision = await canGenerateVideo(user.id, { client });
      // Recording a new video's credit repeats this check within the period.
      const replacesFiller = !!row?.filler;
      const paid = cached || replacesFiller || !decision.allowed ? await lastPaidFor(user.id, videoId, row?.id) : null;
      // Past the limit, a paid video can get what it is missing, but not a second set of highlights.
      const redo = input.forceRegenerate && hasSavedHighlights(row?.topics);
      if (!decision.allowed && (!paid || redo)) return denied(decision);
      if (decision.allowed && (!paid || (paid < decision.stats.periodStart && !replacesFiller))) charge = decision;
    }

    async function recordUsage(videoAnalysisId: string) {
      if (!charge || !user) return;
      const credit = await consumeVideoCreditAtomic({
        userId: user.id, youtubeId: videoId, statsSnapshot: charge.stats, videoAnalysisId,
      });
      if (credit.limitReached) return denied({
        ...charge, reason: 'LIMIT_REACHED', stats: { ...charge.stats, totalRemaining: 0 },
      });
      if (!credit.success) throw dependencyUnavailable('credit-record');
    }

    if (cached) {
      // A shared video can hold another language or an older flattened transcript.
      requireInitialAnalysisContext(cached.topics);
      const saved = cachedAnalysis(cached);
      if (!hasSavedHighlights(cached.topics) || !sameCaptions(transcript, saved.transcript)) {
        return captionConflict(cached.language, videoInfo.language);
      }
      if (user) await required('analysis-save', () => linkVideo(client, user.id, cached.id));
      const response = await recordUsage(cached.id) ?? NextResponse.json({ ...saved, themes: [] });
      setGuestCookies(response, guest);
      return response;
    }

    // Saving would replace the shared captions, so the first highlights must use them.
    if (unfinished && !usesCaptions(unfinished, transcript)) return captionConflict(unfinished.language, videoInfo.language);

    // Everyone reads what is saved here, so the captions and title come from this server, not from the request.
    const captions = row && usesCaptions(row, transcript)
      ? { transcript, language: row.language ?? undefined, availableLanguages: row.available_languages ?? undefined, duration: row.duration }
      : await serverCaptions(videoId, transcript, videoInfo);
    if (!captions) return noCredits({ error: "We couldn't confirm this video's captions. Reload the page, then try again." }, 409);
    const { language, availableLanguages } = captions;
    const duration = videoLength(captions.duration, transcript);
    const unnamed = !row || isPlaceholderTitle(row.title);
    let info = unnamed ? await lookUpVideoInfo(videoId)
      : { title: row.title, author: row.author ?? undefined, thumbnail: row.thumbnail_url ?? undefined };
    const source = { title: info.title, author: info.author, duration, language, availableLanguages };

    const { topics, candidates, modelUsed } = await generate({ ...input, videoInfo: source }, req.signal);
    if (req.signal.aborted) return noCredits({ error: 'Request cancelled' }, 499);
    if (!topics.length) return noCredits({
      error: "We couldn't create highlight reels for this video. Nothing was saved. Wait a few minutes, then try again.",
    }, 502);
    // YouTube may answer by now. Nothing asks again after this.
    if (isPlaceholderTitle(info.title)) info = await lookUpVideoInfo(videoId);
    const { title, author, thumbnail } = info;
    const named = !isPlaceholderTitle(title);
    const saved = await saveVideoAnalysisWithRetry({
      fillerTitle: row?.filler,
      youtubeId: videoId, userId: user?.id || null, title, author: author || null, duration, thumbnailUrl: thumbnail || null,
      transcript, topics, modelUsed, language: language || null, availableLanguages: availableLanguages || null,
    });
    if (!saved.success) throw dependencyUnavailable('analysis-save');
    const videoDbId = saved.videoId;
    const rejection = await recordUsage(videoDbId);
    if (rejection) return rejection;
    // A first note can save the video at any time until now, without an owner and perhaps without its title.
    // The highlights are saved and paid for, so neither of these may fail the request.
    const finishing = [
      user && (!row || unfinished) && claimVideo(videoDbId, user.id, topics[0].title),
      unnamed && named && nameVideo(videoDbId, row?.title ?? 'YouTube Video', { title, author, thumbnail }),
    ];
    for (const result of await Promise.allSettled(finishing)) {
      if (result.status === 'rejected') console.error('Video details not saved');
    }
    if (guest) await recordGuestUsage(guest);

    let themes: string[] = [];
    try {
      themes = await initialThemeDiscovery(() => generateThemesFromTranscript(transcript, source, undefined, language));
    } catch (error) {
      rethrowUnavailable(error);
      console.error('Error generating themes');
    }
    const response = NextResponse.json({
      topics, themes, cached: false, topicCandidates: input.includeCandidatePool ? candidates ?? [] : undefined,
      modelUsed, videoDbId, videoInfo: named ? { title, author, thumbnail } : undefined,
    });
    setGuestCookies(response, guest, { markUsed: true });
    return response;
  } catch (error) {
    if (req.signal.aborted) return noCredits({ error: 'Request cancelled' }, 499);
    const response = initialAnalysisErrorResponse(error);
    if (response) return response;
    console.error('Error in video analysis:', error);
    return noCredits({ error: 'An error occurred while processing your request' }, 500);
  }
}

export const POST = withSecurity(withInitialAnalysis('highlights', handler, { allowCachedAnalysis: true }), SECURITY_PRESETS.PAID);
