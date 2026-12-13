// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { YouTubePlayer, type YouTubePlayerHandle } from '@/components/youtube-player';
import type { Topic } from '@/lib/types';

class Player {
  static last: Player;
  current = 0;
  seekTo = vi.fn((time: number) => { this.current = time; });
  getCurrentTime = vi.fn(() => this.current);
  getDuration = () => 120;
  playVideo = vi.fn();
  pauseVideo = vi.fn();
  destroy = vi.fn();

  constructor(readonly id: string, readonly options: {
    videoId: string;
    playerVars: Record<string, unknown>;
    events: { onReady: (event: { target: Player }) => void; onStateChange: (event: { data: number }) => void };
  }) {
    Player.last = this;
  }

  ready() {
    act(() => this.options.events.onReady({ target: this }));
  }
}

const topics: Topic[] = [10, 40].map(start => ({
  id: String(start), title: 'Topic ' + start, duration: 3,
  segments: [{ start, end: start + 3, text: 'Sample' }],
}));

function setup() {
  return {
    videoId: 'abcdefghijk', playAllIndex: null, selectedTopic: null, topics,
    onCommandExecuted: vi.fn(), onTimeUpdate: vi.fn(), onDurationChange: vi.fn(),
    onTopicSelect: vi.fn(), setPlayAllIndex: vi.fn(),
    ref: createRef<YouTubePlayerHandle>(),
  };
}
function tick(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('YT', { Player });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('owns the constructed player even before readiness and ignores a late callback after unmount', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} />);
  const player = Player.last;
  expect(view.container.querySelector('#youtube-player-abcdefghijk')).toBeTruthy();
  expect(player.id).toBe('youtube-player-abcdefghijk');
  expect(player.options.playerVars).toEqual({ autoplay: 0, controls: 1, modestbranding: 1, rel: 0, origin: window.location.origin });
  expect(props.ref.current?.seekTo(2)).toBe(false);
  view.unmount();
  player.ready();
  tick(500);
  expect(player.destroy).toHaveBeenCalledOnce();
  expect(player.getCurrentTime).not.toHaveBeenCalled();
  expect(props.onDurationChange).not.toHaveBeenCalledWith(120);
});

it('uses the ready player immediately and reports time changes of at least half a second', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} />);
  const player = Player.last;
  player.ready();
  expect(props.onDurationChange).toHaveBeenCalledWith(120);
  act(() => { expect(props.ref.current?.seekTo(10)).toBe(true); });
  expect(player.seekTo).toHaveBeenCalledWith(10, true);
  expect(player.playVideo).toHaveBeenCalledOnce();
  expect(props.onTimeUpdate).toHaveBeenLastCalledWith(10);
  tick(100);
  props.onTimeUpdate.mockClear();
  player.current = 10.49;
  tick(100);
  expect(props.onTimeUpdate).not.toHaveBeenCalled();
  player.current = 10.5;
  tick(100);
  expect(props.onTimeUpdate).toHaveBeenCalledWith(10.5);
  view.unmount();
  player.getCurrentTime.mockClear();
  tick(2000);
  expect(player.getCurrentTime).not.toHaveBeenCalled();
});

it('replays only the latest queued seek once when the iframe becomes ready', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} playbackCommand={{ type: 'SEEK', time: 10 }} />);
  view.rerender(<YouTubePlayer {...props} playbackCommand={{ type: 'SEEK', time: 35 }} />);
  const player = Player.last;
  tick(100);
  expect(player.seekTo).not.toHaveBeenCalled();
  player.ready();
  tick(100);
  expect(player.seekTo.mock.calls).toEqual([[35, true]]);
  expect(props.onCommandExecuted).toHaveBeenCalledOnce();
});

it('advances through the topic sequence and pauses at the last boundary', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} playAllIndex={0} />);
  const player = Player.last;
  player.ready();
  tick(120);
  expect(player.seekTo).toHaveBeenLastCalledWith(10, true);
  player.current = 13;
  tick(100);
  expect(props.setPlayAllIndex).toHaveBeenCalledWith(1);
  view.rerender(<YouTubePlayer {...props} playAllIndex={1} playbackCommand={null} />);
  tick(120);
  expect(player.seekTo).toHaveBeenLastCalledWith(40, true);
  player.current = 43;
  tick(100);
  expect(props.setPlayAllIndex).toHaveBeenLastCalledWith(null);
  expect(player.pauseVideo).toHaveBeenCalledOnce();
  expect(player.seekTo.mock.calls).toEqual([[10, true], [40, true]]);
});

it('ignores a partial iframe API until seeking and the clock are available', () => {
  const props = setup();
  render(<YouTubePlayer {...props} playbackCommand={{ type: 'SEEK', time: 14 }} />);
  const player = Player.last;
  const { getCurrentTime, seekTo } = player;
  Object.assign(player, { seekTo: undefined, getCurrentTime: undefined });
  player.ready();
  expect(props.ref.current?.seekTo(2)).toBe(false);
  tick(250);
  expect(props.onCommandExecuted).not.toHaveBeenCalled();
  expect(props.onTimeUpdate).not.toHaveBeenCalled();
  Object.assign(player, { getCurrentTime, seekTo });
  tick(300);
  expect(player.seekTo.mock.calls).toEqual([[14, true]]);
  expect(props.onCommandExecuted).toHaveBeenCalledOnce();
  expect(player.getCurrentTime).toHaveBeenCalled();
});

