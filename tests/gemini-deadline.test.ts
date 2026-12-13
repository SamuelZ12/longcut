import { afterEach, expect, it, vi } from 'vitest';
import { createGeminiAdapter } from '@/lib/ai-providers/gemini-adapter';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([true, false])('aborts at the Gemini deadline when the transport honors cancellation (%s)', async honorsAbort => {
  vi.useFakeTimers();
  vi.stubEnv('GEMINI_API_KEY', 'test-only');
  const request = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_, reject) => {
    if (honorsAbort) init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  vi.stubGlobal('fetch', request);
  const reply = createGeminiAdapter().generate({ prompt: 'fixture', timeoutMs: 15000 });
  const failure = expect(reply).rejects.toThrow('Gemini API error (timeout): Request timeout');
  await vi.advanceTimersByTimeAsync(14999);
  expect(request).toHaveBeenCalledOnce();
  const signal = request.mock.calls[0][1]?.signal;
  expect(signal?.aborted).not.toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  await failure;
  expect(signal?.aborted).toBe(true);
  expect(request).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('clears the Gemini deadline when a reply arrives first', async () => {
  vi.useFakeTimers();
  vi.stubEnv('GEMINI_API_KEY', 'test-only');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    candidates: [{ content: { parts: [{ text: 'Answer' }] } }],
  })));
  const reply = await createGeminiAdapter().generate({ prompt: 'fixture', timeoutMs: 15000 });
  expect(reply.content).toBe('Answer');
  expect(vi.getTimerCount()).toBe(0);
});
