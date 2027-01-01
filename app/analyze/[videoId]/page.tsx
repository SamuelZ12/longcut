"use client";

import { dateValue, listOrEmpty, questionList, trimmed } from '@/lib/fields';
import { errorMessage } from '@/lib/error-message';
import { getFallbackVideoInfo } from '@/lib/video-info-provider';
import { useState, useRef, useEffect, useMemo, useCallback } from "react";
import { authErrorText, keepSummary, keptSummary, pendingVideo, rememberRedirect } from '@/lib/video-session';
import { requestAnalysisIntent, takeAnalysisIntent } from '@/lib/initial-analysis-client';
import { RightColumnTabs } from "@/components/right-column-tabs";
import { YouTubePlayer, type YouTubePlayerHandle } from "@/components/youtube-player";
import { HighlightsPanel } from "@/components/highlights-panel";
import { ThemeSelector } from "@/components/theme-selector";
import { LoadingContext } from "@/components/loading-context";
import { LoadingTips } from "@/components/loading-tips";
import { VideoSkeleton } from "@/components/video-skeleton";
import Link from "next/link";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { Topic, TranscriptSegment, VideoInfo, Citation, PlaybackCommand, TranslationRequestHandler } from "@/lib/types";
import { quoteKey } from "@/lib/quote-matcher";
import { hydrateTopicsWithTranscript, normalizeTranscript, sameCaptions, videoLength } from "@/lib/topic-utils";
import { useVideoNotes } from "@/lib/hooks/use-video-notes";
import { useModePreference } from "@/lib/hooks/use-mode-preference";
import { useTranslation } from "@/lib/hooks/use-translation";
import { useSubscription } from "@/lib/hooks/use-subscription";
import { useTranscriptExport } from "@/lib/hooks/use-transcript-export";

