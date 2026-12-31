import { expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as cache } from '@/app/api/check-video-cache/route';
import { POST as update } from '@/app/api/update-video-analysis/route';
import { POST as unsubscribe } from '@/app/api/newsletter/unsubscribe/route';
import { GET, POST, DELETE } from '@/app/api/notes/route';

const database = vi.hoisted(() => vi.fn(() => { throw Error('unexpected database access'); }));
const denied = vi.hoisted(() => () => { throw Error('writes must use the service role'); });
vi.mock('@/lib/supabase/server', () => ({ createClient: database }));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => ({ from: database, rpc: database }) }));
vi.mock('@/lib/security-middleware', () => ({
  SECURITY_PRESETS: {},
  withSecurity: (handler: unknown) => handler,
  withUser: (handler: (req: Request, viewer: unknown) => Promise<Response>) => (request: Request) =>
    handler(request, { user: { id: 'viewer' }, supabase: { from: denied, rpc: denied } }),
}));

const send = (body: string) => new NextRequest('http://localhost/api/test', { method: 'POST', body });

it.each(['', '{bad', 'null', '[]'])('bad inputs return 400 without database access for %s', async body => {
  for (const route of [cache, update, unsubscribe, POST, DELETE]) {
    expect((await route(send(body))).status).toBe(400);
  }
  expect(database).not.toHaveBeenCalled();
});

it('validates request fields before looking up records', async () => {
  expect((await cache(send('{"url":42}'))).status).toBe(400);
  expect((await unsubscribe(send('{"userId":"bad"}'))).status).toBe(400);
  expect((await GET(new NextRequest('http://localhost/api/notes?videoId=bad'))).status).toBe(400);
  expect(database).not.toHaveBeenCalled();
});

it.each([{ summary: true }, { summary: { content: 1 } }, { suggestedQuestions: {} }, { suggestedQuestions: ['OK', 1] }])(
  'rejects a malformed analysis patch before writing %j', async fields => {
    const response = await update(send(JSON.stringify({ videoId: 'abcdefghijk', ...fields })));
    expect(response.status).toBe(400);
    expect(database).not.toHaveBeenCalled();
  },
);

it.each([{ summary: null }, { summary: { content: 'Older summary' } }, { suggestedQuestions: ['Why?'] }])(
  'allows partial analysis patches and surfaces a rejected query %j', async fields => {
    await expect(update(send(JSON.stringify({ videoId: 'abcdefghijk', ...fields }))))
      .rejects.toMatchObject({ dependency: 'analysis-update' });
    expect(database).toHaveBeenLastCalledWith('update_video_analysis_secure', {
      p_youtube_id: 'abcdefghijk', p_user_id: 'viewer',
      p_summary: 'summary' in fields ? fields.summary : null,
      p_suggested_questions: 'suggestedQuestions' in fields ? fields.suggestedQuestions : null,
    });
  },
);

it('stops at the caption count boundary or the first invalid row', async () => {
  const { hasCaptions } = await import('@/lib/validation');
  const unread = { get text(): never { throw new Error('unnecessary validation'); } };
  expect(hasCaptions(Array(50001).fill(unread))).toBe(false);
  expect(hasCaptions([null, unread])).toBe(false);
});
