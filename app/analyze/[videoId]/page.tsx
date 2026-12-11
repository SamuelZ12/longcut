"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { requestAnalysisIntent, takeAnalysisIntent } from '@/lib/initial-analysis-client';
import { RightColumnTabs, type RightColumnTabsHandle } from "@/components/right-column-tabs";
import { YouTubePlayer, type YouTubePlayerHandle } from "@/components/youtube-player";
import { HighlightsPanel } from "@/components/highlights-panel";
import { ThemeSelector } from "@/components/theme-selector";
import { LoadingContext } from "@/components/loading-context";
import { LoadingTips } from "@/components/loading-tips";
import { VideoSkeleton } from "@/components/video-skeleton";
import Link from "next/link";
import { useParams, useSearchParams, useRouter } from "next/navigation";
import { Topic, TranscriptSegment, VideoInfo, Citation, PlaybackCommand, Note, NoteSource, NoteMetadata, TopicCandidate, TopicGenerationMode, TranslationRequestHandler } from "@/lib/types";
import { normalizeWhitespace } from "@/lib/quote-matcher";
import { hydrateTopicsWithTranscript, normalizeTranscript } from "@/lib/topic-utils";
import { SelectionActionPayload, EXPLAIN_SELECTION_EVENT } from "@/components/selection-actions";
import { fetchNotes, saveNote, deleteNote } from "@/lib/notes-client";
import { EditingNote } from "@/components/notes-panel";
import { useModePreference } from "@/lib/hooks/use-mode-preference";
import { useTranslation } from "@/lib/hooks/use-translation";
import { useSubscription } from "@/lib/hooks/use-subscription";
import { useTranscriptExport } from "@/lib/hooks/use-transcript-export";

