// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useTranslation } from '@/lib/hooks/use-translation';
import { TranslationBatcher } from '@/lib/translation-batcher';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('finishes pending translations on a language change without calling the provider or caching a fallback', async () => {
  vi.useFakeTimers();
  const cache = new Map<string, string>();
  const fetcher = vi.fn();
  const queue = new TranslationBatcher(20, 1000, cache, 3, 0, undefined, fetcher);
  const done = vi.fn();
  void queue.translate('old', 'k', 'fr').then(done);
  queue.clear();
  await vi.advanceTimersByTimeAsync(100);
  expect(done).toHaveBeenCalledExactlyOnceWith('old');
  expect(fetcher).not.toHaveBeenCalled();
  expect(cache.size).toBe(0);
});

it('never reuses a caption from another source track at the same time index', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body));
    return Response.json({ translations: body.texts.map((text: string) => 'es ' + text) });
  });
  const { result, rerender } = renderHook(track => useTranslation(fetcher, track), {
    initialProps: [{ start: 0, duration: 1, text: 'First' }],
  });
  async function read(text: string) {
    const translation = result.current.handleRequestTranslation(text, 'transcript:0:es', 'transcript', null, 'es');
    await act(async () => { await vi.advanceTimersByTimeAsync(25); });
    return translation;
  }
  expect(await read('First')).toBe('es First');
  expect(await read('First')).toBe('es First');
  expect(fetcher).toHaveBeenCalledOnce();
  rerender([{ start: 0, duration: 1, text: 'Second' }]);
  expect(await read('Second')).toBe('es Second');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('translates only missing captions for export, keeping row order and progress across batches', async () => {
  vi.useFakeTimers();
  const track = Array.from({ length: 204 }, (_, index) => ({ start: index, duration: 1, text: String(index) }));
  const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const { texts } = JSON.parse(String(options?.body));
    return Response.json({ translations: texts.map((text: string) => 'es ' + text) });
  });
  const { result } = renderHook(() => useTranslation(fetcher, track));
  const visible = result.current.handleRequestTranslation('15', 'transcript:15:es', 'transcript', null, 'es');
  await vi.advanceTimersByTimeAsync(25);
  expect(await visible).toBe('es 15');
  fetcher.mockClear();
  const progress = vi.fn();
  const expected = track.map(row => 'es ' + row.text);
  expect(await result.current.translateTranscript('es', null, progress)).toEqual(expected);
  const sent = fetcher.mock.calls.map(([, options]) => JSON.parse(String(options?.body)).texts);
  expect(sent.map(group => group.length)).toEqual([100, 100, 3]);
  expect(sent.flat()).not.toContain('15');
  expect(progress).toHaveBeenLastCalledWith(203, 203);
  expect(await result.current.translateTranscript('es', null, progress)).toEqual(expected);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('retains previously translated captions when a different lookup fails', async () => {
  vi.useFakeTimers();
  const track = Array.from({ length: 500 }, (_, index) => ({ start: index, duration: 1, text: String(index) }));
  const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const { texts } = JSON.parse(String(options?.body));
    if (texts.includes('label')) return new Response(null, { status: 500 });
    return Response.json({ translations: texts.map((text: string) => 'es ' + text) });
  });
  const { result } = renderHook(() => useTranslation(fetcher, track));
  await result.current.translateTranscript('es', null, vi.fn());
  const label = result.current.handleRequestTranslation('label', 'label:es', 'topic', null, 'es');
  const failure = expect(label).rejects.toThrow('500');
  await vi.advanceTimersByTimeAsync(25);
  await failure;
  const first = result.current.handleRequestTranslation('0', 'transcript:0:es', 'transcript', null, 'es');
  await vi.advanceTimersByTimeAsync(25);
  expect(await first).toBe('es 0');
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it('fails an export with untranslated lines, then asks only for those lines', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const track = Array.from({ length: 700 }, (_, start) => ({ start, duration: 1, text: String(start) }));
  let down = true;
  const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const { texts } = JSON.parse(String(options?.body)) as { texts: string[] };
    if (down && texts.includes('250')) return new Response(null, { status: 500 });
    return Response.json({ translations: texts.map(text => down && text === '7' ? null : 'es ' + text) });
  });
  const { result } = renderHook(() => useTranslation(fetcher, track));
  await expect(result.current.translateTranscript('es', null, vi.fn())).rejects.toThrow(/Try again/);
  down = false;
  fetcher.mockClear();
  expect(await result.current.translateTranscript('es', null, vi.fn())).toEqual(track.map(({ text }) => 'es ' + text));
  const sent = fetcher.mock.calls.flatMap(([, options]) => JSON.parse(String(options?.body)).texts);
  expect(sent).toContain('7');
  expect(sent).toContain('250');
  expect(sent).not.toContain('8');
});

