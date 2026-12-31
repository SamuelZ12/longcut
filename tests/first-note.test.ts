import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/notes/route';

type Row = Record<string, unknown>;
const mocks = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[], changes: [] as { table: string; values: Record<string, unknown>; options?: unknown }[],
  rpc: vi.fn(), captions: vi.fn(), info: vi.fn(), limiter: vi.fn(),
}));
vi.mock('@/lib/limiter-store', () => ({ limiterDecision: mocks.limiter }));
vi.mock('@/lib/audit-logger', () => ({ AuditLogger: { logSecurityEvent: vi.fn(), logRateLimitExceeded: vi.fn() } }));
vi.mock('@/lib/csrf-protection', () => ({
  getCSRFTokenFromCookie: () => 'test', validateCSRFToken: () => true, validateCSRF: async () => ({ valid: true }),
}));
vi.mock('@/lib/youtube-transcript-provider', () => ({ fetchYouTubeTranscript: mocks.captions }));
vi.mock('@/lib/video-info-provider', () => ({ fetchYouTubeVideoInfo: mocks.info }));
// Just enough of the database: rows are matched on youtube_id, and writes are recorded.
const client = (server: boolean) => ({
  auth: { getUser: async () => ({ data: { user: { id: 'viewer' } } }) },
  rpc: (name: string, args: unknown) => Object.assign(Promise.resolve(mocks.rpc(name, args)), { abortSignal() { return this; } }),
  from: (table: string) => {
    let found: Row[] = table === 'video_analyses' ? mocks.rows : [];
    const write = (values: Row, options?: unknown) => {
      if (table === 'video_analyses' && !server) throw new Error('A viewer may not write shared videos');
      mocks.changes.push({ table, values, options });
      const saved = { id: `${table}-1`, ...values };
      if (table === 'video_analyses' && !mocks.rows.length) mocks.rows.push(saved);
      found = [saved];
      return query;
    };
    const query: any = {
      insert: write, upsert: write, select: () => query, order: () => query, limit: () => query,
      eq(column: string, value: unknown) { if (column === 'youtube_id') found = found.filter(row => row[column] === value); return query; },
      single: async () => ({ data: found[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: found[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => void) => resolve({ data: found, error: null }),
    };
    return query;
  },
});
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client(false) }));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => client(true) }));

const youtubeId = 'abcdefghijk';
const save = (fields: object = {}) => POST(new NextRequest('http://localhost/api/notes', {
  method: 'POST', body: JSON.stringify({ youtubeId, source: 'custom', text: 'A thought', ...fields }),
}));
const saved = (table: string) => mocks.changes.filter(change => change.table === table);
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.rows.length = mocks.changes.length = 0;
  mocks.limiter.mockResolvedValue({ allowed: true });
  mocks.rpc.mockReturnValue({ data: { state: 'miss' }, error: null });
  mocks.captions.mockResolvedValue({
    segments: [{ text: 'From YouTube.', start: 0, duration: 5 }], language: 'en', availableLanguages: ['en'], videoDuration: 90,
  });
  mocks.info.mockResolvedValue({ title: 'Real title', author: 'Author', thumbnail: 'photo' });
});

it('saves a new video with its first note, without charging or making it look analysed', async () => {
  const response = await save({ transcript: [{ text: 'Forged' }], title: 'Forged', topics: [{ title: 'Forged' }] });
  expect(response.status).toBe(201);
  expect(saved('video_analyses')).toEqual([{
    table: 'video_analyses', options: { onConflict: 'youtube_id', ignoreDuplicates: true },
    values: {
      youtube_id: youtubeId, title: 'Real title', author: 'Author', thumbnail_url: 'photo', duration: 90, topics: null,
      transcript: [expect.objectContaining({ text: 'From YouTube.' })], language: 'en', available_languages: ['en'],
    },
  }]);
  expect(saved('user_notes')).toMatchObject([{ values: { user_id: 'viewer', video_id: 'video_analyses-1', note_text: 'A thought' } }]);
  expect(mocks.rpc.mock.calls.filter(([name]) => !name.startsWith('transcript_cache'))).toEqual([]);
});
it('uses captions already fetched for the page before asking YouTube again', async () => {
  mocks.rpc.mockReturnValue({ error: null, data: { state: 'hit', payload: {
    outcome: 'success', transcript: [{ text: 'On screen.', start: 0, duration: 5 }], transcriptDuration: 5, language: 'en',
    isPartial: false, coverageRatio: 100, requestId: 'earlier',
  } } });
  expect((await save()).status).toBe(201);
  expect(mocks.captions).not.toHaveBeenCalled();
  expect(saved('video_analyses')[0].values.transcript).toMatchObject([{ text: 'On screen.' }]);
});
it('saves the default captions, not the language its first reader chose', async () => {
  expect((await save({ captionLanguage: 'es' })).status).toBe(201);
  expect(mocks.captions.mock.calls[0].slice(0, 2)).toEqual([youtubeId, undefined]);
  expect(mocks.rpc).toHaveBeenCalledWith('transcript_cache_read', { p_key: expect.stringContaining('null') });
});
it('leaves a saved video alone', async () => {
  mocks.rows.push({ id: 'theirs', youtube_id: youtubeId });
  expect((await save()).status).toBe(201);
  expect(saved('video_analyses')).toEqual([]);
  expect(saved('user_notes')).toMatchObject([{ values: { video_id: 'theirs' } }]);
});
it.each(['no captions', 'YouTube is down'])('says why when the video cannot be saved: %s', async reason => {
  if (reason === 'no captions') mocks.captions.mockResolvedValue(null);
  if (reason === 'YouTube is down') mocks.captions.mockRejectedValue(new Error('timeout'));
  const response = await save();
  expect(response.status).toBe(502);
  expect((await response.json()).error).toMatch(/couldn't save this video/);
  expect(mocks.changes).toEqual([]);
});

it('shows the normal limit message after too many new videos in an hour', async () => {
  const resetAt = new Date(Date.now() + 90_000);
  mocks.limiter.mockImplementation(async (key: string) => ({ allowed: !key.includes('save-video'), remaining: 0, resetAt, retryAfter: 90 }));
  const response = await save();
  expect(response.status).toBe(429);
  expect((await response.json()).message).toBe('Too many requests. Please try again in 90 seconds.');
  expect(mocks.changes).toEqual([]);
});
