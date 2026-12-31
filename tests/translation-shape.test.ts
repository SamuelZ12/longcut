import { beforeEach, expect, it, vi } from 'vitest';
import { generateAIResponse } from '@/lib/ai-client';
import { translateBatch } from '@/lib/translation';

vi.mock('@/lib/ai-client', () => ({ generateAIResponse: vi.fn() }));
const model = vi.mocked(generateAIResponse);
beforeEach(() => { model.mockReset(); });

async function translated(texts: string[]) {
  vi.useFakeTimers();
  try {
    const result = translateBatch(texts, 'es');
    await vi.runAllTimersAsync();
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

it('asks again for an unnumbered reply with an ambiguous count, then reports every line as failed', async () => {
  model.mockResolvedValueOnce('uno<<<TRANSLATION>>>tres').mockResolvedValueOnce('uno<<<TRANSLATION>>>dos<<<TRANSLATION>>>tres');
  expect(await translated(['one', 'two', 'three'])).toEqual(['uno', 'dos', 'tres']);
  expect(model).toHaveBeenCalledTimes(2);
  model.mockReset().mockResolvedValue('uno<<<TRANSLATION>>>tres');
  expect(await translated(['one', 'two', 'three'])).toEqual([null, null, null]);
  expect(model).toHaveBeenCalledTimes(3);
});

it('keeps the next 35-line chunk aligned when the first one fails', async () => {
  const texts = Array.from({ length: 36 }, (_, index) => 'row ' + index);
  model.mockImplementation(async prompt => prompt.includes('row 35') ? '[OUTPUT_0]última[/OUTPUT_0]' : 'short reply');
  expect(await translated(texts)).toEqual([...Array(35).fill(null), 'última']);
  expect(model).toHaveBeenCalledTimes(4);
});

it('reports a line as failed when no attempt translates it', async () => {
  model.mockResolvedValueOnce('[OUTPUT_0]uno[/OUTPUT_0][OUTPUT_0]uno[/OUTPUT_0]').mockRejectedValue(new Error('Offline'));
  expect(await translated(['one', 'two', ' '])).toEqual(['uno', null, ' ']);
  expect(model).toHaveBeenCalledTimes(3);
});

it('requests only missing indexed lines and respects an intentionally empty output', async () => {
  model.mockResolvedValueOnce('[OUTPUT_2][/OUTPUT_2][OUTPUT_0]uno[/OUTPUT_0]')
    .mockResolvedValueOnce('[OUTPUT_0]dos[/OUTPUT_0]');
  expect(await translateBatch(['one', 'two', ''], 'es')).toEqual(['uno', 'dos', '']);
  expect(model).toHaveBeenCalledTimes(2);
  expect(model.mock.calls[1][0]).toContain('[INPUT_0]\ntwo\n[/INPUT_0]');
  expect(model.mock.calls[1][1]?.metadata).toMatchObject({ textCount: 1, attempt: 2 });
});

it.each(['uno<<<TRANSLATION>>>dos', 'uno\n\ndos', 'TEXT 0:\nuno\nTEXT 1:\ndos'])(
  'preserves exact legacy batches in %s', async reply => {
    model.mockResolvedValueOnce(reply);
    expect(await translateBatch(['one', 'two'], 'es')).toEqual(['uno', 'dos']);
  }
);

it.each(['[OUTPUT_1]uno[/OUTPUT_1]', '[OUTPUT_0]uno'])('does not display a malformed numbered reply %s', async reply => {
  vi.useFakeTimers();
  try {
    model.mockResolvedValueOnce(reply).mockResolvedValueOnce('[OUTPUT_0]uno[/OUTPUT_0]');
    const result = translateBatch(['one'], 'es');
    await vi.runAllTimersAsync();
    expect(await result).toEqual(['uno']);
    expect(model).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps six route workers within six simultaneous model calls', async () => {
  let peak = 0, active = 0;
  model.mockImplementation(async (_prompt, options) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return Array.from({ length: Number(options?.metadata?.textCount) },
      (_, i) => '[OUTPUT_' + i + ']ok[/OUTPUT_' + i + ']').join('');
  });
  const result = await Promise.all(Array.from({ length: 6 }, () => translateBatch(Array(100).fill('a'), 'es')));
  expect(result.flat()).toEqual(Array(600).fill('ok'));
  expect(model).toHaveBeenCalledTimes(18);
  expect(peak).toBeLessThanOrEqual(6);
});

it('stops the remaining model groups after the caller leaves', async () => {
  const controller = new AbortController();
  model.mockImplementation(async () => {
    controller.abort(new Error('viewer left'));
    return '[OUTPUT_0]before[/OUTPUT_0]';
  });
  await expect(translateBatch(Array(100).fill('one'), 'es', undefined, controller.signal)).rejects.toThrow('viewer left');
  expect(model).toHaveBeenCalledOnce();
});

it('keeps source words when a numbered translation comes back empty', async () => {
  model.mockResolvedValueOnce('[OUTPUT_0] [/OUTPUT_0][OUTPUT_1]dos[/OUTPUT_1]');
  expect(await translateBatch(['one', 'two'], 'es')).toEqual(['one', 'dos']);
});

it('does not swap captions in an out-of-order labeled reply', async () => {
  model.mockResolvedValueOnce('TEXT 1:\ndos\nTEXT 0:\nuno');
  expect(await translateBatch(['one', 'two'], 'es')).toEqual(['uno', 'dos']);
});

it('preserves multiline bodies and ignores out-of-bounds legacy labels', async () => {
  model.mockResolvedValueOnce('TEXT 1:\ndos\nTEXT 3:\ncuatro\nTEXT 0:\nuno\notra línea');
  expect(await translateBatch(['one', 'two'], 'es')).toEqual(['uno\notra línea', 'dos']);
});
