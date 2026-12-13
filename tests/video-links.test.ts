import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST as save } from '@/app/api/link-video/route';
import { POST as verify } from '@/app/api/verify-video-link/route';
import { POST as favorite } from '@/app/api/toggle-favorite/route';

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
