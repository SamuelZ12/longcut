import { afterEach, expect, it, vi } from 'vitest';
import { fetchYouTubeTranscript } from '@/lib/youtube-transcript-provider';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const automatic = { baseUrl: 'https://example.invalid/fi', languageCode: 'fi', kind: 'asr' };

function read(tracks: unknown[], xml = '<p t="1000" d="1250">Hello.</p>') {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/watch')) return new Response('');
    if (url.includes('/player')) return Response.json({
      captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } },
    });
    return new Response(xml);
  }));
  return fetchYouTubeTranscript('abcdefghijk', 'fi');
}

it('does not mistake Filipino for Finnish', async () => {
  const result = await read([{ languageCode: 'fil', baseUrl: 'https://example.invalid/fil' }, automatic]);
  expect(result?.language).toBe('fi');
});

it('ignores an invalid track beside a valid one', async () => {
  const result = await read([null, { languageCode: null }, automatic]);
  expect(result?.language).toBe('fi');
});

it('excludes invalid times before returning a direct track', async () => {
  const result = await read([automatic], '<p t="-1">a</p><p t="4" d="Infinity">b</p><p t="bad">c</p><p t="5">d</p>');
  expect(result?.segments).toEqual([{ text: 'd', start: 0.005, duration: 0 }]);
});

it('tries another free client after malformed Android track metadata', async () => {
  let calls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.includes('/watch')) return new Response('{"INNERTUBE_API_KEY":"test"}');
    if (url.includes('/player')) return Response.json({
      captions: { playerCaptionsTracklistRenderer: { captionTracks: ++calls === 1 ? {} : [automatic] } },
    });
    return new Response('<p t="0">Hello.</p>');
  }));
  const result = await fetchYouTubeTranscript('abcdefghijk', 'fi');
  expect(result?.language).toBe('fi');
  expect(calls).toBe(2);
});
