"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { PlaybackCommand, Topic } from "@/lib/types";
import { Card } from "@/components/ui/card";

interface YouTubePlayerProps {
  ref?: Ref<YouTubePlayerHandle>;
  videoId: string;
  selectedTopic: Topic | null;
  topics: Topic[];
  playAllIndex: number | null;
  setPlayAllIndex: (index: number | null) => void;
  onTopicSelect: (topic: Topic) => void;
  onTimeUpdate: (seconds: number) => void;
  onDurationChange: (duration: number) => void;
  playbackCommand?: PlaybackCommand | null;
  onCommandExecuted: () => void;
}

export type YouTubePlayerHandle = { seekTo: (time: number) => boolean };

interface Player {
  seekTo(time: number, allowSeekAhead: boolean): void;
  playVideo(): void;
  pauseVideo(): void;
  getDuration(): number;
  getCurrentTime(): number;
  destroy(): void;
}

type YouTubeWindow = Window & {
  YT?: { Player: new (id: string, options: {
    videoId: string;
    playerVars: ReturnType<typeof getYouTubePlayerVars>;
    events: {
      onReady(event: { target: Player }): void;
      onStateChange(event: { data: number }): void;
      onError(event: { data: number }): void;
    };
  }) => Player };
  onYouTubeIframeAPIReady?: () => void;
};

export function getYouTubePlayerVars(origin?: string) {
  return { autoplay: 0, controls: 1, modestbranding: 1, rel: 0, ...(origin && { origin }) };
}

export function getYouTubePlayerElementId(videoId: string) {
  return `youtube-player-${videoId}`;
}

function seek(player: Player | null, time: number, report: (time: number) => void) {
  if (typeof player?.seekTo !== 'function') return false;
  player.seekTo(time, true);
  report(time);
  player.playVideo?.();
  return true;
}

// The iframe can report ready before it installs the command methods.
const readyTimeout = 5000;
function whenReady(run: () => boolean, delay = 50) {
  const until = Date.now() + readyTimeout;
  let timer = setTimeout(attempt, delay);
  function attempt() {
    if (!run() && Date.now() < until) timer = setTimeout(attempt, 50);
  }
  return () => clearTimeout(timer);
}