// Page state for better UX
type PageState = 'IDLE' | 'ANALYZING_NEW' | 'LOADING_CACHED';
type AuthModalTrigger = 'generation-limit' | 'save-video' | 'manual' | 'save-note';
type CachedHighlightPayload = {
  videoId: string;
  videoDbId?: string | null;
  topics: Topic[];
  themes?: string[];
  topicCandidates?: TopicCandidate[];
};
import { buildVideoSlug, extractVideoId } from "@/lib/utils";
import { getLanguageName } from "@/lib/language-utils";
import { NO_CREDITS_USED_MESSAGE } from "@/lib/no-credits-message";
import { useElapsedTimer } from "@/lib/hooks/use-elapsed-timer";
import { Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { AuthModal } from "@/components/auth-modal";
import { TranscriptExportDialog } from "@/components/transcript-export-dialog";
import { TranscriptExportUpsell } from "@/components/transcript-export-upsell";
import { useAuth } from "@/contexts/auth-context";
import { backgroundOperation, AbortManager, awaitWithSignal, AI_GENERATION_TIMEOUT_MS } from "@/lib/promise-utils";
import { csrfFetch } from "@/lib/csrf-client";
import { toast } from "sonner";
import { hasSpeakerMetadata } from "@/lib/transcript-export";
import { buildSuggestedQuestionFallbacks } from "@/lib/suggested-question-fallback";
import { DependencyUnavailableError, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/dependency-unavailable';
import { ServiceUnavailable } from '@/components/service-unavailable';
import { fetchAnalysisDependency } from '@/lib/analysis-dependency-client';

const GUEST_LIMIT_MESSAGE = "You've used your free preview. Create a free account for 3 videos/month.";
const AUTH_LIMIT_MESSAGE = "You've used all 3 free videos this month. Upgrade to Pro for 100 videos/month.";
const DEFAULT_CLIENT_ERROR = "Something went wrong. Please try again.";

type LimitCheckResponse = {
  canGenerate: boolean;
  isAuthenticated: boolean;
  tier?: 'free' | 'pro' | 'anonymous';
  reason?: string | null;
  requiresTopup?: boolean;
  requiresAuth?: boolean;
  status?: string | null;
  warning?: string | null;
  unlimited?: boolean;
  willConsumeTopup?: boolean;
  resetAt?: string | null;
  usage?: {
    totalRemaining?: number | null;
    counted?: number | null;
    cached?: number | null;
    baseLimit?: number | null;
    baseRemaining?: number | null;
    topupRemaining?: number | null;
  } | null;
};


function normalizeErrorMessage(message: string | undefined, fallback: string = DEFAULT_CLIENT_ERROR): string {
  const trimmed = typeof message === "string" ? message.trim() : "";
  const baseMessage = trimmed.length > 0 ? trimmed : fallback;
  const normalizedSource = `${trimmed} ${baseMessage}`.toLowerCase();

  // Only handle user abort - show actual API errors for transcript issues
  if (normalizedSource.includes("user aborted request")) {
    return "Request cancelled";
  }

  return baseMessage;
}

function buildApiErrorMessage(errorData: unknown, fallback: string): string {
  if (!errorData || typeof errorData !== "object") {
    return normalizeErrorMessage(undefined, fallback);
  }

  const record = errorData as Record<string, unknown>;
  const errorText =
    typeof record.error === "string" && record.error.trim().length > 0
      ? record.error.trim()
      : "";
  const detailsText =
    typeof record.details === "string" && record.details.trim().length > 0
      ? record.details.trim()
      : "";

  const combinedMessage =
    errorText && detailsText
      ? `${errorText}: ${detailsText}`
      : detailsText || errorText || undefined;

  const baseMessage = normalizeErrorMessage(combinedMessage, fallback);

  const creditsMessage =
    typeof record.creditsMessage === "string" && record.creditsMessage.trim().length > 0
      ? record.creditsMessage.trim()
      : record.noCreditsUsed
        ? NO_CREDITS_USED_MESSAGE
        : "";

  if (!creditsMessage) {
    return baseMessage;
  }

  const alreadyIncludes = baseMessage.toLowerCase().includes(creditsMessage.toLowerCase());
  return alreadyIncludes ? baseMessage : `${baseMessage}\n${creditsMessage}`;
}

function parseDurationSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const parsed = Number(raw);
    if (!Number.isNaN(parsed) && Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isFlattenedTranscript(
  transcript: TranscriptSegment[],
  videoInfo?: VideoInfo | null,
): boolean {
  if (!Array.isArray(transcript) || transcript.length === 0) return false;
  // If we already have several segments, it's probably fine
  if (transcript.length > 3) return false;

  const lastSegment = transcript[transcript.length - 1];
  const transcriptDuration = lastSegment
    ? lastSegment.start + (lastSegment.duration || 0)
    : 0;

  const numericDuration = parseDurationSeconds(videoInfo?.duration);
  const referenceDuration =
    numericDuration && numericDuration > 0 ? numericDuration : transcriptDuration;

  const totalWords = transcript.reduce((sum, seg) => {
    const words = typeof seg.text === "string"
      ? seg.text.trim().split(/\s+/).filter(Boolean).length
      : 0;
    return sum + words;
  }, 0);

  // Heuristic: very few segments that each cover nearly the whole video and a lot of text
  return (
    transcript.length <= 2 &&
    referenceDuration > 120 &&
    transcriptDuration >= referenceDuration * 0.9 &&
    totalWords > 150
  );
}

export default function AnalyzePage() {
  const params = useParams<{ videoId: string }>();
  const routeVideoId = Array.isArray(params?.videoId) ? params.videoId[0] : params?.videoId;
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlParam = searchParams?.get('url');
  const cachedParam = searchParams?.get('cached');
  const cachedParamValue = cachedParam?.toLowerCase();
  const isCachedQuery = cachedParamValue === 'true' || cachedParamValue === '1';
  const regenParam = searchParams?.get('regen');
  const forceRegenerate = (regenParam?.toLowerCase() === '1' || regenParam?.toLowerCase() === 'true');
  const authErrorParam = searchParams?.get('auth_error');
  const slugParam = searchParams?.get('slug') ?? null;
  const [pageState, setPageState] = useState<PageState>(() =>
    (routeVideoId || urlParam)
      ? (isCachedQuery ? 'LOADING_CACHED' : 'ANALYZING_NEW')
      : 'IDLE'
  );
  const hasAttemptedLinking = useRef(false);
  const [loadingStage, setLoadingStage] = useState<'fetching' | 'understanding' | null>(null);
  const { mode, isLoading: isModeLoading } = useModePreference();
  const [error, setError] = useState("");
  const [isRateLimitError, setIsRateLimitError] = useState(false);
  const [transcriptFailure, setTranscriptFailure] = useState<{ title: string; resetAt?: string } | null>(null);
  const [videoId, setVideoId] = useState<string | null>(null);
  // Database UUID for the video_analyses row — used to bypass youtube_id lookups
  // when saving notes, which avoids 404 errors if the row wasn't persisted earlier.
  const [videoDbId, setVideoDbId] = useState<string | null>(null);
  const [videoInfo, setVideoInfo] = useState<VideoInfo | null>(null);
  const [videoPreview, setVideoPreview] = useState<string>("");
  const [transcript, setTranscript] = useState<TranscriptSegment[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [baseTopics, setBaseTopics] = useState<Topic[]>([]);
  const [themes, setThemes] = useState<string[]>([]);
  const [selectedTheme, setSelectedTheme] = useState<string | null>(null);
  const [themeTopicsMap, setThemeTopicsMap] = useState<Record<string, Topic[]>>({});
  const [, setThemeCandidateMap] = useState<Record<string, TopicCandidate[]>>({});
  const [usedTopicKeys, setUsedTopicKeys] = useState<Set<string>>(new Set());
  const baseTopicKeySet = useMemo(() => {
    const keys = new Set<string>();
    baseTopics.forEach((topic) => {
      if (topic.quote?.timestamp && topic.quote.text) {
        keys.add(`${topic.quote.timestamp}|${normalizeWhitespace(topic.quote.text)}`);
      }
    });
    return keys;
  }, [baseTopics]);
  const [isLoadingThemeTopics, setIsLoadingThemeTopics] = useState(false);
  const [isGeneratingHighlights, setIsGeneratingHighlights] = useState(false);
  const [highlightGenerationError, setHighlightGenerationError] = useState<string | null>(null);
  const [highlightGenerationStartTime, setHighlightGenerationStartTime] = useState<number | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  const [switchingToLanguage, setSwitchingToLanguage] = useState<string | null>(null);
  const [selectedTopic, setSelectedTopic] = useState<Topic | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [isShareReady, setIsShareReady] = useState(false);

  // Centralized playback control state
  const [playbackCommand, setPlaybackCommand] = useState<PlaybackCommand | null>(null);
  const [transcriptHeight, setTranscriptHeight] = useState<string>("auto");
  const [citationHighlight, setCitationHighlight] = useState<Citation | null>(null);
  const rightColumnTabsRef = useRef<RightColumnTabsHandle>(null);
  const youtubePlayerRef = useRef<YouTubePlayerHandle | null>(null);
  const abortManager = useRef(new AbortManager());
  const activeInitialization = useRef<AbortController | null>(null);
  const paidWorkBlocked = useRef(false);
  const analysisFlow = useRef<{ id: string; videoId: string } | null>(null);
  const [needsAnalysisIntent, setNeedsAnalysisIntent] = useState(false);
  const stopPaidWork = useCallback(() => {
    paidWorkBlocked.current = true;
    abortManager.current.cleanup();
    setError(SERVICE_UNAVAILABLE_MESSAGE);
  }, []);
  const paidFetch = useCallback(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (paidWorkBlocked.current) throw new DependencyUnavailableError('paid-work');
    init?.signal?.throwIfAborted();
    const response = await fetch(input, init);
    if (response.status === 503) {
      stopPaidWork();
      throw new DependencyUnavailableError('paid-work');
    }
    return response;
  }, [stopPaidWork]);
  const initialPaidFetch = useCallback((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (analysisFlow.current) {
      headers.set('x-analysis-flow', analysisFlow.current.id);
      headers.set('x-analysis-video', analysisFlow.current.videoId);
    }
    return paidFetch(input, { ...init, headers });
  }, [paidFetch]);
  const persistAnalysisUpdate = useCallback(async (body: Record<string, unknown>, signal?: AbortSignal) => {
    try {
      signal?.throwIfAborted();
      const response = await awaitWithSignal(csrfFetch.post('/api/update-video-analysis', body, { signal }), signal);
      if (response.status >= 500) throw new DependencyUnavailableError('analysis-update');
      return response;
    } catch (error) {
      if (signal?.aborted) throw error;
      stopPaidWork();
      throw new DependencyUnavailableError('analysis-update');
    }
  }, [stopPaidWork]);
  const cachedHighlightPayloadRef = useRef<CachedHighlightPayload | null>(null);
  const selectedThemeRef = useRef<string | null>(null);
  const seoPathRef = useRef<string | null>(null);
  const nextThemeRequestIdRef = useRef(0);
  const activeThemeRequestIdRef = useRef<number | null>(null);
  const pendingThemeRequestsRef = useRef(new Map<string, number>());

  // Play All state (lifted from YouTubePlayer)
  const [isPlayingAll, setIsPlayingAll] = useState(false);
  const [playAllIndex, setPlayAllIndex] = useState(0);

  // Memoized setters for Play All state
  const memoizedSetPlayAllIndex = useCallback((value: number | ((prev: number) => number)) => {
    setPlayAllIndex(value);
  }, []);

  const memoizedSetIsPlayingAll = useCallback((value: boolean) => {
    setIsPlayingAll(value);
  }, []);

  // Takeaways generation state
  const [takeawaysContent, setTakeawaysContent] = useState<string | null>(null);
  // Set once highlights create the video_analyses row for this run.
  const [savedAnalysisVideoId, setSavedAnalysisVideoId] = useState<string | null>(null);
  const [, setIsGeneratingTakeaways] = useState<boolean>(false);
  const [, setTakeawaysError] = useState<string>("");
  const [showChatTab, setShowChatTab] = useState<boolean>(false);

  // Cached suggested questions
  const [cachedSuggestedQuestions, setCachedSuggestedQuestions] = useState<string[] | null>(null);

  // Use custom hooks for translation
  const {
    selectedLanguage,
    translationCache,
    handleRequestTranslation,
    handleBulkTranslation,
    handleLanguageChange,
  } = useTranslation(paidFetch);

  // Create unified translation handler with videoInfo context
  const translateWithContext: TranslationRequestHandler = useCallback(
    (text: string, cacheKey: string, scenario?, targetLanguage?) => {
      return handleRequestTranslation(text, cacheKey, scenario, videoInfo, targetLanguage);
    },
    [handleRequestTranslation, videoInfo]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (!isShareReady) {
      return;
    }

    const effectiveVideoId = routeVideoId || videoId;
    if (!effectiveVideoId) {
      return;
    }

    const normalizedSlugParam = slugParam?.trim() || null;
    const fallbackTitle = videoInfo?.title || `YouTube Video ${effectiveVideoId}`;
    const derivedSlug = normalizedSlugParam
      ? normalizedSlugParam
      : buildVideoSlug(fallbackTitle, effectiveVideoId);

    if (!derivedSlug) {
      return;
    }

    const targetPath = `/v/${derivedSlug}`;

    if (seoPathRef.current === targetPath || window.location.pathname === targetPath) {
      seoPathRef.current = targetPath;
      return;
    }

    const newUrl = `${targetPath}${window.location.search}`;
    window.history.replaceState(window.history.state, '', newUrl);
    seoPathRef.current = targetPath;
  }, [isShareReady, routeVideoId, videoId, videoInfo?.title, slugParam]);

  // Use custom hook for timer logic
  const highlightGenerationElapsedTime = useElapsedTimer(highlightGenerationStartTime);

  // Auth and generation limit state
  const { user } = useAuth();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalTrigger, setAuthModalTrigger] = useState<AuthModalTrigger>('generation-limit');

  // Store current video data in sessionStorage before auth
  const storeCurrentVideoForAuth = useCallback((id?: string) => {
    const targetVideoId = id ?? videoId;
    if (targetVideoId && !user) {
      try {
        sessionStorage.setItem('pendingVideoId', targetVideoId);
      } catch (error) {
        console.error('Failed to persist pending video ID:', error);
      }
    }
  }, [user, videoId]);

  const handleAuthRequired = useCallback(() => {
    storeCurrentVideoForAuth();
    setAuthModalTrigger('manual');
    setAuthModalOpen(true);
  }, [storeCurrentVideoForAuth]);

  // Use custom hook for subscription
  const {
    subscriptionStatus,
    isCheckingSubscription,
    fetchSubscriptionStatus,
  } = useSubscription({
    user,
    onAuthRequired: handleAuthRequired,
  });

  // Ensure we fetch subscription status early so Pro users aren't blocked
  useEffect(() => {
    if (user && !subscriptionStatus && !isCheckingSubscription) {
      fetchSubscriptionStatus().catch((err) => {
        console.error('Failed to prefetch subscription status:', err);
      });
    }
  }, [user, subscriptionStatus, isCheckingSubscription, fetchSubscriptionStatus]);

  // Translation is available to all authenticated users (Free + Pro)

  const hasSpeakerData = useMemo(() => hasSpeakerMetadata(transcript), [transcript]);

  // Use custom hook for transcript export
  const {
    isExportDialogOpen,
    exportFormat,
    exportMode,
    targetLanguage,
    includeTimestamps,
    includeSpeakers,
    exportErrorMessage,
    exportDisableMessage,
    isExportingTranscript,
    showExportUpsell,
    exportButtonState,
    translationProgress,
    setExportFormat,
    setExportMode,
    setTargetLanguage,
    setIncludeTimestamps,
    setIncludeSpeakers,
    setShowExportUpsell,
    handleExportDialogOpenChange,
    handleRequestExport,
    handleConfirmExport,
    handleUpgradeClick,
  } = useTranscriptExport({
    videoId,
    transcript,
    topics,
    videoInfo,
    user,
    hasSpeakerData,
    subscriptionStatus,
    isCheckingSubscription,
    fetchSubscriptionStatus,
    onAuthRequired: handleAuthRequired,
    onRequestTranslation: translateWithContext,
    onBulkTranslation: handleBulkTranslation,
    translationCache: translationCache,
  });

  const hasRedirectedForLimit = useRef(false);

  // Centralized playback request functions
  const requestSeek = useCallback((time: number) => {
    if (youtubePlayerRef.current?.seekTo(time)) {
      return;
    }

    setPlaybackCommand({ type: 'SEEK', time });
  }, []);

  const requestPlayTopic = useCallback((topic: Topic) => {
    setPlaybackCommand({ type: 'PLAY_TOPIC', topic, autoPlay: true });
  }, []);

  const requestPlayAll = useCallback(() => {
    if (topics.length === 0) return;
    // Set Play All state first
    setIsPlayingAll(true);
    setPlayAllIndex(0);
    setPlaybackCommand({ type: 'PLAY_ALL', autoPlay: true });
  }, [topics]);

  const clearPlaybackCommand = useCallback(() => {
    setPlaybackCommand(null);
  }, []);

  const promptSignInForNotes = useCallback(() => {
    if (user) return;
    storeCurrentVideoForAuth();
    setAuthModalTrigger('save-note');
    setAuthModalOpen(true);
  }, [storeCurrentVideoForAuth, user, setAuthModalTrigger]);

  const redirectToAuthForLimit = useCallback(
    (message?: string, pendingVideoId?: string) => {
      if (hasRedirectedForLimit.current) {
        return;
      }

      hasRedirectedForLimit.current = true;

      const trimmedMessage = typeof message === "string" && message.trim().length > 0
        ? message.trim()
        : GUEST_LIMIT_MESSAGE;

      const targetVideoId = pendingVideoId ?? videoId ?? routeVideoId ?? null;
      if (targetVideoId) {
        storeCurrentVideoForAuth(targetVideoId);
      }

      if (trimmedMessage) {
        try {
          sessionStorage.setItem('limitRedirectMessage', trimmedMessage);
        } catch (error) {
          console.error('Failed to persist limit redirect message:', error);
        }
      }

      router.push('/?auth=limit');
    },
    [routeVideoId, router, storeCurrentVideoForAuth, videoId]
  );

  // Check for pending video linking after auth
  const checkPendingVideoLink = useCallback(async (retryCount = 0) => {
    // Check both sessionStorage and current videoId state
    const pendingVideoId = sessionStorage.getItem('pendingVideoId');
    const currentVideoId = videoId;
    const videoToLink = pendingVideoId || currentVideoId;

    console.log('Checking for video to link:', {
      pendingVideoId,
      currentVideoId,
      user: user?.email,
      retryCount
    });

    if (videoToLink && user) {
      console.log('Found video to link:', videoToLink);

      // First, check if the video exists in the database
      try {
        // Construct YouTube URL from videoId for the cache check
        const checkUrl = `https://www.youtube.com/watch?v=${videoToLink}`;
        const checkResponse = await fetch('/api/check-video-cache', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: checkUrl })
        });

        if (!checkResponse.ok || !(await checkResponse.json()).cached) {
          // Video doesn't exist yet, don't try to link
          console.log('Video not yet in database, skipping link');
          return;
        }
      } catch (error) {
        console.error('Error checking video cache:', error);
        return;
      }

      try {
        const response = await fetch('/api/link-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoId: videoToLink })
        });

        if (response.ok) {
          const data = await response.json();
          console.log('Link video response:', data);
          // Only show toast for newly linked videos, not already linked ones
          if (!data.alreadyLinked) {
            toast.success('Video saved to your library!');
          }
          sessionStorage.removeItem('pendingVideoId');
        } else if (response.status === 404 && retryCount < 3) {
          // Retry with exponential backoff if video not found
          console.log(`Video not found, retrying in ${1000 * (retryCount + 1)}ms...`);
          setTimeout(() => {
            checkPendingVideoLink(retryCount + 1);
          }, 1000 * (retryCount + 1));
        } else if (response.status === 503 && retryCount < 2) {
          // User profile not ready yet, retry after a short delay
          console.log(`Profile not ready, retrying in ${2000 * (retryCount + 1)}ms...`);
          setTimeout(() => {
            checkPendingVideoLink(retryCount + 1);
          }, 2000 * (retryCount + 1));
        } else {
          const errorText = await response.text().catch(() => 'Unknown error');
          console.error('Failed to link video:', response.status, errorText);
          // Don't remove pendingVideoId on error, so it can be retried later
        }
      } catch (error) {
        console.error('Error linking video:', error);
      }
    }
  }, [videoId, user]);

  const checkRateLimit = useCallback(async (): Promise<LimitCheckResponse | null> => {
    try {
      const response = await fetch('/api/check-limit');
      const data: LimitCheckResponse = await response.json();

      return data;
    } catch (error) {
      console.error('Error checking rate limit:', error);
      return null;
    }
  }, []);

  // Check rate limit status on mount
  useEffect(() => {
    checkRateLimit();
  }, [checkRateLimit]);

  // Handle pending video linking when user logs in and videoId is available
  useEffect(() => {
    if (user && !hasAttemptedLinking.current && (videoId || sessionStorage.getItem('pendingVideoId'))) {
      hasAttemptedLinking.current = true;
      // Delay the link attempt to ensure authentication is fully propagated
      setTimeout(() => {
        checkPendingVideoLink();
      }, 1500);
    }
  }, [user, videoId, checkPendingVideoLink]);

  // Cleanup AbortManager on component unmount
  useEffect(() => {
    const currentAbortManager = abortManager.current;
    return () => {
      // Abort all pending requests when component unmounts
      activeInitialization.current = null;
      currentAbortManager.cleanup();
    };
  }, []);

  const lastInitializedKey = useRef<string | null>(null);
  const normalizedUrl = urlParam ?? (routeVideoId ? `https://www.youtube.com/watch?v=${routeVideoId}` : "");

  // Clear auth errors from URL after notifying the user
  useEffect(() => {
    if (!authErrorParam || !routeVideoId) return;

    toast.error(`Authentication failed: ${decodeURIComponent(authErrorParam)}`);

    const params = new URLSearchParams(searchParams.toString());
    params.delete('auth_error');

    const queryString = params.toString();
    router.replace(
      `/analyze/${routeVideoId}${queryString ? `?${queryString}` : ''}`,
      { scroll: false }
    );
  }, [authErrorParam, router, routeVideoId, searchParams]);

  const processVideo = useCallback(async (
    url: string,
    selectedMode: TopicGenerationMode,
    preferredLanguage?: string,
    intentional = false
  ) => {
    abortManager.current.cleanup();
    // One deadline covers lookup, admission, acquisition, and parsing. Background AI
    // receives its own deadline only after initialization finishes successfully.
    const processController = abortManager.current.createController('process-video', 60000,
      new DOMException('Analysis initialization timed out. Please try again.', 'TimeoutError'));
    activeInitialization.current = processController;
    try {
      const extractedVideoId = extractVideoId(url);
      if (!extractedVideoId) {
        throw new Error("Invalid YouTube URL");
      }

      const submittedFlow = takeAnalysisIntent(extractedVideoId);
      const hasIntent = intentional || Boolean(submittedFlow);
      analysisFlow.current = submittedFlow ? { id: submittedFlow, videoId: extractedVideoId } : null;
      setNeedsAnalysisIntent(false);
      const ensureIntent = async () => {
        processController.signal.throwIfAborted();
        if (!analysisFlow.current) analysisFlow.current = { id: await requestAnalysisIntent(extractedVideoId, processController.signal), videoId: extractedVideoId };
      };

      paidWorkBlocked.current = false;
      handleLanguageChange(null);
      pendingThemeRequestsRef.current.clear();
      activeThemeRequestIdRef.current = null;
      nextThemeRequestIdRef.current = 0;
      selectedThemeRef.current = null;

      setError("");
      setTranscriptFailure(null);
      setIsRateLimitError(false);
      setTopics([]);
      setBaseTopics([]);
      cachedHighlightPayloadRef.current = null;
      setTranscript([]);
      setThemes([]);
      setSelectedTheme(null);
      setThemeTopicsMap({});
      setThemeCandidateMap({});
      setUsedTopicKeys(new Set());
      setThemeError(null);
      setIsLoadingThemeTopics(false);
      setIsGeneratingHighlights(false);
      setHighlightGenerationError(null);
      setSelectedTopic(null);
      setCurrentTime(0);
      setVideoDuration(0);
      setCitationHighlight(null);
      setVideoInfo(null);
      setVideoDbId(null);
      setVideoPreview("");
      setPlaybackCommand(null);
      setIsPlayingAll(false);
      setPlayAllIndex(0);
      setIsShareReady(false);

      // Reset takeaways-related states
      setTakeawaysContent(null);
      setSavedAnalysisVideoId(null);
      setTakeawaysError("");
      setShowChatTab(false);

      // Reset cached suggested questions
      // Static suggestions avoid paid background work merely to open cached content.
      setCachedSuggestedQuestions(buildSuggestedQuestionFallbacks(3));

      // Store video ID immediately for potential post-auth linking
      storeCurrentVideoForAuth(extractedVideoId);

      // Only set videoId if it's different to prevent unnecessary re-renders
      if (videoId !== extractedVideoId) {
        setVideoId(extractedVideoId);
      }

      // Check cache first before fetching transcript/metadata unless forced regeneration
      // Skip cache when a specific non-English language is requested (user wants a different native transcript)
      const shouldSkipCacheForLanguage = preferredLanguage && preferredLanguage !== 'en';
      
      if (!forceRegenerate && !shouldSkipCacheForLanguage) {
        const cacheResponse = await fetchAnalysisDependency("/api/check-video-cache", {
          method: "POST",
          signal: processController.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url })
        });

        if (!cacheResponse.ok) throw new Error(SERVICE_UNAVAILABLE_MESSAGE);

        if (cacheResponse.ok) {
          const cacheData = await cacheResponse.json().catch(() => { throw new Error(SERVICE_UNAVAILABLE_MESSAGE); });
          processController.signal.throwIfAborted();
          if (!cacheData || !['found', 'absent'].includes(cacheData.status) ||
              cacheData.cached !== (cacheData.status === 'found')) {
            throw new Error(SERVICE_UNAVAILABLE_MESSAGE);
          }

          if (cacheData.cached) {
            // Capture database UUID for notes saving
            if (cacheData.videoDbId) {
              setVideoDbId(cacheData.videoDbId);
            }

            const sanitizedTranscript = normalizeTranscript(cacheData.transcript);
            const flattenedTranscript = isFlattenedTranscript(sanitizedTranscript, cacheData.videoInfo);

            if (!flattenedTranscript) {
              // For cached videos, we're already in LOADING_CACHED state if isCached was true
              // Otherwise, set it now
              setPageState('LOADING_CACHED');

              // Load all cached data
              setTranscript(sanitizedTranscript);
              cachedHighlightPayloadRef.current =
                Array.isArray(cacheData.topics) && cacheData.topics.length > 0
                  ? {
                    videoId: extractedVideoId,
                    videoDbId: cacheData.videoDbId ?? null,
                    topics: cacheData.topics,
                    themes: Array.isArray(cacheData.themes) ? cacheData.themes : undefined,
                    topicCandidates: Array.isArray(cacheData.topicCandidates) ? cacheData.topicCandidates : undefined,
                  }
                  : null;

              const cachedVideoInfo = cacheData.videoInfo ?? null;
              if (cachedVideoInfo) {
                setVideoInfo(cachedVideoInfo);
                const rawDuration = (cachedVideoInfo as { duration?: number | string | null }).duration;
                const numericDuration =
                  typeof rawDuration === "number"
                    ? rawDuration
                    : typeof rawDuration === "string"
                      ? Number(rawDuration)
                      : null;
                if (numericDuration && !Number.isNaN(numericDuration) && numericDuration > 0) {
                  setVideoDuration(numericDuration);
                }
              } else {
                setVideoInfo(null);
              }

              // Set cached takeaways and questions
              if (cacheData.summary) {
                setTakeawaysContent(cacheData.summary);
                setShowChatTab(true);
                setIsGeneratingTakeaways(false);
              }
              if (cacheData.suggestedQuestions) {
                setCachedSuggestedQuestions(cacheData.suggestedQuestions);
              }

              // Store video ID for potential post-auth linking (for cached videos)
              storeCurrentVideoForAuth(extractedVideoId);

              setIsShareReady(true);

              // Missing cached content is generated only by an explicit action.
              if (!cacheData.summary) {
                if (!hasIntent) {
                  setNeedsAnalysisIntent(true);
                  return;
                }
                await ensureIntent();
                const eligibility = await fetchAnalysisDependency('/api/check-limit', { signal: processController.signal });
                if (!eligibility.ok) throw new Error(SERVICE_UNAVAILABLE_MESSAGE);
                const decision = await eligibility.json();
                processController.signal.throwIfAborted();
                if (!decision.canGenerate) {
                  setTakeawaysError('Summary is not available. Sign in or check your analysis allowance to generate it.');
                  return;
                }
                setShowChatTab(true);
                setIsGeneratingTakeaways(true);
                const summaryController = abortManager.current.createController('cached-summary', AI_GENERATION_TIMEOUT_MS);

                backgroundOperation(
                  'generate-cached-takeaways',
                  async () => {
                    const summaryRes = await initialPaidFetch("/api/generate-summary", {
                      method: "POST",
                      signal: summaryController.signal,
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        transcript: sanitizedTranscript,
                        videoInfo: cacheData.videoInfo,
                        videoId: extractedVideoId,
                        targetLanguage: cacheData.videoInfo?.language
                      }),
                    });

                    if (!summaryRes.ok) {
                      const errorData = await summaryRes.json().catch(() => ({ error: "Unknown error" }));
                      const message = buildApiErrorMessage(errorData, "Failed to generate takeaways");
                      setTakeawaysError(message);
                      return null;
                    }

                    const { summaryContent: generatedTakeaways } = await summaryRes.json();
                    summaryController.signal.throwIfAborted();
                    setTakeawaysContent(generatedTakeaways);

                    // Update the video analysis with the takeaways (requires auth + ownership)
                    await backgroundOperation(
                      'update-cached-takeaways',
                      async () => {
                        const res = await persistAnalysisUpdate({
                          videoId: extractedVideoId,
                          summary: generatedTakeaways
                        });
                        if (res.status === 503) stopPaidWork();
                        // 401/403 is expected for anonymous users or non-owners
                        if (!res.ok && res.status !== 401 && res.status !== 403) {
                          throw new Error('Failed to update takeaways');
                        }
                      }
                    );
                    return generatedTakeaways;
                  },
                  (error) => {
                    setTakeawaysError(error.message || "Failed to generate takeaways. Please try again.");
                  }
                ).finally(() => {
                  if (abortManager.current.getSignal('cached-summary') === summaryController.signal) abortManager.current.cleanup('cached-summary');
                  setIsGeneratingTakeaways(false);
                });
              }

              return; // Exit early - no need to fetch anything else
            } else {
              console.warn("Cached transcript looks flattened; re-running full analysis.");
            }
          }
        }
      }

      if (!hasIntent) {
        setNeedsAnalysisIntent(true);
        return;
      }
      await ensureIntent();
      const eligibility = await fetchAnalysisDependency('/api/check-limit', { signal: processController.signal });
      if (!eligibility.ok) throw new Error(SERVICE_UNAVAILABLE_MESSAGE);
      const decision = await eligibility.json();
      processController.signal.throwIfAborted();
      if (!decision.canGenerate) {
        throw new Error(decision.requiresAuth ? GUEST_LIMIT_MESSAGE : AUTH_LIMIT_MESSAGE);
      }

      setPageState('ANALYZING_NEW');
      setLoadingStage('fetching');

      // Fetch transcript and video info in parallel
      const transcriptPromise = initialPaidFetch("/api/transcript", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, lang: preferredLanguage }),
        signal: processController.signal,
      }).catch(err => {
        if (paidWorkBlocked.current) throw new Error(SERVICE_UNAVAILABLE_MESSAGE);
        if (err.name === 'AbortError') {
          throw new Error("Transcript request timed out. Please try again.");
        }
        throw new Error("Network error: Unable to fetch transcript. Please ensure the server is running.");
      });

      const videoInfoPromise = fetch("/api/video-info", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
        signal: processController.signal,
      }).catch(err => {
        if (err.name === 'AbortError') {
          console.error("Video info request timed out");
          return null;
        }
        console.error("Failed to fetch video info:", err);
        return null;
      });

      // Wait for both requests to complete
      const [transcriptRes, videoInfoRes] = await Promise.all([
        transcriptPromise,
        videoInfoPromise
      ]);
      processController.signal.throwIfAborted();

      // Process transcript response (required)
      if (!transcriptRes || !transcriptRes.ok) {
        const errorData = transcriptRes ? await transcriptRes.json().catch(() => ({ error: "Unknown error" })) : { error: "Failed to fetch transcript" };
        const titles: Record<string, string> = {
          TRANSCRIPT_SPEND_THROTTLED: 'Fresh transcript requests paused',
          TRANSCRIPT_ELIGIBILITY_REQUIRED: errorData.requiresAuth ? 'Sign in to continue' : 'Video allowance required',
          TRANSCRIPT_UNAVAILABLE: 'Captions unavailable',
          TRANSCRIPT_DEPENDENCY_FAILURE: 'Transcript service unavailable',
          TRANSCRIPT_UNKNOWN_UPSTREAM_ACCEPTANCE: 'Transcript request not confirmed',
        };
        if (titles[errorData.code]) setTranscriptFailure({ title: titles[errorData.code],
          resetAt: typeof errorData.resetAt === 'string' && Number.isFinite(Date.parse(errorData.resetAt)) ? errorData.resetAt : undefined });
        const message = buildApiErrorMessage(errorData, "Failed to fetch transcript");
        throw new Error(message);
      }

      let fetchedTranscript;
      let language: string | undefined;
      let availableLanguages: string[] | undefined;
      let transcriptDuration: number | undefined;
      let transcriptIsPartial: boolean | undefined;
      try {
        const data = await transcriptRes.json();
        processController.signal.throwIfAborted();
        fetchedTranscript = data.transcript;
        language = data.language;
        availableLanguages = data.availableLanguages;
        transcriptDuration = data.transcriptDuration;
        transcriptIsPartial = data.isPartial;

        // Log transcript metadata for debugging
        if (transcriptDuration !== undefined) {
          console.log('[Transcript] Metadata:', {
            transcriptDuration,
            segmentCount: data.segmentCount,
            rawSegmentCount: data.rawSegmentCount,
            isPartial: transcriptIsPartial,
            coverageRatio: data.coverageRatio
          });
        }
      } catch (jsonError) {
        if (jsonError instanceof Error && jsonError.name === 'AbortError') {
          throw new Error("Transcript processing timed out. The video may be too long. Please try again.");
        }
        throw new Error("Failed to process transcript data. Please try again.");
      }

      const normalizedTranscriptData = normalizeTranscript(fetchedTranscript);
      setTranscript(normalizedTranscriptData);

      // Process video info response (optional)
      let fetchedVideoInfo: VideoInfo | null = null;
      if (videoInfoRes && videoInfoRes.ok) {
        try {
          const videoInfoData = await videoInfoRes.json();
          processController.signal.throwIfAborted();
          if (videoInfoData && !videoInfoData.error) {
            fetchedVideoInfo = {
              ...videoInfoData,
              language,
              availableLanguages,
            };
            setVideoInfo(fetchedVideoInfo);
            const rawDuration = videoInfoData?.duration;
            const numericDuration =
              typeof rawDuration === "number"
                ? rawDuration
                : typeof rawDuration === "string"
                  ? Number(rawDuration)
                  : null;
            if (numericDuration && !Number.isNaN(numericDuration) && numericDuration > 0) {
              setVideoDuration(numericDuration);
            }
          }
        } catch (error) {
          console.error("Failed to parse video info:", error);
        }
      }
      // If we didn't get video info from the separate endpoint, try to use what we have, but update the languages
      if (!fetchedVideoInfo) {
        setVideoInfo(prev => prev ? { ...prev, language, availableLanguages } : null);
      }

      // Check if transcript seems incomplete compared to video duration
      if (transcriptDuration !== undefined && fetchedVideoInfo?.duration) {
        const videoDuration = fetchedVideoInfo.duration;
        const coverageRatio = transcriptDuration / videoDuration;
        if (coverageRatio < 0.5) {
          console.warn('[Transcript] WARNING: Transcript may be incomplete!', {
            transcriptDuration: `${Math.round(transcriptDuration)}s (${Math.round(transcriptDuration / 60)}min)`,
            videoDuration: `${videoDuration}s (${Math.round(videoDuration / 60)}min)`,
            coverageRatio: `${Math.round(coverageRatio * 100)}%`,
            message: 'The transcript covers less than 50% of the video duration. This may indicate an issue with caption availability.'
          });
        }
      }

      // Parsing also awaits I/O: never revive cancelled initialization with new controllers.
      processController.signal.throwIfAborted();
      // Move to understanding stage
      setLoadingStage('understanding');

      // Generate quick preview (non-blocking)
      const previewController = abortManager.current.createController('preview', 30000);
      initialPaidFetch("/api/quick-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: previewController.signal,
        body: JSON.stringify({
          transcript: normalizedTranscriptData,
          videoTitle: fetchedVideoInfo?.title,
          videoDescription: fetchedVideoInfo?.description,
          channelName: fetchedVideoInfo?.author,
          tags: fetchedVideoInfo?.tags,
          language: fetchedVideoInfo?.language
        }),
      })
        .then(res => {
          if (!res.ok) {
            console.error('Quick preview generation failed:', res.status);
            return null;
          }
          return res.json();
        })
        .then(data => {
          if (data && data.preview) {
            console.log('Quick preview generated:', data.preview);
            setVideoPreview(data.preview);
          }
        })
        .catch((error) => {
          console.error('Error generating quick preview:', error);
        }).finally(() => abortManager.current.cleanup('preview'));

      // Generate takeaways in the background. Highlight reels are intentionally
      // deferred until the user clicks the generate button.
      const takeawaysController = abortManager.current.createController('takeaways', AI_GENERATION_TIMEOUT_MS);

      // Show takeaways tab and loading state immediately (optimistic UI)
      setShowChatTab(true);
      setIsGeneratingTakeaways(true);
      backgroundOperation(
        'generate-takeaways',
        async () => {
          const summaryRes = await initialPaidFetch("/api/generate-summary", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              transcript: normalizedTranscriptData,
              videoInfo: fetchedVideoInfo,
              videoId: extractedVideoId,
              targetLanguage: fetchedVideoInfo?.language
            }),
            signal: takeawaysController.signal,
          });

          if (!summaryRes.ok) {
            const errorData = await summaryRes.json().catch(() => ({ error: "Unknown error" }));
            setTakeawaysError(buildApiErrorMessage(errorData, "Failed to generate takeaways. Please try again."));
            return null;
          }

          const summaryData = await summaryRes.json();
          const generatedTakeaways = summaryData.summaryContent;
          setTakeawaysContent(generatedTakeaways);

          await backgroundOperation(
            'update-takeaways',
            async () => {
              const updateRes = await persistAnalysisUpdate({
                videoId: extractedVideoId,
                summary: generatedTakeaways
              });
              if (updateRes.status === 503) stopPaidWork();

              if (!updateRes.ok && updateRes.status !== 404 && updateRes.status !== 401 && updateRes.status !== 403) {
                throw new Error('Failed to update takeaways');
              }
            }
          );

          return generatedTakeaways;
        },
        (error) => {
          const isAbortError =
            typeof error === "object" &&
            error !== null &&
            "name" in error &&
            (error as { name?: string }).name === "AbortError";

          if (!isAbortError) {
            setTakeawaysError(error.message || "Failed to generate takeaways. Please try again.");
          }
        }
      ).finally(() => {
        abortManager.current.cleanup('takeaways');
        setIsGeneratingTakeaways(false);
      });

    } catch (err) {
      if (activeInitialization.current !== processController) return;
      if (processController.signal.aborted && processController.signal.reason?.name !== 'TimeoutError') return;
      setError(
        normalizeErrorMessage(
          processController.signal.reason?.name === 'TimeoutError'
            ? processController.signal.reason.message
            : err instanceof Error ? err.message : undefined,
          "An error occurred"
        )
      );
    } finally {
      if (abortManager.current.getSignal('process-video') === processController.signal) abortManager.current.cleanup('process-video');
      if (activeInitialization.current === processController) {
        activeInitialization.current = null;
        setPageState('IDLE');
        setLoadingStage(null);
        setSwitchingToLanguage(null);
      }
    }
  }, [
    storeCurrentVideoForAuth,
    videoId,
    forceRegenerate,
    initialPaidFetch,
    stopPaidWork,
    persistAnalysisUpdate,
    handleLanguageChange
  ]);

  useEffect(() => {
    if (!routeVideoId || isModeLoading) return;

    const key = `${routeVideoId}|${urlParam ?? ''}|${cachedParam ?? ''}|${mode}`;
    if (lastInitializedKey.current === key) return;

    lastInitializedKey.current = key;

    // Store video ID for potential post-auth linking before loading
    if (!user) {
      sessionStorage.setItem('pendingVideoId', routeVideoId);
      console.log('Stored route video ID for potential post-auth linking:', routeVideoId);
    }

    processVideo(normalizedUrl, mode);
  }, [routeVideoId, urlParam, cachedParam, user, normalizedUrl, isModeLoading, mode, processVideo]);

  const handleCitationClick = (citation: Citation) => {
    // Reset Play All mode when clicking a citation
    setIsPlayingAll(false);
    setPlayAllIndex(0);

    setSelectedTopic(null);
    setCitationHighlight(citation);

    const videoContainer = document.getElementById("video-container");
    if (videoContainer) {
      videoContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Request seek through centralized command system
    requestSeek(citation.start);
  };

  const handleTimestampClick = (seconds: number, _endSeconds?: number, isCitation: boolean = false, _citationText?: string, isWithinHighlightReel: boolean = false, isWithinCitationHighlight: boolean = false) => {
    // Reset Play All mode when clicking any timestamp
    setIsPlayingAll(false);
    setPlayAllIndex(0);

    // Handle topic selection clearing:
    // Clear topic if it's a new citation click from AI chat OR
    // if clicking outside the current highlight reel (and not within a citation)
    if (isCitation || (!isWithinHighlightReel && !isWithinCitationHighlight)) {
      setSelectedTopic(null);
    }

    // Clear citation highlight for non-citation clicks
    if (!isCitation) {
      setCitationHighlight(null);
    }

    // Scroll to video player
    const videoContainer = document.getElementById("video-container");
    if (videoContainer) {
      videoContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    // Request seek through centralized command system
    requestSeek(seconds);
  };

  const handleTimeUpdate = useCallback((seconds: number) => {
    setCurrentTime(seconds);
  }, []);

  const handleTopicSelect = useCallback((topic: Topic | null, fromPlayAll: boolean = false) => {
    // Reset Play All mode only when manually selecting a topic (not from Play All)
    if (!fromPlayAll && isPlayingAll) {
      setIsPlayingAll(false);
      setPlayAllIndex(0);
    }

    // Clear citation highlight when selecting a topic
    setCitationHighlight(null);
    setSelectedTopic(topic);

    // Request to play the topic through centralized command system
    if (topic && !fromPlayAll) {
      requestPlayTopic(topic);
    }
  }, [isPlayingAll, requestPlayTopic]);

  const handleTogglePlayAll = useCallback(() => {
    if (isPlayingAll) {
      // Stop playing all
      setIsPlayingAll(false);
      setPlayAllIndex(0);
      setPlaybackCommand({ type: 'PAUSE' });
    } else {
      // Clear any existing selection to start fresh
      setSelectedTopic(null);
      // Request to play all topics through centralized command system
      requestPlayAll();
    }
  }, [isPlayingAll, requestPlayAll]);

  const applyHighlightResponse = useCallback((
    topicsData: any,
    sourceTranscript: TranscriptSegment[]
  ): Topic[] => {
    const rawTopics = Array.isArray(topicsData.topics) ? topicsData.topics : [];
    const generatedTopics: Topic[] = hydrateTopicsWithTranscript(rawTopics, sourceTranscript);
    const generatedThemes: string[] = Array.isArray(topicsData.themes) ? topicsData.themes : [];
    const rawCandidates: TopicCandidate[] = Array.isArray(topicsData.topicCandidates) ? topicsData.topicCandidates : [];
    const generatedCandidates: TopicCandidate[] = rawCandidates.map(candidate => ({
      ...candidate,
      key: `${candidate.quote.timestamp}|${normalizeWhitespace(candidate.quote.text)}`
    }));

    if (topicsData.videoDbId) {
      setVideoDbId(topicsData.videoDbId);
    }

    setTopics(generatedTopics);
    setBaseTopics(generatedTopics);

    const initialKeys = new Set<string>();
    generatedTopics.forEach(topic => {
      if (topic.quote?.timestamp && topic.quote.text) {
        initialKeys.add(`${topic.quote.timestamp}|${normalizeWhitespace(topic.quote.text)}`);
      }
    });
    setUsedTopicKeys(initialKeys);
    setThemeCandidateMap(prev => ({
      ...prev,
      __default: generatedCandidates
    }));
    setSelectedTopic(null);
    setThemes(generatedThemes);

    return generatedTopics;
  }, []);

  const generateSuggestedQuestionsForTopics = useCallback(async (
    generatedTopics: Topic[],
    sourceTranscript: TranscriptSegment[],
    sourceVideoInfo: VideoInfo | null
  ) => {
    if (!videoId) return;
    const requestKey = 'suggested-questions';
    const { signal } = abortManager.current.createController(requestKey, 60000);

    await backgroundOperation(
      'generate-questions',
      async () => {
        const res = await awaitWithSignal(initialPaidFetch("/api/suggested-questions", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            transcript: sourceTranscript,
            topics: generatedTopics,
            videoTitle: sourceVideoInfo?.title,
            language: sourceVideoInfo?.language
          }),
        }), signal);
        signal.throwIfAborted();

        const applyCachedQuestions = (questions: string[]) => {
          if (questions.length === 0) {
            return questions;
          }
          setCachedSuggestedQuestions(prev => {
            if (prev && prev.length > 0) {
              return prev;
            }
            return questions;
          });
          return questions;
        };

        if (!res.ok) {
          console.error("Failed to generate suggested questions:", res.status, res.statusText);
          return applyCachedQuestions(buildSuggestedQuestionFallbacks(3));
        }

        let parsed: unknown;
        try {
          parsed = await awaitWithSignal(res.json(), signal);
        } catch (error) {
          signal.throwIfAborted();
          console.error("Failed to parse suggested questions payload:", error);
          return applyCachedQuestions(buildSuggestedQuestionFallbacks(3));
        }
        signal.throwIfAborted();

        const questions = Array.isArray((parsed as any)?.questions)
          ? (parsed as any).questions
            .filter((item: unknown): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item: string) => item.trim())
          : [];

        const normalizedQuestions = questions.length > 0
          ? questions.slice(0, 3)
          : buildSuggestedQuestionFallbacks(3);

        applyCachedQuestions(normalizedQuestions);

        const persistenceKey = 'persist-suggested-questions';
        const persistence = abortManager.current.createController(persistenceKey, 10000);
        void backgroundOperation(
          'update-questions',
          async () => {
            const updateRes = await persistAnalysisUpdate({
              videoId,
              suggestedQuestions: normalizedQuestions
            }, persistence.signal);
            if (updateRes.status === 503) stopPaidWork();

            if (!updateRes.ok && updateRes.status !== 404 && updateRes.status !== 401 && updateRes.status !== 403) {
              throw new Error('Failed to update suggested questions');
            }
          }
        ).finally(() => {
          if (abortManager.current.getSignal(persistenceKey) === persistence.signal) abortManager.current.cleanup(persistenceKey);
        });

        return normalizedQuestions;
      },
      (error) => {
        console.error("Failed to generate suggested questions:", error);
      }
    ).finally(() => {
      if (abortManager.current.getSignal(requestKey) === signal) abortManager.current.cleanup(requestKey);
    });
  }, [videoId, initialPaidFetch, stopPaidWork, persistAnalysisUpdate]);

  const confirmShareReady = useCallback((url: string) => {
    backgroundOperation(
      'confirm-share-ready',
      async () => {
        if (!url) return false;

        const cacheCheck = await fetch("/api/check-video-cache", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url })
        });

        if (!cacheCheck.ok) {
          return false;
        }

        const cacheData = await cacheCheck.json();
        if (cacheData?.cached) {
          setIsShareReady(true);
          return true;
        }

        return false;
      },
      (error) => {
        console.error("Failed to confirm cached analysis for sharing:", error);
      }
    );
  }, []);

  const handleGenerateHighlights = useCallback(async () => {
    if (!videoId || transcript.length === 0 || isGeneratingHighlights) {
      return;
    }

    const cachedHighlightPayload = cachedHighlightPayloadRef.current;
    if (
      !forceRegenerate &&
      cachedHighlightPayload?.videoId === videoId &&
      Array.isArray(cachedHighlightPayload.topics) &&
      cachedHighlightPayload.topics.length > 0
    ) {
      setHighlightGenerationError(null);
      setIsRateLimitError(false);
      applyHighlightResponse(cachedHighlightPayload, transcript);
      cachedHighlightPayloadRef.current = null;
      return;
    }

    const requestKey = 'highlights';
    const controller = abortManager.current.createController(requestKey, AI_GENERATION_TIMEOUT_MS);
    setHighlightGenerationError(null);
    setHighlightGenerationStartTime(Date.now());
    setIsGeneratingHighlights(true);
    setIsRateLimitError(false);

    try {
      const reusedFlow = analysisFlow.current?.videoId === videoId;
      if (!analysisFlow.current || analysisFlow.current.videoId !== videoId) {
        analysisFlow.current = { id: await requestAnalysisIntent(videoId, controller.signal), videoId };
      }
      controller.signal.throwIfAborted();
      // Independent optional work; server seals admission at highlight completion
      // and drains already claimed operations before closing the capability.
      void generateSuggestedQuestionsForTopics([], transcript, videoInfo);
      const generateHighlights = () => initialPaidFetch("/api/video-analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          videoInfo,
          transcript,
          includeCandidatePool: true,
          mode,
          forceRegenerate
        }),
        signal: controller.signal,
      });
      let response = await generateHighlights();
      if (reusedFlow && response.status === 409) {
        const denial = await response.clone().json().catch(() => null);
        if (denial?.code === 'ANALYSIS_INTENT_REQUIRED') {
          // A delayed deliberate click may carry an expired capability. Renew once
          // only after server denial, never on mount or on a spend-budget denial.
          controller.signal.throwIfAborted();
          analysisFlow.current = { id: await requestAnalysisIntent(videoId, controller.signal), videoId };
          controller.signal.throwIfAborted();
          response = await generateHighlights();
        }
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({ error: "Unknown error" }));
        const requiresAuth = Boolean((errorData as any)?.requiresAuth);
        const authMessage =
          typeof (errorData as any)?.message === "string"
            ? (errorData as any).message
            : undefined;

        if (requiresAuth || response.status === 401 || response.status === 403) {
          redirectToAuthForLimit(authMessage, videoId);
          return;
        }

        if (response.status === 429) {
          setIsRateLimitError(true);
          checkRateLimit();
        }

        throw new Error(buildApiErrorMessage(errorData, "Failed to generate highlight reels"));
      }

      const topicsData = await response.json();
      applyHighlightResponse(topicsData, transcript);
      setSavedAnalysisVideoId(videoId);
      checkRateLimit();
      confirmShareReady(normalizedUrl);
    } catch (error) {
      const isAbortError =
        typeof error === "object" &&
        error !== null &&
        "name" in error &&
        (error as { name?: string }).name === "AbortError";

      if (!isAbortError) {
        setHighlightGenerationError(
          normalizeErrorMessage(
            error instanceof Error ? error.message : undefined,
            "Failed to generate highlight reels. Please try again."
          )
        );
      }
    } finally {
      analysisFlow.current = null;
      abortManager.current.cleanup(requestKey);
      setHighlightGenerationStartTime(null);
      setIsGeneratingHighlights(false);
    }
  }, [
    videoId,
    transcript,
    isGeneratingHighlights,
    videoInfo,
    mode,
    forceRegenerate,
    redirectToAuthForLimit,
    checkRateLimit,
    applyHighlightResponse,
    confirmShareReady,
    normalizedUrl,
    generateSuggestedQuestionsForTopics,
    initialPaidFetch
  ]);

  useEffect(() => {
    selectedThemeRef.current = selectedTheme;
  }, [selectedTheme]);

  // A summary that finishes before highlights has no row to save into yet.
  // Save it once both exist; repeating the write is harmless.
  useEffect(() => {
    if (!user || !takeawaysContent || savedAnalysisVideoId !== videoId) return;
    const controller = new AbortController();
    persistAnalysisUpdate({ videoId, summary: takeawaysContent }, controller.signal).catch(() => {});
    return () => controller.abort();
  }, [user, takeawaysContent, savedAnalysisVideoId, videoId, persistAnalysisUpdate]);

  const handleThemeSelect = useCallback(async (themeLabel: string | null) => {
    if (!videoId) return;

    const resetToDefault = (options?: { preserveError?: boolean }) => {
      if (!options?.preserveError) {
        setThemeError(null);
      }
      setSelectedTheme(null);
      selectedThemeRef.current = null;
      setTopics(baseTopics);
      setSelectedTopic(null);
      setIsPlayingAll(false);
      setPlayAllIndex(0);
      setIsLoadingThemeTopics(false);
      activeThemeRequestIdRef.current = null;
      setUsedTopicKeys(new Set(baseTopicKeySet));
    };

    if (!themeLabel) {
      resetToDefault();
      return;
    }

    const normalizedTheme = themeLabel.trim();

    if (!normalizedTheme) {
      resetToDefault();
      return;
    }

    if (selectedTheme === normalizedTheme) {
      resetToDefault();
      return;
    }

    let themedTopics = themeTopicsMap[normalizedTheme];
    const needsHydration =
      Array.isArray(themedTopics) &&
      themedTopics.some((topic) => {
        const firstSegment = Array.isArray(topic?.segments) ? topic.segments[0] : null;
        return !firstSegment || typeof firstSegment.start !== 'number' || typeof firstSegment.end !== 'number';
      });

    if (themedTopics && needsHydration) {
      themedTopics = hydrateTopicsWithTranscript(themedTopics, transcript);
      setThemeTopicsMap(prev => ({
        ...prev,
        [normalizedTheme]: themedTopics || [],
      }));
    }

    setSelectedTheme(normalizedTheme);
    selectedThemeRef.current = normalizedTheme;
    setThemeError(null);
    setSelectedTopic(null);
    setIsPlayingAll(false);
    setPlayAllIndex(0);

    const pendingRequestId = pendingThemeRequestsRef.current.get(normalizedTheme);

    if (!themedTopics && typeof pendingRequestId === "number") {
      activeThemeRequestIdRef.current = pendingRequestId;
      setIsLoadingThemeTopics(true);
      return;
    }

    if (!themedTopics) {
      const requestId = ++nextThemeRequestIdRef.current;
      pendingThemeRequestsRef.current.set(normalizedTheme, requestId);
      activeThemeRequestIdRef.current = requestId;
      setIsLoadingThemeTopics(true);
      const requestKey = `theme-topics:${normalizedTheme}:${requestId}`;
      const controller = abortManager.current.createController(requestKey);
      const exclusionKeys = Array.from(baseTopicKeySet).map((key) => key.slice(0, 500));

      try {
        const response = await paidFetch("/api/video-analysis", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            videoInfo,
            transcript,
            theme: normalizedTheme,
            excludeTopicKeys: exclusionKeys,
            mode
          }),
          signal: controller.signal
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({ error: "Unknown error" }));
          const message = buildApiErrorMessage(errorData, "Failed to generate themed topics");
          throw new Error(message);
        }

        const data = await response.json();

        // Check if the API returned an error (e.g., no content found for theme)
        if (data.error) {
          throw new Error(data.error);
        }

        const hydratedThemeTopics = hydrateTopicsWithTranscript(Array.isArray(data.topics) ? data.topics : [], transcript);
        const candidatePool = Array.isArray(data.topicCandidates) ? data.topicCandidates : undefined;
        setThemeCandidateMap(prev => ({
          ...prev,
          [normalizedTheme]: candidatePool ?? []
        }));
        const nextUsedKeys = new Set(usedTopicKeys);
        hydratedThemeTopics.forEach(topic => {
          if (topic.quote?.timestamp && topic.quote.text) {
            nextUsedKeys.add(`${topic.quote.timestamp}|${normalizeWhitespace(topic.quote.text)}`);
          }
        });
        setUsedTopicKeys(nextUsedKeys);
        themedTopics = hydratedThemeTopics;
        setThemeTopicsMap(prev => ({
          ...prev,
          [normalizedTheme]: themedTopics || []
        }));
      } catch (error) {
        const isAbortError =
          typeof error === "object" &&
          error !== null &&
          "name" in error &&
          (error as { name?: string }).name === "AbortError";

        if (isAbortError) {
          return;
        }

        const message = error instanceof Error ? error.message : "Failed to generate themed topics";
        console.error("Theme-specific generation failed:", error);
        if (selectedThemeRef.current === normalizedTheme) {
          resetToDefault({ preserveError: true });
          setThemeError(message);
        }
        return;
      } finally {
        abortManager.current.cleanup(requestKey);
        pendingThemeRequestsRef.current.delete(normalizedTheme);
        if (
          activeThemeRequestIdRef.current === requestId &&
          selectedThemeRef.current === normalizedTheme
        ) {
          setIsLoadingThemeTopics(false);
          activeThemeRequestIdRef.current = null;
        }
      }
    } else {
      activeThemeRequestIdRef.current = null;
      setIsLoadingThemeTopics(false);
    }

    if (!themedTopics) {
      themedTopics = [];
    }

    if (themedTopics.length === 0) {
      setThemeCandidateMap(prev => ({
        ...prev,
        [normalizedTheme]: prev[normalizedTheme] ?? []
      }));
    }

    if (selectedThemeRef.current !== normalizedTheme) {
      return;
    }

    setTopics(themedTopics);
    if (themedTopics.length > 0) {
      setSelectedTopic(themedTopics[0]);
      setThemeError(null);
    } else {
      setThemeError("No highlights available for this theme yet.");
      setSelectedTopic(null);
    }
  }, [
    videoId,
    videoInfo,
    transcript,
    selectedTheme,
    baseTopics,
    baseTopicKeySet,
    themeTopicsMap,
    usedTopicKeys,
    mode,
    setIsPlayingAll,
    setPlayAllIndex,
    paidFetch
  ]);

  // Dynamically adjust right column height to match video container
  useEffect(() => {
    let animationFrameId: number | null = null;

    const adjustRightColumnHeight = () => {
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
      }

      animationFrameId = requestAnimationFrame(() => {
        const videoContainer = document.getElementById("video-container");
        const rightColumnContainer = document.getElementById("right-column-container");

        if (videoContainer && rightColumnContainer) {
          const videoHeight = videoContainer.offsetHeight;
          setTranscriptHeight(`${Math.max(videoHeight, 420)}px`);
        }
      });
    };

    // Initial adjustment
    adjustRightColumnHeight();

    // Adjust on window resize
    window.addEventListener("resize", adjustRightColumnHeight);

    // Also observe video container for size changes
    const resizeObserver = new ResizeObserver(adjustRightColumnHeight);
    const videoContainer = document.getElementById("video-container");
    if (videoContainer) {
      resizeObserver.observe(videoContainer);
    }

    return () => {
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
      }
      window.removeEventListener("resize", adjustRightColumnHeight);
      resizeObserver.disconnect();
    };
  }, [videoId, transcript.length, pageState]); // Re-run when the workspace first mounts or changes videos

  const [notes, setNotes] = useState<Note[]>([]);
  const [, setIsLoadingNotes] = useState(false);
  const [editingNote, setEditingNote] = useState<EditingNote | null>(null);

  useEffect(() => {
    if (!videoId || !user) {
      setNotes([]);
      return;
    }

    setIsLoadingNotes(true);
    fetchNotes({ youtubeId: videoId })
      .then(setNotes)
      .catch((error) => {
        console.error("Failed to load notes", error);
      })
      .finally(() => setIsLoadingNotes(false));
  }, [videoId, user]);

  // Auto-switch to Chat tab when Explain is triggered from transcript
  useEffect(() => {
    const handleExplainFromSelection = () => {
      // Switch to chat tab when explain is triggered
      rightColumnTabsRef.current?.switchToChat?.();
    };

    window.addEventListener(EXPLAIN_SELECTION_EVENT, handleExplainFromSelection as EventListener);
    return () => {
      window.removeEventListener(EXPLAIN_SELECTION_EVENT, handleExplainFromSelection as EventListener);
    };
  }, []);

  const handleSaveNote = useCallback(async ({ text, source, sourceId, metadata }: { text: string; source: NoteSource; sourceId?: string | null; metadata?: NoteMetadata | null }) => {
    if (!videoId) return;
    if (!user) {
      promptSignInForNotes();
      return;
    }

    try {
      const note = await saveNote({
        youtubeId: videoId,
        // Pass the database UUID directly so the notes API doesn't have to
        // look it up by youtube_id — which fails if the video_analyses row
        // wasn't persisted (e.g. FK error during initial save).
        videoId: videoDbId ?? undefined,
        source,
        sourceId: sourceId ?? undefined,
        text,
        metadata: metadata ?? undefined,
      });
      setNotes((prev) => [note, ...prev]);
      toast.success("Note saved");
    } catch (error) {
      console.error("Failed to save note", error);
      toast.error("Failed to save note");
    }
  }, [videoId, videoDbId, user, promptSignInForNotes]);

  const handleDeleteNote = useCallback(async (noteId: string) => {
    try {
      await deleteNote(noteId);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      toast.success("Note deleted");
    } catch (error) {
      console.error("Failed to delete note", error);
      toast.error("Failed to delete note");
    }
  }, []);

  const handleTakeNoteFromSelection = useCallback((payload: SelectionActionPayload) => {
    if (!user) {
      promptSignInForNotes();
      return;
    }

    // Switch to notes tab
    rightColumnTabsRef.current?.switchToNotes();

    // Set editing state with selected text, metadata, and source
    setEditingNote({
      text: payload.text,
      metadata: payload.metadata ?? null,
      source: payload.source,
    });
  }, [promptSignInForNotes, user]);

  const handleAddNote = useCallback(() => {
    if (!user) {
      promptSignInForNotes();
      return;
    }

    rightColumnTabsRef.current?.switchToNotes();

    setEditingNote({
      text: "",
      metadata: null,
      source: "custom",
    });
  }, [user, promptSignInForNotes]);

  const handleSaveEditingNote = useCallback(async ({ noteText, selectedText, metadata }: { noteText: string; selectedText: string; metadata?: NoteMetadata }) => {
    if (!editingNote || !videoId) return;

    // Use source from editing note or determine from metadata
    let source: NoteSource = "custom";
    if (editingNote.source) {
      source = editingNote.source as NoteSource;
    } else if (editingNote.metadata?.chat) {
      source = "chat";
    } else if (editingNote.metadata?.transcript) {
      source = "transcript";
    }

    const normalizedSelected = selectedText.trim();
    const mergedMetadata = normalizedSelected
      ? {
        ...(editingNote.metadata ?? {}),
        ...(metadata ?? {}),
        selectedText: normalizedSelected,
      }
      : {
        ...(editingNote.metadata ?? {}),
        ...(metadata ?? {})
      };

    await handleSaveNote({
      text: noteText,
      source,
      sourceId: editingNote.metadata?.chat?.messageId ?? null,
      metadata: mergedMetadata,
    });

    // Clear editing state
    setEditingNote(null);
  }, [editingNote, videoId, handleSaveNote]);

  const handleCancelEditing = useCallback(() => {
    setEditingNote(null);
  }, []);

  return (
    <div className="min-h-screen bg-white pt-12 pb-2">
      {pageState === 'IDLE' && !videoId && !routeVideoId && !urlParam && (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5 text-center">
          {error && (
            <div className="mb-6 w-full max-w-2xl">
              <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-xs font-medium text-red-600 shadow-sm">
                {error}
              </div>
            </div>
          )}
          <Card className="w-full max-w-2xl border border-dashed border-slate-200 bg-white/80 p-9 backdrop-blur-sm">
            <div className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Ready to analyze a video?</h2>
              <p className="text-xs leading-relaxed text-slate-600">
                Head back to the home page to paste a YouTube link and generate highlight reels, searchable transcripts, and AI takeaways.
              </p>
              <div className="pt-1">
                <Link
                  href="/"
                  className="inline-flex items-center justify-center rounded-full border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-[#f8fafc]"
                >
                  Go to home
                </Link>
              </div>
            </div>
          </Card>
        </section>
      )}

      {pageState === 'LOADING_CACHED' && (
        <section className="flex min-h-[calc(100vh-11rem)] items-center justify-center px-5">
          <div className="w-full max-w-[1800px]">
            <VideoSkeleton />
          </div>
        </section>
      )}

      {pageState === 'ANALYZING_NEW' && (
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
              {switchingToLanguage
                ? `Switching to ${getLanguageName(switchingToLanguage)}...`
                : 'Loading video workspace'}
            </p>
            {!switchingToLanguage && (
              <p className="mt-1.5 text-xs text-slate-500">
                {loadingStage === 'fetching' && 'Fetching transcript...'}
                {loadingStage === 'understanding' && 'Fetching transcript...'}
              </p>
            )}
          </div>
          <div className="mt-10 w-full max-w-2xl">
            <LoadingContext
              videoInfo={videoInfo}
              preview={videoPreview}
            />
          </div>
          <div className="w-full max-w-2xl">
            <LoadingTips />
          </div>
        </section>
      )}

      {pageState === 'IDLE' && error === SERVICE_UNAVAILABLE_MESSAGE && (
        <ServiceUnavailable onRetry={() => processVideo(normalizedUrl, mode, undefined, true)} />
      )}

      {pageState === 'IDLE' && needsAnalysisIntent && !error && (
        <section className="mx-auto my-6 max-w-2xl px-5 text-center">
          <h2 className="text-xl font-semibold">{transcript.length ? 'Summary not generated yet' : 'Ready to analyze this video'}</h2>
          <p className="my-3 text-sm text-slate-600">Start analysis to generate missing content using your available allowance.</p>
          <button type="button" disabled={isModeLoading}
            onClick={() => processVideo(normalizedUrl, mode, undefined, true)}
            className="rounded-full bg-slate-900 px-5 py-2 text-sm font-medium text-white disabled:opacity-50">
            {transcript.length ? 'Generate missing summary' : 'Analyze video'}
          </button>
        </section>
      )}

      {pageState === 'IDLE' && videoId && topics.length === 0 && error && error !== SERVICE_UNAVAILABLE_MESSAGE && (
        <section className="flex min-h-[calc(100vh-11rem)] flex-col items-center justify-center px-5 text-center">
          <Card className="w-full max-w-2xl border border-slate-200 bg-white/90 p-9 backdrop-blur-sm">
            <div className="space-y-4">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">
                  {transcriptFailure?.title ?? (isRateLimitError ? 'Monthly limit reached' : 'We couldn\'t finish analyzing this video')}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                  {isRateLimitError
                    ? AUTH_LIMIT_MESSAGE
                    : error}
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
                {isRateLimitError && (
                  <Link
                    href="/pricing"
                    className="inline-flex items-center justify-center rounded-full bg-blue-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-blue-700"
                  >
                    Upgrade to Pro
                  </Link>
                )}
                {!isRateLimitError && (
                  <button
                    type="button"
                    onClick={() => processVideo(normalizedUrl, mode, undefined, true)}
                    className="inline-flex items-center justify-center rounded-full bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 disabled:pointer-events-none disabled:opacity-50"
                    disabled={isModeLoading}
                  >
                    Try again
                  </button>
                )}
              </div>
            </div>
          </Card>
        </section>
      )}

      {videoId && transcript.length > 0 && pageState === 'IDLE' && (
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
                  onTopicSelect={handleTopicSelect}
                  onTimeUpdate={handleTimeUpdate}
                  transcript={transcript}
                  isPlayingAll={isPlayingAll}
                  playAllIndex={playAllIndex}
                  onTogglePlayAll={handleTogglePlayAll}
                  setPlayAllIndex={memoizedSetPlayAllIndex}
                  setIsPlayingAll={memoizedSetIsPlayingAll}
                  renderControls={false}
                  onDurationChange={setVideoDuration}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                />
                {(themes.length > 0 || isLoadingThemeTopics || themeError || selectedTheme) && (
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
                  onTopicSelect={(topic) => handleTopicSelect(topic)}
                  onPlayTopic={requestPlayTopic}
                  onSeek={requestSeek}
                  onPlayAll={handleTogglePlayAll}
                  isPlayingAll={isPlayingAll}
                  playAllIndex={playAllIndex}
                  currentTime={currentTime}
                  videoDuration={videoDuration}
                  transcript={transcript}
                  isLoadingThemeTopics={isLoadingThemeTopics}
                  videoId={videoId ?? undefined}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                  onGenerateHighlights={handleGenerateHighlights}
                  isGeneratingHighlights={isGeneratingHighlights}
                  highlightGenerationElapsedTime={highlightGenerationElapsedTime}
                  highlightGenerationError={highlightGenerationError}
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
                  paidFetch={paidFetch}
                  paidWorkUnavailable={error === SERVICE_UNAVAILABLE_MESSAGE}
                  ref={rightColumnTabsRef}
                  transcript={transcript}
                  selectedTopic={selectedTopic}
                  onTimestampClick={handleTimestampClick}
                  currentTime={currentTime}
                  topics={topics}
                  citationHighlight={citationHighlight}
                  videoId={videoId}
                  videoTitle={videoInfo?.title}
                  videoInfo={videoInfo}
                  onCitationClick={handleCitationClick}
                  showChatTab={showChatTab}
                  cachedSuggestedQuestions={cachedSuggestedQuestions}
                  notes={notes}
                  onSaveNote={handleSaveNote}
                  onTakeNoteFromSelection={handleTakeNoteFromSelection}
                  editingNote={editingNote}
                  onSaveEditingNote={handleSaveEditingNote}
                  onCancelEditing={handleCancelEditing}
                  onAddNote={handleAddNote}
                  onDeleteNote={handleDeleteNote}
                  isAuthenticated={!!user}
                  onRequestSignIn={handleAuthRequired}
                  selectedLanguage={selectedLanguage}
                  onRequestTranslation={translateWithContext}
                  onLanguageChange={(langCode) => {
                    // Check if this is a request for a native transcript
                    const availableLanguages = videoInfo?.availableLanguages || [];
                    if (langCode && availableLanguages.includes(langCode)) {
                      // It's a native language request
                      if (videoInfo?.language !== langCode) {
                         // Only re-fetch if it's different from current
                         // Set language switching state for loading indicator
                         setSwitchingToLanguage(langCode);
                          processVideo(normalizedUrl, mode, langCode, true);
                         // Clear any translation override
                         handleLanguageChange(null);
                      }
                    } else {
                      // It's a translation request
                      handleLanguageChange(langCode);
                    }
                  }}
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
        open={authModalOpen}
        onOpenChange={(open) => {
          // Store video before modal opens
          if (open && videoId && !user) {
            storeCurrentVideoForAuth();
          }
          if (!open) {
            setAuthModalTrigger('generation-limit');
          }
          setAuthModalOpen(open);
        }}
        trigger={authModalTrigger}
        onSuccess={() => {
          // Refresh rate limit info after successful auth
          checkRateLimit();
          // Check for pending video linking will happen via useEffect
        }}
        currentVideoId={videoId}
      />
      <TranscriptExportDialog
        open={isExportDialogOpen}
        onOpenChange={handleExportDialogOpenChange}
        format={exportFormat}
        onFormatChange={setExportFormat}
        exportMode={exportMode}
        onExportModeChange={setExportMode}
        targetLanguage={targetLanguage}
        onTargetLanguageChange={setTargetLanguage}
        includeSpeakers={includeSpeakers}
        onIncludeSpeakersChange={(value) => setIncludeSpeakers(value && hasSpeakerData)}
        includeTimestamps={includeTimestamps}
        onIncludeTimestampsChange={setIncludeTimestamps}
        disableTimestampToggle={exportFormat === 'srt'}
        onConfirm={handleConfirmExport}
        isExporting={isExportingTranscript}
        error={exportErrorMessage}
        disableDownloadMessage={exportDisableMessage}
        hasSpeakerData={hasSpeakerData}
        willConsumeTopup={subscriptionStatus?.willConsumeTopup}
        videoTitle={videoInfo?.title}
        translationProgress={translationProgress}
      />
      <TranscriptExportUpsell
        open={showExportUpsell}
        onOpenChange={setShowExportUpsell}
        onUpgradeClick={handleUpgradeClick}
      />
    </div>
  );
}
