"use client";

import React from "react";
import { useTranslatedLabels } from '@/lib/hooks/use-translated-labels';
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { VideoProgressBar, type VideoProgressBarProps } from "@/components/video-progress-bar";
import { formatDuration, cn } from "@/lib/utils";
import { Play, Pause, Loader2, Sparkles } from "lucide-react";

const labelKey = (key: string, language: string) => `ui_highlights:${key}:${language}`;
const DEFAULT_LABELS = {
  playAll: "Play All",
  stop: "Stop",
  generatingYourReels: "Creating highlight reels...",
  analyzingAndGenerating: "Analyzing video and generating highlight reels",
  generateHighlightReels: "Generate highlight reels",
  generateDescription: "AI will scan the full transcript and create highlight reels - the most insightful moments organized by topic.",
  tryAgain: "Try again",
};

interface HighlightsPanelProps extends VideoProgressBarProps {
  onPlayAll: () => void;
  isPlayingAll: boolean;
  isLoadingThemeTopics?: boolean;
  onGenerateHighlights?: () => void;
  isGeneratingHighlights?: boolean;
  highlightGenerationElapsedTime?: number;
  highlightGenerationError?: string | null;
  canGenerateHighlights?: boolean;
}

export function HighlightsPanel({
  onPlayAll, isPlayingAll, isLoadingThemeTopics = false, onGenerateHighlights,
  isGeneratingHighlights = false, highlightGenerationElapsedTime = 0, highlightGenerationError,
  canGenerateHighlights = true,
  ...timeline
}: HighlightsPanelProps) {
  const { topics, currentTime, videoDuration, selectedLanguage, onRequestTranslation } = timeline;
  const labels = useTranslatedLabels(DEFAULT_LABELS, selectedLanguage, onRequestTranslation, labelKey);

  const hasTopics = topics.length > 0;
  const play = isPlayingAll
    ? { variant: "secondary", Icon: Pause, label: labels.stop } as const
    : { variant: "default", Icon: Play, label: labels.playAll } as const;
  const progress = isGeneratingHighlights
    ? `${labels.generatingYourReels} (${highlightGenerationElapsedTime} seconds)`
    : labels.generatingYourReels;

  return (
    <Card className="overflow-hidden p-0 border-0 relative">
      <div className={cn(
        "p-2.5 bg-background rounded-b-3xl flex-shrink-0 transition-all duration-200",
        isLoadingThemeTopics && hasTopics && "blur-[4px] opacity-50 pointer-events-none"
      )}>
        {hasTopics || !onGenerateHighlights ? (
          <VideoProgressBar {...timeline} />
        ) : isGeneratingHighlights ? (
          <div className="flex min-h-40 flex-col items-center justify-center px-5 py-7 text-center">
            <Loader2 className="mb-3 h-5 w-5 animate-spin text-slate-900" />
            <h3 className="text-sm font-semibold leading-tight text-slate-700">
              {labels.analyzingAndGenerating}
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
              {progress}
            </p>
          </div>
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-5 py-7 text-center">
            <Sparkles className="mb-3 h-5 w-5 text-primary" />
            <h3 className="text-sm font-semibold text-slate-900">
              {labels.generateHighlightReels}
            </h3>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
              {labels.generateDescription}
            </p>
            {highlightGenerationError && (
              <p className="mt-3 max-w-md text-xs font-medium text-red-600">
                {highlightGenerationError}
              </p>
            )}
            {canGenerateHighlights && (
              <Button
                type="button"
                size="sm"
                onClick={onGenerateHighlights}
                className="mt-4 h-8 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {highlightGenerationError ? labels.tryAgain : labels.generateHighlightReels}
              </Button>
            )}
          </div>
        )}

        <div className="mt-3 flex items-center justify-between">
          <div className="ml-2.5 flex items-center gap-1.5">
            <span className="text-xs font-mono text-muted-foreground">
              {formatDuration(currentTime)} / {formatDuration(videoDuration)}
            </span>
          </div>
          {hasTopics && (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant={play.variant} onClick={onPlayAll} className="h-7 text-xs">
                <play.Icon className="h-3 w-3 mr-1" />
                {play.label}
              </Button>
            </div>
          )}
        </div>
      </div>

      {hasTopics && (isGeneratingHighlights || isLoadingThemeTopics) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 pointer-events-none">
          <Loader2 className="h-5 w-5 animate-spin text-primary" />
          <p className="text-sm font-medium text-foreground">
            {progress}
          </p>
        </div>
      )}
    </Card>
  );
}
