// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { clearCSRFToken, csrfFetch, getCSRFToken } from '@/lib/csrf-client';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearCSRFToken();
  vi.unstubAllGlobals();
});

it('shares a token lookup and preserves the new response token', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'first' } }))
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'rotated' } }));
  vi.stubGlobal('fetch', fetcher);
  expect(await Promise.all([getCSRFToken(), getCSRFToken()])).toEqual(['first', 'first']);
  await csrfFetch.post('/local', { value: 1 });
  expect(await getCSRFToken()).toBe('rotated');
  expect(fetcher).toHaveBeenCalledTimes(2);
  const request = fetcher.mock.calls[1][1];
  expect(new Headers(request.headers).get('X-CSRF-Token')).toBe('first');
  expect(request.credentials).toBe('include');
});

it('retries only a token error once and leaves the response readable', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'first' } }))
    .mockResolvedValueOnce(Response.json({ error: 'CSRF error' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'second' } }))
    .mockResolvedValueOnce(Response.json({ error: 'CSRF still invalid' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ error: 'Access denied' }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const response = await csrfFetch.delete('/local');
  expect(await response.json()).toEqual({ error: 'CSRF still invalid' });
  expect(new Headers(fetcher.mock.calls[3][1].headers).get('X-CSRF-Token')).toBe('second');
  expect(await (await csrfFetch.post('/local')).json()).toEqual({ error: 'Access denied' });
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it('lets one waiting request cancel without abandoning another request for the same token', async () => {
  const shared = Promise.withResolvers<Response>();
  const fetcher = vi.fn().mockReturnValueOnce(shared.promise).mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const first = new AbortController();
  const abandoned = csrfFetch.post('/abandoned', {}, { signal: first.signal });
  const other = csrfFetch.post('/other', {});
  first.abort();
  const status = await Promise.race([
    abandoned.then(() => 'sent', () => 'cancelled'),
    new Promise(resolve => setTimeout(() => resolve('stalled'), 20)),
  ]);
  shared.resolve(Response.json({}, { headers: { 'X-CSRF-Token': 'token' } }));
  await other;
  expect(status).toBe('cancelled');
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/csrf-token', '/other']);
});

it('lets the next attempt recover from a stalled token endpoint', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const fetcher = vi.fn().mockReturnValueOnce(new Promise(() => {}))
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'fresh' } }));
  vi.stubGlobal('fetch', fetcher);
  const lookup = getCSRFToken();
  await vi.advanceTimersByTimeAsync(10_000);
  void getCSRFToken();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await lookup).toBeNull();
  expect(await getCSRFToken()).toBe('fresh');
});

it('leaves a structured access denial intact without retrying', async () => {
  const body = { error: { code: 'denied' } };
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'token' } }))
    .mockResolvedValueOnce(Response.json(body, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  expect(await (await csrfFetch.post('/local')).json()).toEqual(body);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('omits nullable read fields when saving a note', async () => {
  const { saveNote } = await import('@/lib/notes-client');
  const fetcher = vi.fn()
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'token' } }))
    .mockResolvedValueOnce(Response.json({ note: {} }));
  vi.stubGlobal('fetch', fetcher);
  const note = { youtubeId: 'abcdefghijk', source: 'custom', text: 'Thought' } as const;
  await saveNote({ ...note, sourceId: null, metadata: null });
  expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body)).toEqual(note);
});

it('reports a missing enhancement for a null JSON response', async () => {
  const { enhanceNoteQuote } = await import('@/lib/notes-client');
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'token' } }))
    .mockResolvedValueOnce(Response.json(null)));
  await expect(enhanceNoteQuote('selection')).rejects.toThrow('Enhancement returned no text');
});

it('does not send a tokenless write after the token lookup times out', async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const fetcher = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(Response.json({}));
  vi.stubGlobal('fetch', fetcher);
  const outcome = csrfFetch.post('/save', { note: 'Typed text' }).catch(error => error);
  await vi.advanceTimersByTimeAsync(10_001);
  expect(await outcome).toMatchObject({ message: 'Invalid or missing CSRF token' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('does not replace a newer response token with a late lookup', async () => {
  const lookup = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(lookup.promise)
    .mockResolvedValueOnce(Response.json({}, { headers: { 'X-CSRF-Token': 'new' } })));
  const waiting = getCSRFToken();
  await csrfFetch.get('/local');
  lookup.resolve(new Response(null, { status: 500 }));
  expect(await waiting).toBe('new');
  expect(await getCSRFToken()).toBe('new');
});

it('shares one refresh across simultaneous rejections of a stale token', async () => {
  let lookups = 0;
  const fresh = Promise.withResolvers<Response>();
  const fetcher = vi.fn(async (url, init) => {
    if (url === '/api/csrf-token') return ++lookups === 1
      ? Response.json({}, { headers: { 'X-CSRF-Token': 'old' } }) : fresh.promise;
    return new Headers(init.headers).get('X-CSRF-Token') === 'old'
      ? Response.json({ error: 'CSRF error' }, { status: 403 }) : Response.json({});
  });
  vi.stubGlobal('fetch', fetcher);
  const requests = Promise.all([csrfFetch.post('/a', {}), csrfFetch.post('/b', {})]);
  await vi.waitFor(() => expect(lookups).toBeGreaterThan(1));
  fresh.resolve(Response.json({}, { headers: { 'X-CSRF-Token': 'new' } }));
  expect((await requests).map(r => r.status)).toEqual([200, 200]);
  expect(lookups).toBe(2);
});
