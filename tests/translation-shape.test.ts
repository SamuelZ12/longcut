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

const number = (rows: string[]) => rows.map((row, i) => `[OUTPUT_${i}]${row}[/OUTPUT_${i}]`).join('');
const inputs = (prompt: string) => [...prompt.matchAll(/\[INPUT_(\d+)\]\n([\s\S]*?)\n\[\/INPUT_\1\]/g)].map(([, , text]) => text);

it('asks again for an unnumbered reply with an ambiguous count', async () => {
  model.mockImplementationOnce(async () => 'uno<<<TRANSLATION>>>tres').mockImplementation(async prompt => number(inputs(prompt).map(text => 'es ' + text)));
  expect(await translated(['one', 'two', 'three'])).toEqual(['es one', 'es two', 'es three']);
});

it.each([
  ['answers with an apology', async () => "I'm sorry, but I can't help with that."],
  ['returns a content error', async () => { throw Object.assign(new Error('invalid_prompt'), { status: 400 }); }],
])('fails only the refused line when the model %s', async (_, refuse) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const texts = Array.from({ length: 36 }, (_, index) => 'row ' + index);
  for (const bad of [0, 17, 34]) {
    model.mockReset().mockImplementation(async prompt => inputs(prompt).includes(`row ${bad}`) ? refuse() : number(inputs(prompt).map(text => 'es ' + text)));
    expect(await translated(texts)).toEqual(texts.map((text, i) => i === bad ? null : 'es ' + text));
    // One more request translates the next group.
    expect(model.mock.calls.length).toBeLessThanOrEqual(17);
  }
});

it('stops after 16 requests when every line of a group is refused', async () => {
  model.mockResolvedValue('No.');
  expect(await translated(Array(35).fill('row'))).toEqual(Array(35).fill(null));
  expect(model).toHaveBeenCalledTimes(16);
});

it('does not split a group when the provider is down', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  model.mockRejectedValue(new Error('Offline'));
  expect(await translated(Array(35).fill('row'))).toEqual(Array(35).fill(null));
  expect(model).toHaveBeenCalledTimes(3);
});

it('never takes an unnumbered apology for the translation of a single line', async () => {
  model.mockResolvedValue("I'm sorry, but I can't help with that.");
  expect(await translated(['one'])).toEqual([null]);
  expect(model).toHaveBeenCalledTimes(3);
});

it('reports a line as failed when no attempt translates it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  model.mockResolvedValueOnce('[OUTPUT_0]uno[/OUTPUT_0][OUTPUT_0]uno[/OUTPUT_0]').mockRejectedValue(new Error('Offline'));
  expect(await translated(['one', 'two', ' '])).toEqual(['uno', null, ' ']);
  expect(model).toHaveBeenCalledTimes(4);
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