it('gives a file with stuck lines marked, once a retry translates nothing more', async () => {
  const track = ['one', 'two', 'three'].map((text, start) => ({ start, duration: 1, text }));
  let stuck = ['two', 'three'];
  const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
    const { texts } = JSON.parse(String(options?.body)) as { texts: string[] };
    return Response.json({ translations: texts.map(text => stuck.includes(text) ? null : 'es ' + text) });
  });
  const { result } = renderHook(() => useTranslation(fetcher, track));
  const progress = vi.fn();
  const run = () => result.current.translateTranscript('es', null, progress);
  await expect(run()).rejects.toThrow('2 lines could not be translated');
  stuck = ['two'];
  // This retry gained a line, so another may finish the rest.
  await expect(run()).rejects.toThrow('1 line could not be translated');
  expect(await run()).toEqual(['es one', '[Not translated] two', 'es three']);
  expect(progress).toHaveBeenLastCalledWith(0, 1);
  // A marked line is never kept as a translation.
  stuck = [];
  expect(await run()).toEqual(['es one', 'es two', 'es three']);
});

it('never gives a file when nothing was translated', async () => {
  const track = [{ start: 0, duration: 1, text: 'one' }];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { result } = renderHook(() => useTranslation(async () => new Response(null, { status: 500 }), track));
  for (let i = 0; i < 3; i++) await expect(result.current.translateTranscript('es', null, vi.fn())).rejects.toThrow(/no file was made/);
});

it('shows which visible captions failed and keeps the translated ones', async () => {
  vi.useFakeTimers();
  const cache = new Map<string, string>();
  const notify = vi.fn();
  const fetcher = vi.fn().mockResolvedValue(Response.json({ translations: ['uno', null] }));
  const queue = new TranslationBatcher(10, 10, cache, 0, 0, notify, fetcher);
  const results = Promise.allSettled([queue.translate('one', 'a', 'es'), queue.translate('two', 'b', 'es')]);
  await vi.advanceTimersByTimeAsync(20);
  expect(await results).toMatchObject([{ status: 'fulfilled', value: 'uno' }, { status: 'rejected' }]);
  expect([...cache]).toEqual([['a', 'uno']]);
  expect(notify).toHaveBeenCalledOnce();
});

it('never sends a preset from the previous target language during a switch', async () => {
  const { useTranslatedLabels } = await import('@/lib/hooks/use-translated-labels');
  const defaults = { preset: 'Explain' };
  const key = () => 'test';
  const pending = Promise.withResolvers<string>();
  const fr = async () => 'Expliquer';
  const es = () => pending.promise;
  const { result, rerender } = renderHook(language =>
    useTranslatedLabels(defaults, language, language === 'fr' ? fr : es, key), { initialProps: 'fr' });
  await act(async () => {});
  expect(result.current.preset).toBe('Expliquer');
  rerender('es');
  expect(result.current.preset).toBe('Explain');
  await act(async () => { pending.resolve('Explicar'); });
  expect(result.current.preset).toBe('Explicar');
});

it('cancels pending retries immediately without caching or warning when the language changes', async () => {
  vi.useFakeTimers();
  const cache = new Map<string, string>();
  const notify = vi.fn();
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
    .mockResolvedValue(Response.json({ translations: ['uno'] }));
  const queue = new TranslationBatcher(10, 10, cache, 3, 0, notify, fetcher);
  const old = queue.translate('one', 'old', 'fr');
  await vi.advanceTimersByTimeAsync(20);
  queue.clear();
  const current = queue.translate('one', 'new', 'es');
  await vi.advanceTimersByTimeAsync(20);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(await old).toBe('one');
  expect(await current).toBe('uno');
  await vi.advanceTimersByTimeAsync(61000);
  expect([...cache]).toEqual([['new', 'uno']]);
  expect(notify).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('settles a cleared request even if the old transport ignores cancellation', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const cache = new Map<string, string>();
  const fetcher = vi.fn().mockReturnValue(pending.promise);
  const queue = new TranslationBatcher(1, 1, cache, 3, 0, undefined, fetcher);
  const done = vi.fn();
  void queue.translate('one', 'old', 'fr').then(done);
  queue.clear();
  await vi.advanceTimersByTimeAsync(5);
  expect(done).toHaveBeenCalledWith('one');
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  pending.resolve(Response.json({ translations: ['un'] }));
  await vi.advanceTimersByTimeAsync(1);
  expect(cache.size).toBe(0);
});

it('bounds failed exports without starting the rest of a long video', async () => {
  const track = Array.from({ length: 6001 }, (_, start) => ({ start, duration: 1, text: String(start) }));
  const fetcher = vi.fn(async () => new Response(null, { status: 503 }));
  const { result } = renderHook(() => useTranslation(fetcher, track));
  await expect(result.current.translateTranscript('es', null, vi.fn())).rejects.toMatchObject({
    code: 'DEPENDENCY_UNAVAILABLE',
  });
  expect(fetcher.mock.calls.length).toBeLessThanOrEqual(6);
});

it('respects Retry-After when exporting and only reports finished rows', async () => {
  vi.useFakeTimers();
  const track = [{ start: 0, duration: 1, text: 'one' }];
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }))
    .mockResolvedValueOnce(Response.json({ translations: ['uno'] }));
  const { result } = renderHook(() => useTranslation(fetcher, track));
  const progress = vi.fn();
  const pending = result.current.translateTranscript('es', null, progress);
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenLastCalledWith(0, 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual(['uno']);
  expect(progress).toHaveBeenLastCalledWith(1, 1);
});