it('cancels a scheduled transition when playback is stopped', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} playAllIndex={1} />);
  const player = Player.last;
  player.ready();
  tick(30);
  view.rerender(<YouTubePlayer {...props} playbackCommand={{ type: 'PAUSE' }} />);
  tick(120);
  expect(player.pauseVideo).toHaveBeenCalledOnce();
  expect(player.seekTo).not.toHaveBeenCalled();
  expect(props.onCommandExecuted).toHaveBeenCalledOnce();
});

it('follows saved citation reels only while the iframe reports playback', () => {
  const props = setup();
  const reel = { ...topics[0], segments: topics.flatMap(topic => topic.segments), isCitationReel: true };
  render(<YouTubePlayer {...props} selectedTopic={reel} />);
  const player = Player.last;
  player.ready();
  player.current = 13;
  tick(200);
  expect(player.seekTo).not.toHaveBeenCalled();
  act(() => player.options.events.onStateChange({ data: 1 }));
  tick(100);
  expect(player.seekTo.mock.calls).toEqual([[40, true]]);
  player.current = 43;
  tick(400);
  expect(player.pauseVideo).toHaveBeenCalledOnce();
});

it('restores an existing SDK listener and avoids creating abandoned players', () => {
  const previous = vi.fn();
  vi.stubGlobal('YT', undefined);
  vi.stubGlobal('onYouTubeIframeAPIReady', previous);
  const sdk = window as Window & { onYouTubeIframeAPIReady?: () => void };
  const view = render(<YouTubePlayer {...setup()} />);
  const ready = sdk.onYouTubeIframeAPIReady;
  view.unmount();
  expect(sdk.onYouTubeIframeAPIReady).toBe(previous);
  const player = Player.last;
  vi.stubGlobal('YT', { Player });
  ready!();
  expect(Player.last).toBe(player);
  document.querySelector('script[src="https://www.youtube.com/iframe_api"]')?.remove();
});

it('does not skip a reel when the iframe still reports the old position', () => {
  const props = setup();
  const view = render(<YouTubePlayer {...props} />);
  const player = Player.last;
  player.ready();
  player.current = 90;
  player.seekTo.mockImplementation(() => {});
  tick(80);
  view.rerender(<YouTubePlayer {...props} playAllIndex={0} />);
  tick(420);
  expect(player.seekTo).toHaveBeenCalledWith(10, true);
  expect(props.setPlayAllIndex).not.toHaveBeenCalled();
  expect(props.onTimeUpdate).toHaveBeenLastCalledWith(10);
  player.current = 10.3;
  tick(100);
  player.current = 13;
  tick(100);
  expect(props.setPlayAllIndex).toHaveBeenCalledWith(1);
});

it('a backwards citation seek keeps its new time until the iframe catches up', () => {
  const props = setup();
  const reel = { ...topics[1], segments: [...topics[1].segments, ...topics[0].segments], isCitationReel: true };
  render(<YouTubePlayer {...props} selectedTopic={reel} />);
  const player = Player.last;
  player.ready();
  player.seekTo.mockImplementation(() => {});
  player.current = 43;
  act(() => player.options.events.onStateChange({ data: 1 }));
  tick(300);
  expect(props.onTimeUpdate).toHaveBeenLastCalledWith(10);
  expect(player.pauseVideo).not.toHaveBeenCalled();
  player.current = 10.1;
  tick(100);
  player.current = 13;
  tick(100);
  expect(player.pauseVideo).toHaveBeenCalledOnce();
});

it('publishes the duration when the iframe first has metadata', () => {
  const props = setup();
  render(<YouTubePlayer {...props} />);
  const player = Player.last;
  player.getDuration = vi.fn().mockReturnValueOnce(0).mockReturnValue(120);
  player.ready();
  expect(props.onDurationChange).toHaveBeenLastCalledWith(0);
  act(() => player.options.events.onStateChange({ data: 1 }));
  expect(props.onDurationChange).toHaveBeenLastCalledWith(120);
});

it('clips progress markers to the video and omits intervals outside it', async () => {
  const { VideoProgressBar } = await import('@/components/video-progress-bar');
  const segments = [[-20, 5], [90, 180], [-40, -2], [105, 115], [30, 20]]
    .map(([start, end]) => ({ start, end, text: 'Caption' }));
  const { container } = render(<VideoProgressBar videoDuration={100} currentTime={0}
    topics={[{ ...topics[0], segments }]} selectedTopic={null} onSeek={vi.fn()} onTopicSelect={vi.fn()} />);
  const markers = container.querySelectorAll<HTMLElement>('.h-8.absolute');
  expect([...markers].map(({ style }) => [style.left, style.width])).toEqual([['0%', '5%'], ['90%', '10%']]);
});

it('retries Play All when the clock is ready before seekTo', () => {
  const props = setup();
  render(<YouTubePlayer {...props} playAllIndex={0} />);
  const player = Player.last;
  const { seekTo } = player;
  Object.assign(player, { seekTo: undefined });
  player.ready();
  tick(250);
  Object.assign(player, { seekTo });
  tick(200);
  expect(seekTo.mock.calls).toEqual([[10, true]]);
});

it('recovers the clock after a seek skips the entire clip between polls', () => {
  const props = setup();
  render(<YouTubePlayer {...props} playAllIndex={0} />);
  const player = Player.last;
  player.seekTo.mockImplementation(() => {});
  player.ready();
  tick(100);
  player.current = 15;
  tick(200);
  expect(props.setPlayAllIndex).not.toHaveBeenCalled();
  tick(5000);
  expect(props.setPlayAllIndex).toHaveBeenCalledWith(1);
  expect(props.onTimeUpdate).toHaveBeenCalledWith(15);
});
