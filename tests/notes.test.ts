import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { DELETE, GET, POST } from '@/app/api/notes/route';
import { GET as allNotes } from '@/app/api/notes/all/route';

const db = vi.hoisted(() => ({
  auth: vi.fn(), limiter: vi.fn(), csrf: vi.fn(),
  user: { id: 'viewer' } as { id: string } | null,
  from: vi.fn(), eq: vi.fn(), insert: vi.fn(), delete: vi.fn(), video: true,
}));
vi.mock('@/lib/limiter-store', () => ({ limiterDecision: db.limiter }));
vi.mock('@/lib/audit-logger', () => ({
  AuditLogger: { logSecurityEvent: vi.fn(), logRateLimitExceeded: vi.fn() },
}));
vi.mock('@/lib/csrf-protection', () => ({
  getCSRFTokenFromCookie: () => 'test', validateCSRFToken: () => true, validateCSRF: db.csrf,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: db.auth },
    from: db.from,
  }),
}));

const videoId = '00000000-0000-4000-8000-000000000001';
const noteId = '00000000-0000-4000-8000-000000000002';
const youtubeId = 'abcdefghijk';
const row = {
  id: noteId, user_id: 'viewer', video_id: videoId, source: 'transcript', source_id: null, note_text: 'Saved quote',
  metadata: { transcript: { start: 5 } }, created_at: 'created', updated_at: 'updated',
  video_analyses: { youtube_id: youtubeId, title: 'A title', thumbnail_url: 'photo' },
};
const note = {
  id: noteId, userId: 'viewer', videoId, source: 'transcript', sourceId: null, text: 'Saved quote',
  metadata: row.metadata, createdAt: 'created', updatedAt: 'updated',
};
const request = (query = '', method = 'GET', body?: unknown) =>
  new NextRequest('http://localhost/api/notes' + query, { method, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  db.auth.mockImplementation(async () => ({ data: { user: db.user } }));
  db.limiter.mockResolvedValue({ allowed: true });
  db.csrf.mockResolvedValue({ valid: true });
  db.video = true;
  db.user = { id: 'viewer' };
  db.from.mockImplementation((table: string) => ({
    data: table === 'video_analyses' ? (db.video ? [{ id: videoId }] : []) : [row],
    select() { return this; },
    order() { return this; },
    overrideTypes() { return this; },
    limit() { return this; },
    eq: db.eq.mockReturnThis(),
    insert: db.insert.mockReturnThis(),
    delete: db.delete.mockReturnThis(),
    single() { return { data: row }; },
  }));
});

it.each(['?youtubeId=' + youtubeId, '?videoId=' + videoId])('reads the viewer’s notes using one identifier %s', async query => {
  const response = await GET(request(query));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ notes: [note] });
  expect(db.eq).toHaveBeenCalledWith('user_id', 'viewer');
  expect(db.eq).toHaveBeenCalledWith('video_id', videoId);
  expect(db.from.mock.calls.length).toBe(query.startsWith('?youtubeId') ? 2 : 1);
});

it('requires an identifier and returns an empty list for an unknown video', async () => {
  expect((await GET(request())).status).toBe(400);
  expect(db.from).not.toHaveBeenCalled();
  db.video = false;
  expect(await (await GET(request('?youtubeId=' + youtubeId))).json()).toEqual({ notes: [] });
  expect(db.from).not.toHaveBeenCalledWith('user_notes');
});

it('keeps the per-video and library note shapes consistent and scoped to the signed-in viewer', async () => {
  const query = '?videoId=' + videoId + '&youtubeId=' + youtubeId;
  expect(await (await GET(request(query))).json()).toEqual({ notes: [note] });
  expect(db.from).not.toHaveBeenCalledWith('video_analyses');
  const response = await allNotes(request('/all'));
  expect(await response.json()).toEqual({ notes: [{ ...note, video: { youtubeId, title: 'A title', thumbnailUrl: 'photo' } }] });
  expect(db.eq.mock.calls.filter(([name]) => name === 'user_id')).toEqual([['user_id', 'viewer'], ['user_id', 'viewer']]);
});

it('rejects a draft submitted after an account switch, before any database access', async () => {
  const payload = { youtubeId, source: 'transcript', text: 'Private draft', expectedUserId: 'first' };
  expect((await POST(request('', 'POST', payload))).status).toBe(409);
  expect(db.from).not.toHaveBeenCalled();
  expect((await POST(request('', 'POST', { ...payload, expectedUserId: 'viewer' }))).status).toBe(201);
});

