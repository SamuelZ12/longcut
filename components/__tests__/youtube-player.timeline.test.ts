import test from 'node:test';
import assert from 'node:assert/strict';

import { getYouTubePlayerElementId, getYouTubePlayerVars } from '@/components/youtube-player';
import { normalizeDensityBuckets } from '@/components/video-progress-bar';

test('getYouTubePlayerVars includes origin when available', () => {
  assert.deepEqual(getYouTubePlayerVars('http://localhost:3001'), {
    autoplay: 0,
    controls: 1,
    modestbranding: 1,
    rel: 0,
    origin: 'http://localhost:3001',
  });
});

test('getYouTubePlayerElementId scopes the iframe container to the video', () => {
  assert.equal(getYouTubePlayerElementId('abc123'), 'youtube-player-abc123');
  assert.equal(getYouTubePlayerElementId('video_with_symbols'), 'youtube-player-video_with_symbols');
});

test('normalizeDensityBuckets handles zero-density timelines', () => {
  assert.deepEqual(normalizeDensityBuckets([0, 0, 0]), [0, 0, 0]);
  assert.deepEqual(normalizeDensityBuckets([0, 2, 4]), [0, 0.5, 1]);
});
