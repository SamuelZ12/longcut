import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { fetchTranslations, TranslationBatcher } from '@/lib/translation-batcher';
import { mapTranslationBatches, type TranslationContext, type TranslationScenario } from '@/lib/translation/shared';
import type { TranscriptSegment, VideoInfo } from '@/lib/types';
import { rethrowUnavailable } from '@/lib/dependency-unavailable';

function context(scenario: TranslationScenario, info?: VideoInfo | null): TranslationContext {
  return {
    scenario, videoTitle: info?.title,
    topicKeywords: Array.isArray(info?.tags) && info.tags.length ? info.tags : undefined,
  };
}

/** Marks a line in an exported file that stayed in the original language. */
export const NOT_TRANSLATED = '[Not translated]';

function showError(rateLimited: boolean) {
  if (rateLimited) {
    toast.error('Translation rate limit exceeded', {
      description: 'Please wait a moment and try again. Some translations may not be available.',
      duration: 5000,
    });
  } else {
    toast.error('Translation failed', {
      description: 'Unable to translate content. Showing original text.',
      duration: 4000,
    });
  }
}

export function useTranslation(paidFetch: typeof fetch = fetch, source?: TranscriptSegment[]) {
  const [selectedLanguage, setLanguage] = useState<string | null>(null);
  const track = useMemo(() => ({ source, cache: new Map<string, string>(), failed: new Set<string>() }), [source]);
  const queue = useRef<TranslationBatcher | null>(null);
  const nextError = useRef(0);

  const clear = useCallback(() => {
    queue.current?.clear();
    queue.current = null;
  }, []);
  useEffect(() => clear, [source, clear]);

  const handleLanguageChange = useCallback((language: string | null) => {
    setLanguage(language);
    if (language) queue.current?.clear();
    else clear();
  }, [clear]);

  const handleRequestTranslation = useCallback(async (
    text: string, key: string, scenario?: TranslationScenario, info?: VideoInfo | null, targetLanguage?: string,
  ) => {
    const language = targetLanguage ?? selectedLanguage;
    if (!language) return text;

    queue.current ??= new TranslationBatcher(20, 1000, track.cache, 3, 0, (_, limited) => {
      if (Date.now() < nextError.current) return;
      nextError.current = Date.now() + 10000;
      showError(limited);
    }, paidFetch);

    return queue.current.translate(text, key, language, scenario && context(scenario, info));
  }, [track, selectedLanguage, paidFetch]);

  async function translateTranscript(
    language: string, info: VideoInfo | null, progress: (completed: number, total: number) => void, signal?: AbortSignal,
  ) {
    const missing: { index: number; text: string; key: string }[] = [];
    const output = (track.source ?? []).map(({ text }, index) => {
      const key = `transcript:${index}:${language}`;
      const cached = track.cache.get(key);
      if (cached === undefined) missing.push({ index, text, key });
      return cached ?? text;
    });

    // Report only the outstanding captions. Export can run in parallel with the visible rows.
    if (!missing.length) return output;
    let completed = 0;
    let stopped = false;
    progress(completed, missing.length);
    const details = context('transcript', info);
    await mapTranslationBatches(missing, async group => {
      // After a failed request, let those in progress finish but start no more.
      if (stopped) return;
      try {
        const translated = await fetchTranslations(paidFetch, group.map(row => row.text), language, details, 3, signal);
        signal?.throwIfAborted();
        group.forEach(({ index, key }, i) => {
          const text = translated[i];
          if (typeof text !== 'string') return;
          output[index] = text;
          track.cache.set(key, text);
          completed++;
        });
      } catch (error) {
        signal?.throwIfAborted();
        rethrowUnavailable(error);
        console.error('[Bulk Translation] Chunk error:', error);
        stopped = true;
      }
      progress(completed, missing.length);
    });
    const left = missing.length - completed;
    if (!left) return output;
    // The first failure, and any retry that translates more lines, can still be completed by trying again.
    const stuck = !completed && left < output.length && track.failed.has(language);
    track.failed.add(language);
    if (!stuck) {
      const lines = left === 1 ? '1 line' : `${left} lines`;
      throw new Error(`${lines} could not be translated, so no file was made. Try again: finished lines are kept. If the same lines fail again, the file will mark them as not translated.`);
    }
    for (const { index, text } of missing) output[index] = `${NOT_TRANSLATED} ${text}`;
    return output;
  }

  return { selectedLanguage, handleRequestTranslation, translateTranscript, handleLanguageChange };
}
