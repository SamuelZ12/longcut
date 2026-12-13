"use client";

import React, { memo, useMemo, type MouseEvent } from "react";
import { Topic, TranslationRequestHandler } from "@/lib/types";
import { cn, formatDuration, topicColors } from "@/lib/utils";
import { useTopicTranslation } from "@/lib/hooks/use-translated-labels";

export interface VideoProgressBarProps {
  videoDuration: number;
  currentTime: number;
  topics: Topic[];
  selectedTopic: Topic | null;
  onSeek: (time: number) => void;
  onTopicSelect: (topic: Topic) => void;
  videoId?: string;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
}

export function normalizeDensityBuckets(density: number[]) {
  const max = Math.max(...density);
  return max === 0 ? density : density.map(count => count / max);
}

const selected = {
  ring: "z-30 ring-2 ring-white", opacity: 1, tint: 0.15, dot: "w-3.5 h-3.5",
  shadow: "scale-[1.01] shadow-[0px_0px_11px_0px_rgba(0,0,0,0.1)]",
};
const normal = { ring: "", opacity: 0.7, tint: 0.08, dot: "w-3 h-3", shadow: "" };

type Reel = {
  topic: Topic;
  style: typeof selected;
  topicColor: string;
  onClick: () => void;
};

const TopicCard = memo(function TopicCard({
  topic, topicColor, style, onClick, selectedLanguage, onRequestTranslation,
}: Reel & Pick<VideoProgressBarProps, 'selectedLanguage' | 'onRequestTranslation'>) {
  const key = selectedLanguage ? `topic-title:${selectedLanguage}:${topic.title}` : null;
  const title = useTopicTranslation(topic.title, key, onRequestTranslation);

  return (
    <button
      className={cn(
        "w-full px-3 py-1.5 rounded-xl",
        "flex items-center justify-between gap-2.5",
        "transition-all duration-200",
        "hover:scale-[1.01] hover:shadow-[0px_0px_11px_0px_rgba(0,0,0,0.1)]",
        "text-left",
        style.shadow,
      )}
      style={{ backgroundColor: `hsl(${topicColor} / ${style.tint})` }}
      onClick={onClick}
    >
      <div className="flex items-start gap-2 flex-1 min-w-0">
        <div
          className={cn(
            "rounded-full shrink-0 transition-all mt-0.5",
            style.dot
          )}
          style={{ backgroundColor: `hsl(${topicColor})` }}
        />
        <div className="flex-1 min-w-0">
          <span className="font-medium text-sm truncate block">{title}</span>
        </div>
      </div>

      <span className="font-mono text-xs text-muted-foreground shrink-0">
        {formatDuration(topic.duration)}
      </span>
    </button>
  );
});

// Only the playhead moves on each tick. Keep the 100 density bars and clip markers intact.
const Markers = memo(function Markers({ reels, duration }: { reels: Reel[]; duration: number }) {
  const density = Array<number>(100).fill(0);
  const bucketSize = duration / density.length;
  const segments = reels.flatMap(({ topic, style, topicColor, onClick }) => topic.segments
    .filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && start < duration && end > 0 && start < end)
    .map((segment, i) => {
      const start = Math.max(0, segment.start);
      const end = Math.min(duration, segment.end);
      const last = Math.min(Math.floor(end / bucketSize), density.length - 1);
      for (let b = Math.floor(start / bucketSize); b <= last; b++) density[b]++;
      return (
        <div key={`${topic.id}-${i}`}
          className={cn("absolute top-2 h-8 rounded-md transition-all cursor-pointer hover:opacity-100 hover:scale-105", style.ring)}
          style={{
            left: `${start / duration * 100}%`, width: `${Math.max((end - start) / duration * 100, 1)}%`,
            backgroundColor: `hsl(${topicColor})`, opacity: style.opacity,
          }}
          onClick={event => { event.stopPropagation(); onClick(); }}
        />
      );
    }));

  return (
    <>
      <div className="absolute inset-0 flex pointer-events-none">
        {normalizeDensityBuckets(density).map((value, i) => (
          <div key={i} className="flex-1 h-full transition-opacity"
            style={{ backgroundColor: `hsl(var(--primary) / ${value * 0.2})` }} />
        ))}
      </div>
      <div className="absolute inset-0 z-20">{segments}</div>
    </>
  );
});

export function VideoProgressBar({
  videoDuration, currentTime, topics, selectedTopic, onSeek, onTopicSelect,
  videoId, selectedLanguage, onRequestTranslation,
}: VideoProgressBarProps) {
  const reels = useMemo(() => {
    const colorFor = topicColors(videoId);
    return topics.map((topic, index) => ({
      topic,
      topicColor: colorFor(index),
      style: selectedTopic?.id === topic.id ? selected : normal,
      onClick: () => onTopicSelect(topic),
    }));
  }, [topics, videoId, selectedTopic, onTopicSelect]);

  function seek(event: MouseEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    onSeek((event.clientX - left) / width * videoDuration);
  }

  return (
    <div className="relative w-full space-y-2">
      {videoDuration > 0 && (
        <div
          className="relative h-12 bg-muted rounded-lg overflow-hidden cursor-pointer group transition-all hover:ring-2 hover:ring-primary/50"
          onClick={seek}
        >
          <Markers reels={reels} duration={videoDuration} />
          <div
            className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-30 pointer-events-none transition-all"
            style={{
              left: `${(currentTime / videoDuration) * 100}%`,
            }}
          >
            <div className="absolute -top-1 left-1/2 -translate-x-1/2 w-3 h-3 bg-red-500 rounded-full" />
          </div>
        </div>
      )}

      <div className="mt-3">
        <div className="space-y-2">
          {reels.map(reel => (
            <TopicCard
              key={`${reel.topic.id}:${reel.topic.title}`}
              {...reel}
              selectedLanguage={selectedLanguage}
              onRequestTranslation={onRequestTranslation}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
