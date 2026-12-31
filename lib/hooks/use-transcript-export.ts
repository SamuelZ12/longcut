import { errorMessage } from '../error-message';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { createTranscriptExport, hasSpeakerMetadata, type TranscriptExportFormat, type TranscriptExportMode } from '@/lib/transcript-export';
import type { SubscriptionSummary } from '@/lib/subscription-manager';
import type { TranscriptSegment, Topic, VideoInfo } from '@/lib/types';
import { NOT_TRANSLATED, type useTranslation } from './use-translation';
import type { useSubscription } from './use-subscription';

interface ExportOptions extends ReturnType<typeof useSubscription> {
  videoId: string | null;
  transcript: TranscriptSegment[];
  topics: Topic[];
  videoInfo: VideoInfo | null;
  user: { id: string } | null;
  onAuthRequired: () => void;
  translateTranscript: ReturnType<typeof useTranslation>['translateTranscript'];
}

// Pro includes unlimited exports, whatever is left of the video allowance.
function restriction({ tier, status }: SubscriptionSummary) {
  if (tier !== 'pro') return 'free';
  if (!['active', 'trialing', 'past_due'].includes(status ?? '')) return 'inactive';
}

const limits = {
  free: { tooltip: 'Upgrade to Pro to export transcripts', message: null },
  inactive: {
    tooltip: 'Reactivate your subscription to export transcripts',
    message: 'Your subscription is not active. Visit billing to reactivate and continue exporting transcripts.',
  },
};

function download({ blob, filename }: ReturnType<typeof createTranscriptExport>) {
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(anchor.href);
}

export function useTranscriptExport({
  videoId, transcript, topics, videoInfo, user, onAuthRequired,
  subscriptionStatus, isCheckingSubscription, fetchSubscriptionStatus, translateTranscript,
}: ExportOptions) {
  const router = useRouter();
  const [panel, setPanel] = useState<'export' | 'upsell' | null>(null);
  const [format, setFormat] = useState<TranscriptExportFormat>('txt');
  const [exportMode, setMode] = useState<TranscriptExportMode>('original');
  const [targetLanguage, setLanguage] = useState('es');
  const [includeTimestamps, setTimestamps] = useState(true);
  const [speakerLabels, setSpeakers] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [disableDownloadMessage, setDisabled] = useState<string | null>(null);
  const [isExporting, setExporting] = useState(false);
  const [translationProgress, setProgress] = useState<{ completed: number; total: number } | null>(null);
  const active = useRef<AbortController | null>(null);
  const hasSpeakerData = useMemo(() => hasSpeakerMetadata(transcript), [transcript]);
  const includeSpeakers = speakerLabels && hasSpeakerData;
  const ready = videoId && transcript.length > 0;

  useEffect(() => {
    if (!hasSpeakerData) setSpeakers(false);
  }, [hasSpeakerData]);

  useEffect(() => {
    setPanel(null);
    setDisabled(null);
    setError(null);
    setExporting(false);
    setProgress(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [videoId, user?.id, videoInfo?.language]);

  const loading = (isExporting && 'Preparing export…') || (isCheckingSubscription && 'Checking export availability…');
  const reason = subscriptionStatus && restriction(subscriptionStatus);
  const locked = (!user && 'Sign in to export transcripts') || (reason && limits[reason].tooltip);
  function buttonState() {
    if (!ready) return { disabled: true, tooltip: 'Transcript is still loading' };
    if (loading) return { disabled: true, isLoading: true, tooltip: loading };
    return locked ? { badgeLabel: 'Pro', tooltip: locked } : { tooltip: 'Export transcript' };
  }

  async function handleRequestExport() {
    if (!ready) {
      toast.error('Transcript is still loading. Try again in a few seconds.');
      return;
    }
    if (!user) return onAuthRequired();
    await runExport(false);
  }

  async function runExport(confirm: boolean) {
    if (!transcript.length) return setError('Transcript is still loading. Please try again.');
    if (active.current) return;
    const controller = active.current = new AbortController();
    const { signal } = controller;
    setExporting(confirm);
    setError(null);
    try {
      const status = await fetchSubscriptionStatus({ retry: true });
      signal.throwIfAborted();
      if (!status) {
        if (confirm) setError('Unable to verify your subscription. Please try again.');
        return;
      }
      const limit = restriction(status);
      if (limit === 'free') return setPanel('upsell');
      setDisabled((limit && limits[limit].message) ?? null);
      if (!confirm) return setPanel('export');
      if (limit) return;
      let left = 0;
      const translatedTranscript = exportMode === 'original' ? [] : await translateTranscript(
        targetLanguage, videoInfo, (completed, total) => {
          left = total - completed;
          if (!signal.aborted) setProgress({ completed, total });
        }, signal,
      );
      signal.throwIfAborted();
      download(createTranscriptExport(transcript, {
        format, exportMode, translatedTranscript, topics,
        includeSpeakers, includeTimestamps,
        videoTitle: videoInfo?.title, videoAuthor: videoInfo?.author,
      }));
      if (left) {
        toast.warning('Transcript export started', {
          description: `${left} of ${transcript.length} lines could not be translated. The file marks them "${NOT_TRANSLATED}".`,
          duration: 15000,
        });
      } else toast.success('Transcript export started');
      setPanel(null);
      await fetchSubscriptionStatus({ force: true });
    } catch (error) {
      if (signal.aborted) return;
      console.error('Transcript export failed:', error);
      setError(errorMessage(error, 'Failed to export transcript. Please try again.'));
      toast.error("We couldn't generate that export. Try again in a moment.");
    } finally {
      if (!signal.aborted) {
        controller.abort();
        active.current = null;
        setExporting(false);
        setProgress(null);
      }
    }
  }

  function panelProps(target: 'export' | 'upsell') {
    return {
      open: panel === target,
      onOpenChange(open: boolean) {
        setPanel(open ? target : null);
        if (!open && target === 'export') {
          setError(null);
          setDisabled(null);
          setMode('original');
        }
      },
    };
  }

  return {
    handleRequestExport,
    exportButtonState: buttonState(),
    upsell: {
      ...panelProps('upsell'),
      onUpgradeClick: () => router.push('/pricing'),
    },
    dialog: {
      ...panelProps('export'),
      format, exportMode, targetLanguage, includeSpeakers, includeTimestamps, hasSpeakerData,
      isExporting, error, disableDownloadMessage, translationProgress, onConfirm: () => runExport(true),
      videoTitle: videoInfo?.title,
      onFormatChange(next: TranscriptExportFormat) {
        setFormat(next);
        if (next === 'srt') setTimestamps(true);
      },
      onIncludeSpeakersChange: setSpeakers,
      onIncludeTimestampsChange: setTimestamps,
      onExportModeChange: setMode,
      onTargetLanguageChange: setLanguage,
    },
  };
}