it.each(['bad_jwt', 'session_expired', 'refresh_token_not_found'])('rejects %s as signed out without allowing guest work', async code => {
  db.auth.mockResolvedValue({ data: { user: null }, error: { code } });
  const { requestUser } = await import('@/lib/request-identity');
  const { createClient } = await import('@/lib/supabase/server');
  expect((await GET(request('?youtubeId=' + youtubeId))).status).toBe(401);
  await expect(requestUser(await createClient())).rejects.toMatchObject({ dependency: 'auth' });
  expect(db.from).not.toHaveBeenCalled();
});

it('creates and removes notes using the authenticated user', async () => {
  const response = await POST(request('', 'POST', { youtubeId, source: 'transcript', text: 'Saved quote', userId: 'other' }));
  expect(response.status).toBe(201);
  expect(db.insert).toHaveBeenCalledWith({ user_id: 'viewer', video_id: videoId, note_text: note.text, source: 'transcript', source_id: null, metadata: {} });
  expect(await response.json()).toEqual({ note });
  expect((await DELETE(request('', 'DELETE', { noteId }))).status).toBe(200);
  expect(db.eq).toHaveBeenCalledWith('id', noteId);
  expect(db.eq).toHaveBeenCalledWith('user_id', 'viewer');
});

it('rejects anonymous requests before reading or changing any notes', async () => {
  db.user = null;
  for (const endpoint of [GET, POST, DELETE, allNotes]) {
    expect((await endpoint(request())).status).toBe(401);
  }
  expect(db.from).not.toHaveBeenCalled();
});

it('checks the same viewer for authentication, rate limiting, and the database filter', async () => {
  const response = await GET(request('?videoId=' + videoId));
  expect(response.status).toBe(200);
  expect(db.auth).toHaveBeenCalledTimes(1);
  expect(db.limiter).toHaveBeenCalledWith('ratelimit:/api/notes:user:viewer', 'user:viewer', 60000, 60, true);
  expect(db.eq).toHaveBeenCalledWith('user_id', 'viewer');
});

it('requires a valid CSRF token and enforces rate limits before writes', async () => {
  db.csrf.mockResolvedValue({ valid: false, error: 'invalid' });
  expect((await DELETE(request('', 'DELETE', { noteId }))).status).toBe(403);
  db.limiter.mockResolvedValue({ allowed: false, remaining: 0, resetAt: new Date(), retryAfter: 8 });
  const denied = await DELETE(request('', 'DELETE', { noteId }));
  expect(denied.status).toBe(429);
  expect(denied.headers.get('retry-after')).toBe('8');
  expect(db.from).not.toHaveBeenCalled();
});

it('retains signed-in request checks with narrower video and billing presets', async () => {
  const { withUser, SECURITY_PRESETS } = await import('@/lib/security-middleware');
  const { NextResponse } = await import('next/server');
  const action = vi.fn(async () => NextResponse.json({}));
  db.csrf.mockResolvedValue({ valid: false, error: 'Invalid CSRF token' });
  for (const preset of [SECURITY_PRESETS.VIDEO, SECURITY_PRESETS.BILLING]) {
    expect((await withUser(action, preset)(request('', 'POST', {}))).status).toBe(403);
  }
  expect(db.limiter).toHaveBeenCalledTimes(2);
  expect(db.csrf).toHaveBeenCalledTimes(2);
  expect(action).not.toHaveBeenCalled();
});

it.each(['DELETE', 'POST'])('checks the actual byte count for %s when the size header is missing', async method => {
  const { withUser } = await import('@/lib/security-middleware');
  const { NextResponse } = await import('next/server');
  const action = vi.fn(async (req: NextRequest) => NextResponse.json(await req.json()));
  const handle = withUser(action, { maxBodySize: 8 });
  expect((await handle(request('', method, '😊😊'))).status).toBe(413);
  expect(action).not.toHaveBeenCalled();
  expect(await (await handle(request('', method, '😊'))).json()).toBe('😊');
  expect(action).toHaveBeenCalledOnce();
});

it('lets a busy hour of notes through', async () => {
  const used = new Map<string, number>();
  db.limiter.mockImplementation(async (key: string, _: string, windowMs: number, max: number) => {
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    // Two actions a minute: only a limit longer than a minute can add up.
    return { allowed: (windowMs > 60_000 ? count : 2) <= max, remaining: 0, resetAt: new Date() };
  });
  for (let i = 0; i < 60; i++) {
    expect((await POST(request('', 'POST', { youtubeId, source: 'custom', text: 'Thought' }))).status).toBe(201);
    expect((await GET(request('?youtubeId=' + youtubeId))).status).toBe(200);
  }
});