export function YouTubePlayer({
  ref, videoId, selectedTopic, topics, playAllIndex, setPlayAllIndex, onTopicSelect,
  onTimeUpdate, onDurationChange, playbackCommand, onCommandExecuted,
}: YouTubePlayerProps) {
  const elementId = getYouTubePlayerElementId(videoId);
  const [player, setPlayer] = useState<Player | null>(null);
  const ready = useRef<Player | null>(null);
  const playing = useRef(false);
  const pending = useRef<{ start: number; end: number; until: number } | null>(null);

  // The iframe may report the previous position for several ticks after seeking.
  function entered(time: number) {
    const clip = pending.current;
    if (clip && Date.now() < clip.until && clip.end > clip.start && (time < clip.start || time >= clip.end)) return false;
    pending.current = null;
    return true;
  }

  useImperativeHandle(ref, () => ({
    seekTo(time) {
      pending.current = null;
      return seek(ready.current, time, onTimeUpdate);
    },
  }), [onTimeUpdate]);

  useEffect(() => {
    onDurationChange(0);
    const sdk = window as YouTubeWindow;
    const previous = sdk.onYouTubeIframeAPIReady;
    let instance: Player | undefined;
    let mounted = true;

    function initialize() {
      if (!mounted || instance || !sdk.YT?.Player) return;
      instance = new sdk.YT.Player(elementId, {
        videoId,
        playerVars: getYouTubePlayerVars(window.location.origin),
        events: {
          onReady({ target }) {
            if (!mounted) return;
            ready.current = target;
            onDurationChange(target.getDuration());
            setPlayer(target);
          },
          onStateChange({ data }) {
            if (!mounted) return;
            playing.current = data === 1;
            if (playing.current && instance) onDurationChange(instance.getDuration());
          },
          onError({ data }) {
            if (process.env.NODE_ENV !== 'production') console.warn('YouTube player error', { code: data, videoId });
          },
        },
      });
    }

    const onLoad = () => { previous?.(); initialize(); };
    if (sdk.YT?.Player) initialize();
    else {
      sdk.onYouTubeIframeAPIReady = onLoad;
      const src = 'https://www.youtube.com/iframe_api';
      if (!document.querySelector(`script[src="${src}"]`)) {
        const tag = document.createElement('script');
        tag.src = src;
        document.body.appendChild(tag);
      }
    }

    return () => {
      mounted = false;
      if (sdk.onYouTubeIframeAPIReady === onLoad) sdk.onYouTubeIframeAPIReady = previous;
      ready.current = null;
      playing.current = false;
      setPlayer(null);
      try { instance?.destroy(); }
      catch (error) { console.error('Error destroying player:', error); }
    };
  }, [elementId, videoId, onDurationChange]);

  // The page retains the latest intent until the iframe accepts it.
  useEffect(() => {
    if (!player || !playbackCommand) return;
    return whenReady(() => {
      if (playbackCommand.type === 'PAUSE') {
        if (typeof player.pauseVideo !== 'function') return false;
        player.pauseVideo();
      } else if (!seek(player, playbackCommand.time, onTimeUpdate)) return false;
      onCommandExecuted();
      return true;
    });
  }, [player, playbackCommand, onTimeUpdate, onCommandExecuted]);

  const current = playAllIndex === null ? undefined : topics[playAllIndex];
  useEffect(() => {
    const segment = current?.segments[0];
    if (!player || !current || !segment) return;
    pending.current = { ...segment, until: Date.now() + readyTimeout };
    onTopicSelect(current);
    const cancel = whenReady(() => {
      if (!seek(player, segment.start, onTimeUpdate)) return false;
      entered(player.getCurrentTime?.());
      return true;
    }, playAllIndex === 0 ? 50 : 100);
    return () => {
      pending.current = null;
      cancel();
    };
  }, [player, current, playAllIndex, onTopicSelect, onTimeUpdate]);

  useEffect(() => {
    if (!selectedTopic?.autoPlay) return;
    const timer = setTimeout(() => ready.current?.playVideo?.(), 100);
    return () => clearTimeout(timer);
  }, [selectedTopic]);

  // Keep the clock running across rerenders. Only publish half-second changes.
  const sequence = useRef({ selectedTopic, playAllIndex, topics, segment: 0 });
  useEffect(() => {
    sequence.current = { selectedTopic, playAllIndex, topics, segment: 0 };
  }, [selectedTopic, playAllIndex, topics]);

  useEffect(() => {
    if (!player) return;
    let lastTime = 0;
    const interval = setInterval(() => {
      if (typeof player.getCurrentTime !== 'function') return;
      const time = player.getCurrentTime();
      if (!entered(time)) return;
      const state = sequence.current;
      const { playAllIndex: index, topics, selectedTopic: topic } = state;
      if (index !== null) {
        const segment = topics[index]?.segments[0];
        if (segment && time >= segment.end) {
          state.playAllIndex = index + 1 < topics.length ? index + 1 : null;
          setPlayAllIndex(state.playAllIndex);
          if (state.playAllIndex === null) player.pauseVideo();
        }
      } else if (playing.current && topic?.isCitationReel && time >= topic.segments[state.segment]?.end) {
        const next = topic.segments[++state.segment];
        if (next) {
          pending.current = { ...next, until: Date.now() + readyTimeout };
          player.seekTo(next.start, true);
          entered(player.getCurrentTime());
          lastTime = next.start;
          onTimeUpdate(lastTime);
          return;
        } else {
          state.segment = 0;
          playing.current = false;
          player.pauseVideo();
        }
      }
      if (Math.abs(time - lastTime) >= 0.5) {
        lastTime = time;
        onTimeUpdate(time);
      }
    }, 100);
    return () => clearInterval(interval);
  }, [player, onTimeUpdate, setPlayAllIndex]);

  return (
    <div className="w-full">
      <Card className="overflow-hidden shadow-sm p-0">
        <div className="relative bg-black overflow-hidden aspect-video">
          <div id={elementId} className="absolute top-0 left-0 w-full h-full" />
        </div>
      </Card>
    </div>
  );
}