import { buildVideoSlug, extractVideoId } from "@/lib/utils";
import { getLanguageName } from "@/lib/language-utils";
import { GUEST_LIMIT_MESSAGE } from "@/lib/limit-message";
import { CAPTIONS_DIFFER, NO_CREDITS_USED_MESSAGE } from "@/lib/no-credits-message";
import { useElapsedTimer } from "@/lib/hooks/use-elapsed-timer";
import { Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { AuthModal } from "@/components/auth-modal";
import { TranscriptExportDialog } from "@/components/transcript-export-dialog";
import { TranscriptExportUpsell } from "@/components/transcript-export-upsell";
import { useAuth } from "@/contexts/auth-context";
import { AbortManager, awaitWithSignal, AI_GENERATION_TIMEOUT_MS } from "@/lib/promise-utils";
import { csrfFetch } from "@/lib/csrf-client";
import { toast } from "sonner";
import { buildSuggestedQuestionFallbacks } from "@/lib/suggested-question-fallback";
import { DependencyUnavailableError, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/dependency-unavailable';
import { ServiceUnavailable } from '@/components/service-unavailable';
import { fetchAnalysisDependency, savedProgress, fetchSavedAnalysis, postJson, type AnalysisFlow } from '@/lib/analysis-dependency-client';


type PageState = 'opening' | 'cached' | 'fetching' | 'ready';
type AuthModalTrigger = 'manual' | 'save-note';
type Highlights = { topics: Topic[]; themes?: string[]; videoDbId?: string | null };
type ReelView = {
  topics: Topic[];
  selectedTopic?: Topic | null;
  theme?: string;
  loading?: boolean;
  error?: string;
};

type CachedVideo = Highlights & {
  videoInfo?: VideoInfo;
  transcript: TranscriptSegment[];
  summary?: string | { content?: string } | null;
  suggestedQuestions?: string[];
};

type Video = {
  videoId: string | null;
  transcript: TranscriptSegment[];
  videoDbId?: string | null;
  videoInfo?: VideoInfo | null;
  storedQuestions?: string[];
  questions?: string[];
  // Undefined until the summary starts. Null opens chat while it is pending.
  summary?: CachedVideo['summary'];
  // The video has a row of its own, with or without highlights.
  saved?: boolean;
  // Lets the server save a summary it wrote before that row existed.
  summaryReceipt?: string;
  shareReady?: boolean;
};

function normalizeErrorMessage(message: unknown, fallback: string) {
  const text = trimmed(message) || fallback;
  return /user aborted request/i.test(text) ? 'Request cancelled' : text;
}

function buildApiErrorMessage(data: Record<string, unknown> | null, fallback: string) {
  // The message says how to continue. The error is only its heading.
  const details = trimmed(data?.message) || [trimmed(data?.error), trimmed(data?.details)].filter(Boolean).join(': ');
  const message = normalizeErrorMessage(details, fallback);
  const credits = trimmed(data?.creditsMessage) || (!!data?.noCreditsUsed && NO_CREDITS_USED_MESSAGE);
  if (!credits || message.toLowerCase().includes(credits.toLowerCase())) return message;
  return `${message}\n${credits}`;
}

function isFlattenedTranscript(transcript: TranscriptSegment[], videoInfo?: VideoInfo) {
  if (transcript.length > 2) return false;
  const last = transcript[transcript.length - 1];
  const end = last.start + last.duration;
  const duration = Number(videoInfo?.duration);
  const reference = Number.isFinite(duration) && duration > 0 ? duration : end;
  const words = transcript.reduce((sum, segment) => sum + (segment.text.match(/\S+/g)?.length ?? 0), 0);
  return reference > 120 && end >= reference * 0.9 && words > 150;
}

class TranscriptError extends Error {
  constructor(message: string, readonly failure?: { title: string; resetAt?: string }) { super(message); }
}

async function readCache(url: string, signal: AbortSignal): Promise<CachedVideo | null> {
  const data = await fetchSavedAnalysis(url, signal);
  return data && { ...data, transcript: normalizeTranscript(data.transcript) };
}

// A new profile or its saved video can take a moment to become available.
const linkRetries: Record<number, number[]> = { 404: [1000, 2000, 3000], 503: [2000, 4000] };

function linkAfterSignIn(id: string, onLinked: (videoDbId: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  let timer = setTimeout(link, 1500);

  async function link(attempt = 0) {
    try {
      signal.throwIfAborted();
      const response = await csrfFetch.post('/api/link-video', { videoId: id }, { signal });
      if (response.ok) {
        const { alreadyLinked, videoDbId } = await response.json();
        signal.throwIfAborted();
        if (!alreadyLinked) toast.success('Video saved to your library!');
        if (videoDbId) onLinked(videoDbId);
        if (pendingVideo() === id) sessionStorage.removeItem('pendingVideoId');
        return;
      }
      const delay = linkRetries[response.status]?.[attempt];
      if (delay && !signal.aborted) timer = setTimeout(link, delay, attempt + 1);
    } catch (error) {
      if (!signal.aborted) console.error('Failed to link video:', error);
    }
  }

  return () => {
    clearTimeout(timer);
    controller.abort();
  };
}

export default function AnalyzePage() {
  const { videoId: routeVideoId } = useParams<{ videoId: string }>();
  const urlParam = useSearchParams().get('url');
  const url = urlParam ?? `https://www.youtube.com/watch?v=${routeVideoId}`;
  return <Workspace key={`${routeVideoId}|${url}`} routeVideoId={routeVideoId} normalizedUrl={url} />;
}

// Each video owns its pending requests, paid handoff and playback state.
function Workspace({ routeVideoId, normalizedUrl }: { routeVideoId: string; normalizedUrl: string }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const cachedParam = searchParams.get('cached');
  const isCachedQuery = /^(1|true)$/i.test(cachedParam ?? '');
  const forceRegenerate = /^(1|true)$/i.test(searchParams.get('regen') ?? '');
  const authErrorParam = searchParams.get('auth_error');
  const slugParam = searchParams.get('slug');
  const [pageState, setPageState] = useState<PageState>(isCachedQuery ? 'cached' : 'opening');
  const { mode, isLoading: isModeLoading } = useModePreference();
  const [error, setError] = useState("");
  const [transcriptFailure, setTranscriptFailure] = useState<{ title: string; resetAt?: string } | null>(null);
  const [video, setVideo] = useState<Video>({ videoId: null, transcript: [] });
  const { videoId, videoDbId, videoInfo = null, transcript, summary, saved, summaryReceipt, shareReady } = video;
  const [reels, setReels] = useState<ReelView>({ topics: [] });
  const {
    topics, selectedTopic = null, theme: selectedTheme = null,
    loading: isLoadingThemeTopics = false, error: themeError = null,
  } = reels;
  const [themes, setThemes] = useState<string[]>([]);
  const baseTopics = useRef<Topic[]>([]);
  const byTheme = useRef(new Map<string, Topic[]>());
  const setSelectedTopic = useCallback((selectedTopic: Topic | null) => {
    setReels(view => ({ ...view, selectedTopic }));
  }, []);
  const [highlightGenerationError, setHighlightGenerationError] = useState<string | null>(null);
  const [highlightsNeedOtherCaptions, setHighlightsNeedOtherCaptions] = useState(false);
  const [highlightGenerationStartTime, setHighlightGenerationStartTime] = useState<number | null>(null);
  const isGeneratingHighlights = highlightGenerationStartTime !== null;
  const [requestedLanguage, setRequestedLanguage] = useState<string>();
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);

  const [playbackCommand, setPlaybackCommand] = useState<PlaybackCommand | null>(null);
  const [transcriptHeight, setTranscriptHeight] = useState<string>("auto");
  const [citationHighlight, setCitationHighlight] = useState<Citation | null>(null);
  const youtubePlayerRef = useRef<YouTubePlayerHandle | null>(null);
  const abortManager = useRef(new AbortManager());
  const activeInitialization = useRef<AbortController | null>(null);
  const paidWorkBlocked = useRef(false);
  const highlightHandoff = useRef<string | null>(null);
  const pendingSummary = useRef<Promise<string | null>>(undefined);
  const [needsAnalysisIntent, setNeedsAnalysisIntent] = useState(false);
  const stopPaidWork = useCallback(() => {
    paidWorkBlocked.current = true;
    abortManager.current.cleanup();
    setReels(view => ({ ...view, loading: false }));
    setError(SERVICE_UNAVAILABLE_MESSAGE);
  }, []);
  const paidFetch = useCallback(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (paidWorkBlocked.current) throw new DependencyUnavailableError('paid-work');
    init?.signal?.throwIfAborted();
    const response = await awaitWithSignal(fetch(input, init), init?.signal ?? undefined);
    init?.signal?.throwIfAborted();
    if (response.status === 503) {
      stopPaidWork();
      throw new DependencyUnavailableError('paid-work');
    }
    return response;
  }, [stopPaidWork]);
  const persistAnalysisUpdate = useCallback(async (body: Record<string, unknown>, signal: AbortSignal) => {
    try {
      signal.throwIfAborted();
      const response = await awaitWithSignal(csrfFetch.post('/api/update-video-analysis', body, { signal }), signal);
      if (response.status >= 500) throw new DependencyUnavailableError('analysis-update');
      return response;
    } catch (error) {
      if (signal.aborted) throw error;
      stopPaidWork();
      throw new DependencyUnavailableError('analysis-update');
    }
  }, [stopPaidWork]);
  const readSummary = useCallback(async () => {
    const text = typeof summary === 'string' ? summary : summary?.content;
    return text || await pendingSummary.current || null;
  }, [summary]);
  const cachedHighlights = useRef<Highlights | null>(null);

  const [playAllIndex, setPlayAllIndex] = useState<number | null>(null);

  const {
    selectedLanguage,
    handleRequestTranslation,
    translateTranscript,
    handleLanguageChange,
  } = useTranslation(paidFetch, transcript);

  const translateWithContext: TranslationRequestHandler = useCallback(
    (text: string, cacheKey: string, scenario?, targetLanguage?) => {
      return handleRequestTranslation(text, cacheKey, scenario, videoInfo, targetLanguage);
    },
    [handleRequestTranslation, videoInfo]
  );

  useEffect(() => {
    if (!shareReady || !videoId) return;
    const slug = buildVideoSlug(videoInfo?.title || `YouTube Video ${videoId}`, videoId, slugParam);
    const path = `/v/${slug}`;
    if (window.location.pathname !== path) {
      // The public page lives at this address. The mark lets a refresh reopen the workspace.
      window.history.replaceState({ ...window.history.state, workspace: videoId }, '', path + window.location.search);
    }
  }, [shareReady, videoId, videoInfo?.title, slugParam]);

  const highlightGenerationElapsedTime = useElapsedTimer(highlightGenerationStartTime);

  const { user, loading: isLoadingUser } = useAuth();
  const [authModal, setAuthModal] = useState<AuthModalTrigger | null>(null);

  const storeCurrentVideoForAuth = useCallback(() => {
    if (videoId && !user) rememberRedirect('pendingVideoId', videoId);
  }, [user, videoId]);
  // Signing in saves the remembered video. Someone whose session is still loading is not signing in.
  useEffect(() => {
    if (!isLoadingUser) storeCurrentVideoForAuth();
  }, [isLoadingUser, storeCurrentVideoForAuth]);

  const handleAuthRequired = useCallback(() => {
    storeCurrentVideoForAuth();
    setAuthModal('manual');
  }, [storeCurrentVideoForAuth]);

  const subscription = useSubscription({ user, onAuthRequired: handleAuthRequired });
  const { subscriptionStatus, isCheckingSubscription, fetchSubscriptionStatus } = subscription;
  useEffect(() => {
    if (user && !subscriptionStatus && !isCheckingSubscription) void fetchSubscriptionStatus();
  }, [user, subscriptionStatus, isCheckingSubscription, fetchSubscriptionStatus]);

  const { dialog, upsell, handleRequestExport, exportButtonState } = useTranscriptExport({
    videoId, transcript, topics, videoInfo, user, translateTranscript, ...subscription,
    onAuthRequired: handleAuthRequired,
  });

  const hasRedirectedForLimit = useRef(false);

  const requestSeek = useCallback((time: number) => {
    setPlaybackCommand(youtubePlayerRef.current?.seekTo(time) ? null : { type: 'SEEK', time });
  }, []);

  const clearPlaybackCommand = useCallback(() => {
    setPlaybackCommand(null);
  }, []);

  const promptSignInForNotes = useCallback(() => {
    storeCurrentVideoForAuth();
    setAuthModal('save-note');
  }, [storeCurrentVideoForAuth]);

  function redirectToAuthForLimit(message: unknown) {
    if (hasRedirectedForLimit.current) return;
    hasRedirectedForLimit.current = true;
    storeCurrentVideoForAuth();
    rememberRedirect('limitRedirectMessage', trimmed(message) || GUEST_LIMIT_MESSAGE);
    router.push('/?auth=limit');
  }

  const userId = user?.id;
  const rememberSavedVideo = useCallback((videoDbId: string) => {
    setVideo(previous => previous.saved ? previous : { ...previous, videoDbId, saved: true });
  }, []);
  const noteActions = useVideoNotes({
    videoId, videoDbId, userId, requestSignIn: promptSignInForNotes, onVideoSaved: rememberSavedVideo,
  });
  useEffect(() => {
    if (userId && videoId && (shareReady || pendingVideo() === videoId)) {
      return linkAfterSignIn(videoId, rememberSavedVideo);
    }
  }, [userId, videoId, shareReady, rememberSavedVideo]);

  useEffect(() => {
    const currentAbortManager = abortManager.current;
    return () => {
      // Abort all pending requests when component unmounts
      activeInitialization.current = null;
      currentAbortManager.cleanup();
    };
  }, []);

  useEffect(() => {
    if (!authErrorParam || !routeVideoId) return;

    toast.error(authErrorText(authErrorParam));

    const params = new URLSearchParams(searchParams.toString());
    params.delete('auth_error');

    const queryString = params.toString();
    router.replace(
      `/analyze/${routeVideoId}${queryString ? `?${queryString}` : ''}`,
      { scroll: false }
    );
  }, [authErrorParam, router, routeVideoId, searchParams]);

  const startSummary = useCallback((flow: AnalysisFlow, captions: TranscriptSegment[], info?: VideoInfo | null) => {
    setVideo(previous => ({ ...previous, summary: null }));
    let text: string | null = null;
    const work = abortManager.current.background('takeaways', AI_GENERATION_TIMEOUT_MS, async signal => {
      const response = await paidFetch('/api/generate-summary', postJson({
        transcript: captions, videoInfo: info, videoId: flow.videoId, targetLanguage: info?.language,
      }, signal, flow));
      if (!response.ok) {
        // Without a reason, a refused summary looks like one that is still missing by accident.
        const data = response.status === 403 && await response.json().catch(() => null);
        if (data?.error) toast.error('No summary for these captions', { description: data.error });
        return;
      }
      const { summaryContent, receipt } = await response.json();
      signal.throwIfAborted();
      text = summaryContent || null;
      if (receipt) keepSummary(flow.videoId, info?.language, { summary: summaryContent, receipt });
      setVideo(previous => ({ ...previous, summary: text, summaryReceipt: receipt }));
    });
    pendingSummary.current = work.then(() => text);
  }, [paidFetch]);

  const loadCaptions = useCallback(async (flow: AnalysisFlow, language: string | undefined, signal: AbortSignal) => {
    const [response, metadata] = await Promise.all([
      paidFetch('/api/transcript', postJson({ url: normalizedUrl, lang: language }, signal, flow)).catch(error => {
        if (paidWorkBlocked.current) throw new Error(SERVICE_UNAVAILABLE_MESSAGE);
        if (error.name === 'AbortError') throw new Error('Transcript request timed out. Please try again.');
        throw new Error('Network error: Unable to fetch transcript. Please ensure the server is running.');
      }),
      fetch('/api/video-info', postJson({ url: normalizedUrl }, signal)).catch(() => null),
    ]);
    signal.throwIfAborted();
    if (!response.ok) {
      const data = await response.json().catch(() => ({ error: 'Unknown error' }));
      const titles: Record<string, string> = {
        TRANSCRIPT_SPEND_THROTTLED: 'Fresh transcript requests paused',
        TRANSCRIPT_ELIGIBILITY_REQUIRED: data.requiresAuth ? 'Sign in to continue' : 'Video allowance required',
        TRANSCRIPT_UNAVAILABLE: 'Captions unavailable',
        TRANSCRIPT_DEPENDENCY_FAILURE: 'Transcript service unavailable',
        TRANSCRIPT_UNKNOWN_UPSTREAM_ACCEPTANCE: 'Transcript request not confirmed',
      };
      const title = titles[data.code];
      const resetAt = dateValue(data.resetAt);
      throw new TranscriptError(buildApiErrorMessage(data, 'Failed to fetch transcript'), title ? { title, resetAt } : undefined);
    }
    const data = await response.json().catch(error => {
      if (error?.name === 'AbortError') throw new Error('Transcript processing timed out. The video may be too long. Please try again.');
      throw new Error('Failed to process transcript data. Please try again.');
    });
    signal.throwIfAborted();
    const captions = normalizeTranscript(data.transcript);
    const raw = metadata?.ok && await metadata.json().catch(() => null);
    signal.throwIfAborted();
    const info: VideoInfo = {
      ...(raw?.title && !raw.error ? raw : getFallbackVideoInfo(flow.videoId)),
      duration: videoLength(raw?.duration || data.videoDuration, captions),
      language: data.language, availableLanguages: data.availableLanguages, captionReceipt: data.captionReceipt,
    };
    return { captions, info };
  }, [normalizedUrl, paidFetch]);

  const clearVideo = useCallback((id: string) => {
    handleLanguageChange(null);
    setVideo({ videoId: id, transcript: [] });
    setNeedsAnalysisIntent(false);
    setError('');
    setTranscriptFailure(null);
    setVideoDuration(0);
    cachedHighlights.current = null;
    baseTopics.current = [];
    byTheme.current.clear();
    setThemes([]);
    setReels({ topics: [] });
    setHighlightGenerationStartTime(null);
    setHighlightGenerationError(null);
    setHighlightsNeedOtherCaptions(false);
    setCurrentTime(0);
    setCitationHighlight(null);
    setPlaybackCommand(null);
    setPlayAllIndex(null);
  }, [handleLanguageChange]);

  const openCaptions = useCallback((flow: AnalysisFlow, captions: TranscriptSegment[], info: VideoInfo) => {
    setVideo(previous => ({ ...previous, transcript: captions, videoInfo: info }));
    setVideoDuration(Math.max(0, Number(info.duration) || 0));
    startSummary(flow, captions, info);
  }, [startSummary]);

  const processVideo = useCallback(async (intentional = false, preferredLanguage?: string, flowId?: string) => {
    const manager = abortManager.current;
    manager.cleanup();
    // Only acquisition has a 60s deadline. Long-running AI requests have separate deadlines.
    const controller = manager.createController('process-video', 60_000,
      new DOMException('Analysis initialization timed out. Please try again.', 'TimeoutError'));
    const { signal } = controller;
    activeInitialization.current = controller;
    const url = normalizedUrl;
    try {
      const id = extractVideoId(url);
      if (!id) throw new Error('Invalid YouTube URL');
      const submitted = flowId ?? takeAnalysisIntent(id);
      highlightHandoff.current = submitted;
      pendingSummary.current = undefined;
      paidWorkBlocked.current = false;
      clearVideo(id);

      // Opening a link never grants permission to start paid work, including on a cache miss.
      const row = forceRegenerate ? null : await readCache(url, signal);
      signal.throwIfAborted();
      const sameTrack = !preferredLanguage || row?.videoInfo?.language === preferredLanguage;
      const cached = row?.transcript.length && sameTrack && !isFlattenedTranscript(row.transcript, row.videoInfo) ? row : null;
      if (cached) {
        setPageState('cached');
        setVideo({
          videoId: id, videoDbId: cached.videoDbId, transcript: cached.transcript, videoInfo: cached.videoInfo,
          storedQuestions: questionList(cached.suggestedQuestions), saved: true, shareReady: !!cached.topics, summary: cached.summary || undefined,
        });
        setVideoDuration(Math.max(0, Number(cached.videoInfo?.duration) || 0));
        if (Array.isArray(cached.topics) && cached.topics.length) cachedHighlights.current = cached;
        if (cached.summary) return;
        const kept = keptSummary(id, cached.videoInfo?.language);
        if (kept) return setVideo(previous => ({ ...previous, summary: kept.summary, summaryReceipt: kept.receipt }));
      } else if (row?.videoDbId) {
        // Replacing captions does not change the row that owns the notes.
        setVideo(previous => ({ ...previous, videoDbId: row.videoDbId }));
      }
      if (!intentional && !submitted) {
        setNeedsAnalysisIntent(true);
        return;
      }

      const flow = { videoId: id, flowId: submitted || await requestAnalysisIntent(id, signal) };
      signal.throwIfAborted();
      highlightHandoff.current = flow.flowId;
      // This only proves the billing data can be read. The server applies the allowance to each request.
      await fetchAnalysisDependency('/api/check-limit', { signal });

      if (cached) return startSummary(flow, cached.transcript, cached.videoInfo);

      setPageState('fetching');
      const { captions, info } = await loadCaptions(flow, preferredLanguage, signal);
      openCaptions(flow, captions, info);
    } catch (error) {
      if (activeInitialization.current !== controller) return;
      if (signal.aborted && signal.reason?.name !== 'TimeoutError') return;
      const message = signal.aborted ? signal.reason.message : error instanceof Error && error.message;
      if (error instanceof TranscriptError) setTranscriptFailure(error.failure ?? null);
      setError(normalizeErrorMessage(message, 'An error occurred'));
    } finally {
      controller.abort();
      if (activeInitialization.current === controller) {
        activeInitialization.current = null;
        setPageState('ready');
      }
    }
  }, [normalizedUrl, forceRegenerate, clearVideo, loadCaptions, openCaptions, startSummary]);

  const initialized = useRef(false);
  useEffect(() => {
    if (isModeLoading || initialized.current) return;
    // Strict Mode can immediately tear down the first mount. Only the surviving
    // effect may consume the one-shot intent or start a request.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      initialized.current = true;
      void processVideo();
    });
    return () => { cancelled = true; };
  }, [isModeLoading, processVideo]);

  const handleTimestampClick = useCallback((seconds: number, citation?: Citation) => {
    setPlayAllIndex(null);
    setSelectedTopic(null);
    setCitationHighlight(citation ?? null);
    document.getElementById('video-container')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    requestSeek(seconds);
  }, [requestSeek, setSelectedTopic]);

  const selectTopic = useCallback((topic: Topic) => {
    setCitationHighlight(null);
    setSelectedTopic(topic);
  }, [setSelectedTopic]);

  const playTopic = useCallback((topic: Topic) => {
    setPlayAllIndex(null);
    selectTopic(topic);
    const segment = topic.segments[0];
    if (segment) requestSeek(segment.start);
  }, [selectTopic, requestSeek]);

  function togglePlayAll() {
    if (playAllIndex !== null) {
      setPlayAllIndex(null);
      setPlaybackCommand({ type: 'PAUSE' });
    } else if (topics.length) {
      setSelectedTopic(null);
      setPlaybackCommand(null);
      setPlayAllIndex(0);
    }
  }


  function showHighlights(data: Highlights) {
    if (data.videoDbId) setVideo(previous => ({ ...previous, videoDbId: data.videoDbId }));
    const topics = hydrateTopicsWithTranscript(data.topics, transcript);
    baseTopics.current = topics;
    setReels(view => ({ ...view, topics, selectedTopic: null }));
    setThemes(listOrEmpty(data.themes));
  }

  // A short list is filled up on screen only, whether it is new or saved. Chat has its own for an empty one.
  const ownQuestions = video.questions ?? video.storedQuestions;
  const suggestedQuestions = useMemo(() => ownQuestions?.length
    ? [...ownQuestions, ...buildSuggestedQuestionFallbacks(3 - ownQuestions.length, [], ownQuestions)] : undefined, [ownQuestions]);

  // The analysis flow closes with highlights. The saved video authorizes this request instead.
  function startQuestions(topics: Topic[], saved: string[]) {
    if (video.storedQuestions?.length || video.questions?.length) return;
    // Another viewer can finish the same video first.
    if (saved.length) {
      setVideo(previous => ({ ...previous, storedQuestions: saved }));
      return;
    }
    abortManager.current.background('suggested-questions', 60_000, async signal => {
      const request = paidFetch('/api/suggested-questions', postJson({
        videoId, transcript, topics: topics.map(({ title }) => ({ title })), videoTitle: videoInfo?.title, language: videoInfo?.language,
      }, signal));
      const response = await awaitWithSignal(request, signal);
      const data = response.ok && await awaitWithSignal(response.json(), signal).catch(() => null);
      signal.throwIfAborted();
      if (!data) return;
      const valid = questionList(data.questions).slice(0, 3);
      setVideo(previous => ({ ...previous, questions: valid }));
    });
  }

  async function handleGenerateHighlights() {
    if (!videoId || !transcript.length || isGeneratingHighlights) return;
    setHighlightGenerationError(null);
    if (cachedHighlights.current && !forceRegenerate) {
      showHighlights(cachedHighlights.current);
      cachedHighlights.current = null;
      return;
    }

    const failure = 'Failed to generate highlight reels. Please try again.';
    const controller = abortManager.current.createController('highlights', AI_GENERATION_TIMEOUT_MS, new Error(failure));
    const { signal } = controller;
    setHighlightGenerationStartTime(Date.now());
    try {
      // A flow may authorize this first click. No later click can claim it again.
      const handoff = highlightHandoff.current;
      highlightHandoff.current = null;
      let flow = { videoId, flowId: handoff || await requestAnalysisIntent(videoId, signal) };
      signal.throwIfAborted();
      const generate = (flow: AnalysisFlow) => paidFetch('/api/video-analysis', postJson({
        videoId, videoInfo, transcript, mode, forceRegenerate,
      }, signal, flow));
      let response = await generate(flow);
      if (handoff && response.status === 409) {
        const denial = await response.clone().json().catch(() => null);
        if (denial?.code === 'ANALYSIS_INTENT_REQUIRED') {
          const flowId = await requestAnalysisIntent(videoId, signal);
          signal.throwIfAborted();
          flow = { videoId, flowId };
          response = await generate(flow);
        }
      }
      if (!response.ok) {
        const data = await response.json().catch(() => ({ error: 'Unknown error' }));
        signal.throwIfAborted();
        if (data?.requiresAuth || response.status === 401) {
          redirectToAuthForLimit(data?.message);
          return;
        }
        setHighlightsNeedOtherCaptions(data?.code === CAPTIONS_DIFFER);
        throw new Error(buildApiErrorMessage(data, 'Failed to generate highlight reels'));
      }
      const result = await awaitWithSignal(response.json(), signal);
      signal.throwIfAborted();
      // A video ID can still point to a different language or an older, flattened transcript.
      if (result.cached && !sameCaptions(transcript, result.transcript)) {
        setHighlightsNeedOtherCaptions(true);
        throw new Error('This video was saved with different captions. Reload the page to see its highlights.');
      }
      startQuestions(Array.isArray(result.topics) ? result.topics : [], questionList(result.suggestedQuestions));
      showHighlights(result);
      // A title YouTube did not give before can arrive now.
      setVideo(previous => ({
        ...previous, saved: true, videoInfo: previous.videoInfo && { ...previous.videoInfo, ...(!result.cached && result.videoInfo) },
      }));
      abortManager.current.background('confirm-share-ready', 60_000, async signal => {
        if (await savedProgress(normalizedUrl, signal) === 'analyzed' && !signal.aborted) {
          setVideo(previous => ({ ...previous, shareReady: true }));
        }
      });
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        setHighlightGenerationError(normalizeErrorMessage(
          error instanceof Error && error.message, failure,
        ));
      }
    } finally {
      setHighlightGenerationStartTime(null);
      controller.abort();
    }
  }

  // A summary finished before the video was saved is saved now.
  useEffect(() => {
    // A failed save stops paid work, and highlights may still be on their way.
    if (!saved || !summaryReceipt || isGeneratingHighlights) return;
    const controller = new AbortController();
    persistAnalysisUpdate({ videoId, summary, receipt: summaryReceipt }, controller.signal).then(({ ok }) => {
      if (ok) setVideo(previous => ({ ...previous, summaryReceipt: undefined }));
    }).catch(() => {});
    return () => controller.abort();
    // A placeholder title refuses the receipt. Highlights replace it, so this runs once more after them.
  }, [summary, summaryReceipt, saved, isGeneratingHighlights, videoId, persistAnalysisUpdate]);

  async function handleThemeSelect(label: string | null) {
    if (!videoId) return;
    const theme = label?.trim();
    setPlayAllIndex(null);
    const base = { topics: baseTopics.current };
    if (!theme || theme === selectedTheme) return setReels(base);

    // Keep the previous rows under the loading overlay. A late result can
    // populate the cache, but only the selected theme can change the view.
    setReels({ topics, theme, loading: true });
    function finish(result: ReelView) {
      setReels(view => view.theme === theme ? result : view);
    }

    let result = byTheme.current.get(theme);
    if (!result) {
      const key = `theme:${theme}`;
      if (abortManager.current.getSignal(key)) return;
      const controller = abortManager.current.createController(key);
      try {
        const keys = new Set(base.topics.flatMap(({ quote }) =>
          quote?.timestamp && quote.text ? [quoteKey(quote)] : []));
        const response = await paidFetch('/api/video-analysis', postJson({
          videoId, videoInfo, transcript, theme, excludeTopicKeys: [...keys], mode,
        }, controller.signal));
        if (!response.ok) {
          const data = await response.json().catch(() => ({ error: 'Unknown error' }));
          throw new Error(buildApiErrorMessage(data, 'Failed to generate themed topics'));
        }
        const data = await response.json();
        controller.signal.throwIfAborted();
        if (data.error) throw new Error(data.error);
        result = hydrateTopicsWithTranscript(data.topics, transcript);
        byTheme.current.set(theme, result);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        return finish({ ...base, error: errorMessage(error, 'Failed to generate themed topics') });
      } finally {
        controller.abort();
      }
    }
    finish({
      theme, topics: result, selectedTopic: result[0],
      error: result.length ? undefined : 'No highlights available for this theme yet.',
    });
  }

  useEffect(() => {
    const video = document.getElementById('video-container');
    if (!video) return;
    let frame: number;
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTranscriptHeight(`${Math.max(video.offsetHeight, 420)}px`));
    };
    const observer = new ResizeObserver(resize);
    observer.observe(video);
    window.addEventListener('resize', resize);
    resize();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      observer.disconnect();
    };
  }, [videoId, transcript.length, pageState]);

  // After an outage the captions, chat and drafts on screen are still good. Only an unfinished summary starts again.
  async function resume() {
    const id = videoId;
    if (!id) return;
    paidWorkBlocked.current = false;
    setError('');
    if (summary || needsAnalysisIntent) return;
    const { signal } = abortManager.current.createController('resume', 20_000);
    try {
      startSummary({ videoId: id, flowId: await requestAnalysisIntent(id, signal) }, transcript, videoInfo);
    } catch (error) {
      if (!signal.aborted) toast.error('The summary could not be written', { description: errorMessage(error) });
    }
  }

  async function selectLanguage(code: string | null) {
    if (!code || !videoInfo?.availableLanguages?.includes(code)) return handleLanguageChange(code);
    // Everything that can fail comes first, so a failure leaves the video, captions and chat as they are.
    const { signal } = abortManager.current.createController('language', 60_000,
      new DOMException('Loading the captions took too long. Please try again.', 'TimeoutError'));
    const name = getLanguageName(code);
    const progress = toast.loading(`Loading ${name} captions…`);
    try {
      const permission = await requestAnalysisIntent(routeVideoId, signal).then(flowId => ({ flowId }), (error: unknown) => ({ error }));
      signal.throwIfAborted();
      const row = await readCache(normalizedUrl, signal);
      signal.throwIfAborted();
      if (row?.videoInfo?.language === code) {
        // Captions that are already saved need no allowance.
        const flowId = 'flowId' in permission ? permission.flowId : undefined;
        setRequestedLanguage(code);
        void processVideo(!!flowId, code, flowId);
        return;
      }
      if ('error' in permission) throw permission.error;
      const flow = { videoId: routeVideoId, flowId: permission.flowId };
      await fetchAnalysisDependency('/api/check-limit', { signal });
      const { captions, info } = await loadCaptions(flow, code, signal);
      abortManager.current.cleanup();
      pendingSummary.current = undefined;
      highlightHandoff.current = flow.flowId;
      setRequestedLanguage(code);
      clearVideo(routeVideoId);
      // Replacing captions does not change the row that owns the notes.
      setVideo({ videoId: routeVideoId, transcript: [], videoDbId: row?.videoDbId });
      openCaptions(flow, captions, info);
    } catch (error) {
      if (signal.aborted && signal.reason?.name !== 'TimeoutError') return;
      toast.error(`Couldn't switch to ${name}`, { description: errorMessage(signal.aborted ? signal.reason : error, 'Please try again.') });
    } finally {
      toast.dismiss(progress);
    }
  }

  // An error can sit above a usable cached transcript.
  function renderStatus() {
    const retry = () => processVideo(true, requestedLanguage);
    if (pageState === 'cached') {
      return (
        <section className="flex min-h-[calc(100vh-11rem)] items-center justify-center px-5">
          <div className="w-full max-w-[1800px]">
            <VideoSkeleton />
          </div>
        </section>
      );
    }
    if (pageState !== 'ready') {
      return (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5">
          {error && (
            <div className="mb-6 w-full max-w-2xl">
              <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-xs font-medium text-red-600 shadow-sm">
                {error}
              </div>
            </div>
          )}
          <div className="flex flex-col items-center text-center">
            <Loader2 className="mb-3.5 h-7 w-7 animate-spin text-primary" />
            <p className="text-sm font-medium text-slate-700">
              {requestedLanguage
                ? `Switching to ${getLanguageName(requestedLanguage)}...`
                : 'Loading video workspace'}
            </p>
            {!requestedLanguage && (
              <p className="mt-1.5 text-xs text-slate-500">
                {pageState === 'fetching' && 'Fetching transcript...'}
              </p>
            )}
          </div>
          <div className="mt-10 w-full max-w-2xl">
            <LoadingContext />
          </div>
          <div className="w-full max-w-2xl">
            <LoadingTips />
          </div>
        </section>
      );
    }
    if (error === SERVICE_UNAVAILABLE_MESSAGE) return <ServiceUnavailable onRetry={transcript.length ? resume : retry} />;
    if (needsAnalysisIntent && !error) {
      const [title, action] = transcript.length
        ? ['Summary not generated yet', 'Generate missing summary']
        : ['Ready to analyze this video', 'Analyze video'];
      return (
        <section className="mx-auto my-6 max-w-2xl px-5 text-center">
          <h2 className="text-xl font-semibold">{title}</h2>
          <p className="my-3 text-sm text-slate-600">Start analysis to generate missing content using your available allowance.</p>
          <button type="button" disabled={isModeLoading}
            onClick={retry}
            className="rounded-full bg-slate-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-50">
            {action}
          </button>
        </section>
      );
    }
    if (topics.length || !error) return null;
    return (
      <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5 text-center">
        <Card className="w-full max-w-2xl border border-slate-200 bg-white/90 p-9 backdrop-blur-sm">
          <div className="space-y-4">
            <div>
              <h2 className="text-xl font-semibold text-slate-900">
                {transcriptFailure?.title ?? "We couldn't finish analyzing this video"}
              </h2>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                {error}
              </p>
              {transcriptFailure?.resetAt && (
                <p role="status" className="mt-2 text-sm text-slate-600">
                  Try again after {new Date(transcriptFailure.resetAt).toLocaleString()}. No automatic retry will run.
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
              <Link
                href="/"
                className="inline-flex items-center justify-center rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-[#f8fafc]"
              >
                Go to home
              </Link>
              <button
                type="button"
                onClick={retry}
                className="inline-flex items-center justify-center rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 disabled:pointer-events-none disabled:opacity-50"
                disabled={isModeLoading}
              >
                Try again
              </button>
            </div>
          </div>
        </Card>
      </section>
    );
  }

  const showThemes = themes.length > 0 || isLoadingThemeTopics || themeError || selectedTheme;
  return (
    <div className="min-h-screen bg-white pt-12 pb-2">
      {renderStatus()}
      {videoId && transcript.length > 0 && pageState === 'ready' && (
        <div className="mx-auto w-full max-w-[1800px] px-5 pb-5 pt-0">
          {error && (
            <div className="mb-6 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-xs font-medium text-red-600 shadow-sm">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            {/* Left Column - Video (2/3 width) */}
            <div className="lg:col-span-2">
              <div className="sticky top-[6.5rem] space-y-3.5" id="video-container">
                <YouTubePlayer
                  key={videoId}
                  ref={youtubePlayerRef}
                  videoId={videoId}
                  selectedTopic={selectedTopic}
                  playbackCommand={playbackCommand}
                  onCommandExecuted={clearPlaybackCommand}
                  topics={topics}
                  onTopicSelect={selectTopic}
                  onTimeUpdate={setCurrentTime}
                  playAllIndex={playAllIndex}
                  setPlayAllIndex={setPlayAllIndex}
                  onDurationChange={setVideoDuration}
                />
                {showThemes && (
                  <div className="flex justify-center">
                    <ThemeSelector
                      themes={themes}
                      selectedTheme={selectedTheme}
                      onSelect={handleThemeSelect}
                      isLoading={isLoadingThemeTopics}
                      error={themeError}
                      selectedLanguage={selectedLanguage}
                      onRequestTranslation={translateWithContext}
                    />
                  </div>
                )}
                <HighlightsPanel
                  topics={topics}
                  selectedTopic={selectedTopic}
                  onTopicSelect={playTopic}
                  onSeek={requestSeek}
                  onPlayAll={togglePlayAll}
                  isPlayingAll={playAllIndex !== null}
                  currentTime={currentTime}
                  videoDuration={videoDuration}
                  isLoadingThemeTopics={isLoadingThemeTopics}
                  videoId={videoId}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                  onGenerateHighlights={handleGenerateHighlights}
                  isGeneratingHighlights={isGeneratingHighlights}
                  highlightGenerationElapsedTime={highlightGenerationElapsedTime}
                  highlightGenerationError={highlightGenerationError}
                  canGenerateHighlights={!highlightsNeedOtherCaptions}
                />
              </div>
            </div>

            {/* Right Column - Tabbed Interface (1/3 width) */}
            <div className="lg:col-span-1">
              <div
                className="sticky top-[6.5rem]"
                id="right-column-container"
                style={{ height: transcriptHeight, maxHeight: transcriptHeight, minHeight: 420 }}
              >
                <RightColumnTabs
                  key={videoInfo?.language}
                  paidFetch={paidFetch}
                  readSummary={readSummary}
                  transcript={transcript}
                  selectedTopic={selectedTopic}
                  onTimestampClick={handleTimestampClick}
                  currentTime={currentTime}
                  topics={topics}
                  citationHighlight={citationHighlight}
                  videoId={videoId}
                  videoTitle={videoInfo?.title}
                  videoInfo={videoInfo}
                  showChatTab={summary !== undefined}
                  cachedSuggestedQuestions={suggestedQuestions}
                  {...noteActions}
                  viewerId={userId}
                  onRequestSignIn={handleAuthRequired}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                  onLanguageChange={selectLanguage}
                  availableLanguages={videoInfo?.availableLanguages}
                  currentSourceLanguage={videoInfo?.language}
                  onRequestExport={handleRequestExport}
                  exportButtonState={exportButtonState}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      <AuthModal
        open={authModal !== null}
        onOpenChange={open => { if (!open) setAuthModal(null); }}
        trigger={authModal ?? 'generation-limit'}
        onSuccess={() => { void fetch('/api/check-limit').catch(() => {}); }}
        currentVideoId={videoId}
      />
      <TranscriptExportDialog {...dialog} />
      <TranscriptExportUpsell {...upsell} />
    </div>
  );
}
