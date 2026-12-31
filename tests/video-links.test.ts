import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { GET as callback } from '@/app/auth/callback/route';
import { POST as save } from '@/app/api/link-video/route';
import { POST as verify } from '@/app/api/verify-video-link/route';
import { POST as favorite } from '@/app/api/toggle-favorite/route';

const mocks = vi.hoisted(() => ({ saveVideo: vi.fn(), exchange: vi.fn(), cookie: undefined as string | undefined }));
vi.mock('@/lib/video-save-utils', () => ({ saveVideoWithoutHighlights: mocks.saveVideo }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => mocks.cookie && { value: mocks.cookie } }) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { exchangeCodeForSession: mocks.exchange, getUser: async () => ({ data: { user: { id: 'viewer' } } }) },
  from: (table: string) => supabase.from(table),
}) }));
afterEach(() => { mocks.cookie = undefined; });
let supabase: SupabaseClient;
vi.mock('@/lib/security-middleware', () => ({
  SECURITY_PRESETS: {},
  withUser: (handler: (req: Request, viewer: unknown) => Promise<Response>) => (request: Request) =>
    handler(request, { user: { id: 'viewer' }, supabase }),
}));

function fixture(failure: string) {
  const writes: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    const table = new URL(String(url)).pathname.split('/').pop();
    const action = init?.method + ' ' + table;
    if (init?.method !== 'GET') writes.push(action);
    if (failure === action) {
      return Response.json({ code: '57014', message: 'private diagnostics' }, { status: 500 });
    }
    if (failure === 'missing ' + table || (table === 'user_videos' && failure.startsWith('POST'))) {
      return Response.json([]);
    }
    return Response.json([{ id: table }]);
  };
  supabase = createClient('http://127.0.0.1:39487', 'local-fixture', {
    global: { fetch: transport }, auth: { persistSession: false, autoRefreshToken: false },
  });
  return writes;
}
const request = () => new NextRequest('http://localhost/api/library', {
  method: 'POST', body: JSON.stringify({ videoId: 'abcdefghijk', isFavorite: true }),
});

it.each([
  ['GET video_analyses', save], ['GET video_analyses', favorite], ['GET user_videos', verify],
  ['GET user_videos', save], ['GET profiles', save], ['PATCH user_videos', save], ['POST user_videos', verify],
] as const)('reports an outage on %s without a false success or another write', async (failure, run) => {
  const writes = fixture(failure);
  const response = await run(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', retryable: true });
  expect(writes).toEqual(failure.startsWith('GET') ? [] : [failure]);
});

it('reserves missing and setup responses for successful empty reads', async () => {
  fixture('missing video_analyses');
  expect((await verify(request())).status).toBe(404);
  fixture('missing profiles');
  expect(await (await save(request())).json()).toMatchObject({ error: 'User profile not ready' });
});

it('does not apply a queued favorite to a different account', async () => {
  const writes = fixture('');
  const response = await favorite(new NextRequest('http://localhost/api/toggle-favorite', {
    method: 'POST', body: JSON.stringify({ videoId: 'abcdefghijk', isFavorite: true, expectedUserId: 'first' }),
  }));
  expect(response.status).toBe(409);
  expect(writes).toEqual([]);
});

it('saves a video without highlights when its guest signs in', async () => {
  const writes = fixture('missing video_analyses');
  mocks.saveVideo.mockResolvedValue({ id: 'new-row' });
  const link = (body: object) => save(new NextRequest('http://localhost/api/link-video', { method: 'POST', body: JSON.stringify(body) }));
  const response = await link({ videoId: 'abcdefghijk', captionLanguage: 'es' });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ videoDbId: 'new-row' });
  expect(mocks.saveVideo).toHaveBeenCalledWith('abcdefghijk'); // Its default captions, whatever this person was reading.
  mocks.saveVideo.mockReset().mockResolvedValue({});
  writes.length = 0;
  expect((await link({ videoId: 'not a video' })).status).toBe(404);
  expect((await link({ videoId: 'abcdefghijk' })).status).toBe(404); // YouTube refused.
  expect(writes).toEqual([]);
});

const signIn = () => callback(new Request('http://localhost:3000/auth/callback?code=ok'));
it.each(['', 'missing video_analyses'])('returns from Google to the video, already in the library (%s)', async state => {
  const writes = fixture(state);
  mocks.cookie = 'abcdefghijk';
  mocks.exchange.mockResolvedValue({ error: null });
  mocks.saveVideo.mockResolvedValue({ id: 'new-row' });
  const response = await signIn();
  expect(new URL(response.headers.get('location')!).pathname).toBe('/analyze/abcdefghijk');
  expect(response.headers.get('set-cookie')).toMatch(/return_video=;/);
  expect(mocks.saveVideo).toHaveBeenCalledTimes(state ? 1 : 0);
  expect(writes).toEqual(['POST user_videos']);
});
it.each([undefined, '//evil.example', '../settings'])('returns home when no video is remembered (%s)', async value => {
  fixture('');
  mocks.cookie = value;
  mocks.exchange.mockResolvedValue({ error: null });
  expect(new URL((await signIn()).headers.get('location')!).pathname).toBe('/');
});
it('still opens the video when saving it fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture('GET video_analyses');
  mocks.cookie = 'abcdefghijk';
  mocks.exchange.mockResolvedValue({ error: null });
  expect((await signIn()).headers.get('location')).toMatch(/analyze.abcdefghijk$/);
});
