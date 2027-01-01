import { afterEach, expect, test, vi } from 'vitest';
import { generateThemesFromTranscript, generateTopicsFromTranscript } from '@/lib/ai-processing';

const ask = vi.hoisted(() => vi.fn<typeof import('@/lib/ai-client').generateAIResponse>());
vi.mock('@/lib/ai-client', () => ({
  generateAIResponse: ask, askOneProvider: (_: string, ...rest: Parameters<typeof ask>) => ask(...rest),
}));

afterEach(() => { vi.unstubAllEnvs(); });
const captions = [
  { start: 0, duration: 10, text: 'Welcome.' },
  { start: 260, duration: 10, text: 'A second question.' },
  { start: 520, duration: 10, text: 'Closing thoughts.' },
];

test('a failed full pass keeps chunk order, selects from both ends, and preserves original candidates', async () => {
  const times = ['[00:00-00:10]', '[04:20-04:30]', '[08:40-08:50]'];
  const candidates = captions.map(({ text }, i) => ({ title: text, quote: { timestamp: times[i], text } }));
  ask.mockReset().mockResolvedValueOnce('[]');
  for (const item of candidates) ask.mockResolvedValueOnce(JSON.stringify([item, item]));
  ask.mockResolvedValueOnce('[{"candidateIndex":2,"title":"Chosen"}]')
    .mockResolvedValueOnce('[{"candidateIndex":1,"title":"Last"}]');

  const { topics, candidates: pool } = await generateTopicsFromTranscript(captions, {
    provider: 'gemini', includeCandidatePool: true,
  });
  expect(ask.mock.calls.map(([, options]) => options?.temperature)).toEqual([0.7, 0.6, 0.6, 0.6, 0.4, 0.4]);
  expect(topics.map(t => [t.title, t.duration, t.segments[0].start])).toEqual([['Chosen', 10, 260], ['Last', 10, 520]]);
  expect(pool?.map(item => item.title)).toEqual(captions.map(c => c.text));
});

test('themed requests never substitute generic highlights for missing matches', async () => {
  ask.mockReset().mockResolvedValue('[]');
  const result = await generateTopicsFromTranscript(captions, { provider: 'grok', theme: 'Weather' });
  expect(result.topics).toEqual([]);
  expect(ask.mock.calls[0][0]).toContain('Weather');
});

test.each(['[]', 'not JSON', null])('never invents highlights when no model returns any (%s)', async reply => {
  ask.mockReset();
  if (reply === null) ask.mockRejectedValue(new Error('All providers are down'));
  else ask.mockResolvedValue(reply);
  const result = await generateTopicsFromTranscript(captions, { provider: 'gemini', includeCandidatePool: true });
  expect(result).toMatchObject({ topics: [], candidates: [] });
});

test('theme suggestions keep distinct concepts first and defer related terms', async () => {
  ask.mockReset().mockResolvedValue('Options\n- Apples\n- Apple harvest\n- apples\n- Pears\n- Something with four words\n- Winter');
  expect(await generateThemesFromTranscript(captions)).toEqual(['Apples', 'Pears', 'Winter', 'Apple harvest']);
});

test('a caption longer than the chunk step can anchor only one request', async () => {
  for (const key of ['XAI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, '');
  let reads = 0;
  const caption = {
    text: 'An entire recording.',
    start: 0,
    get duration() {
      // Bound the regression so a stuck cursor fails the test without exhausting memory.
      if (++reads > 100) throw new Error('Chunk cursor stalled');
      return 2100;
    },
  };
  ask.mockReset().mockResolvedValue('[]');
  await generateTopicsFromTranscript([caption], { provider: 'gemini', mode: 'fast' });
  expect(reads).toBeLessThan(100);
  expect(ask.mock.calls.filter(([prompt]) => prompt.includes('<transcriptChunk>'))).toHaveLength(1);
});

test('chunks include interior captions after a long silence', async () => {
  ask.mockReset().mockResolvedValue('[]');
  const source = [0, 600, 620, 900].map(start => ({ start, duration: 10, text: 'Line ' + start }));
  await generateTopicsFromTranscript(source, { provider: 'gemini' });
  const prompts = ask.mock.calls.filter(([, options]) => options?.temperature === 0.6);
  for (const { text } of source) expect(prompts.some(([prompt]) => prompt.includes(text))).toBe(true);
});

test('a malformed timestamp cannot escape validation and break playback', async () => {
  ask.mockReset().mockResolvedValue('[{"title":"Broken","quote":{"text":"Welcome.","timestamp":7}}]');
  const result = await generateTopicsFromTranscript(captions, { provider: 'grok', theme: 'Weather' });
  expect(result.topics).toEqual([]);
});

test('the saved model matches the final successful full request', async () => {
  let full = 0;
  ask.mockReset().mockImplementation(async (_, options) => options?.temperature === 0.7 && ++full === 2
    ? '[{"title":"Opening","quote":{"text":"Welcome.","timestamp":"[00:00-00:10]"}}]' : '[]');
  const result = await generateTopicsFromTranscript(captions, {
    provider: 'gemini', mode: 'smart', fastModel: 'fast', proModel: 'quality',
  });
  expect(result.topics[0].title).toBe('Opening');
  expect(result.modelUsed).toBe('quality');
});

test('a valid empty full-only result never repeats the same request', async () => {
  for (const key of ['GEMINI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, '');
  ask.mockReset().mockResolvedValue('[]');
  await generateTopicsFromTranscript(captions, { provider: 'grok', theme: 'Weather' });
  expect(ask).toHaveBeenCalledTimes(1);
});

test('a long themed exclusion survives request validation without hiding similar passages', async () => {
  const { generateTopicsRequestSchema } = await import('@/lib/validation');
  const { quoteKey } = await import('@/lib/quote-matcher');
  const quote = { timestamp: '[00:00:00-00:00:10]', text: 'a'.repeat(20_000) };
  const input = generateTopicsRequestSchema.parse({ transcript: captions, excludeTopicKeys: [quoteKey(quote)] });
  ask.mockReset().mockResolvedValue(JSON.stringify([
    { title: 'Already used', quote },
    { title: 'Different', quote: { ...quote, text: quote.text.slice(1) + 'b' } },
  ]));
  const { topics } = await generateTopicsFromTranscript(captions, {
    theme: 'Weather', provider: 'grok', excludeTopicKeys: new Set(input.excludeTopicKeys),
  });
  expect(topics.map(t => t.title)).toEqual(['Different']);
});

test('repeated full-response quotes cannot displace a distinct highlight', async () => {
  const quote = { text: 'Welcome.', timestamp: '[00:00-00:10]' };
  ask.mockReset().mockResolvedValue(JSON.stringify([
    { title: 'Opening', quote }, { title: 'Duplicate', quote },
    { title: 'Closing', quote: { text: 'Closing thoughts.', timestamp: '[08:40-08:50]' } },
  ]));
  const { topics } = await generateTopicsFromTranscript(captions, { provider: 'grok', maxTopics: 2 });
  expect(topics.map(topic => topic.title)).toEqual(['Opening', 'Closing']);
});

test('a time-only match excludes captions that merely touch the highlight', async () => {
  const source = [0, 10, 20].map(start => ({ start, duration: 10, text: 'Line ' + start }));
  ask.mockReset().mockResolvedValue('[{"title":"Middle","quote":{"text":"Unmatched","timestamp":"[00:10-00:20]"}}]');
  const { topics } = await generateTopicsFromTranscript(source, { provider: 'grok' });
  expect(topics[0].segments[0]).toMatchObject({ start: 10, end: 20, text: 'Line 10' });
});

test('literal and approximate searches respect the lower caption bound', async () => {
  const { buildTranscriptIndex, findTextInTranscript } = await import('@/lib/quote-matcher');
  const text = 'A long answer to a short question.';
  const source = [text, 'Other', text].map((text, i) => ({ text, start: i * 10, duration: 10 }));
  const index = buildTranscriptIndex(source);
  for (const target of [text, 'a long answer', 'A long answer to a short question now.']) {
    const result = findTextInTranscript(index, target, { startIdx: 2, minSimilarity: 0.7 });
    expect(result?.startSegmentIdx).toBe(2);
  }
  expect(findTextInTranscript(index, text, { startIdx: 3 })).toBeNull();
});

test('a repeated passage plays at the time selected in the highlight', async () => {
  const source = [10, 300].map(start => ({ start, duration: 10, text: 'Repeated phrase.' }));
  ask.mockReset().mockResolvedValue('[{"title":"Later","quote":{"text":"Repeated phrase.","timestamp":"[05:00-05:10]"}}]');
  const { topics } = await generateTopicsFromTranscript(source, { provider: 'grok' });
  expect(topics[0].segments[0]).toMatchObject({ start: 300, end: 310, startSegmentIdx: 1 });
});

test('a successful full pass never copies all overlapping caption windows', async () => {
  const rows = Array.from({ length: 256 }, () => ({ start: 0, duration: 260, text: 'One sentence.' }));
  const copy = vi.spyOn(rows, 'slice');
  ask.mockReset().mockResolvedValue(JSON.stringify([
    { title: 'One', quote: { timestamp: '[00:00-00:10]', text: 'One sentence.' } },
  ]));
  const result = await generateTopicsFromTranscript(rows, { mode: 'smart', provider: 'gemini' });
  expect(result.topics[0].title).toBe('One');
  expect(copy).not.toHaveBeenCalled();
  expect(ask).toHaveBeenCalledOnce();
});

test.each(['[', '{"items":['])('keeps complete highlights beside a damaged tail in %s', async prefix => {
  const good = { title: 'Opening', quote: { text: 'Welcome.', timestamp: '[00:00-00:10]' } };
  ask.mockReset().mockResolvedValue(prefix + JSON.stringify(good) +
    ',{"title":"Last","quote":{"timestamp":"[00:10-00:20]","text":"cut off');
  const result = await generateTopicsFromTranscript(captions, { provider: 'grok' });
  expect(result.topics.map(topic => topic.title)).toEqual(['Opening']);
  expect(ask).toHaveBeenCalledOnce();
});

test('prefers the requested replay despite punctuation and spacing changes', async () => {
  const source = ['Repeated phrase.', 'Repeated  phrase', 'Repeated phrase.']
    .map((text, i) => ({ text, start: 10 * i, duration: 10 }));
  ask.mockReset().mockResolvedValue('[{"title":"Middle","quote":{"text":"Repeated phrase.","timestamp":"[00:10-00:20]"}}]');
  const { topics } = await generateTopicsFromTranscript(source, { provider: 'grok' });
  expect(topics[0].segments[0]).toMatchObject({ start: 10, end: 20, startSegmentIdx: 1 });
});

test('keeps point captions at the start of a time-only highlight', async () => {
  const source = [10, 15, 20].map(start => ({ text: 'Line ' + start, start, duration: start === 15 ? 5 : 0 }));
  ask.mockReset().mockResolvedValue('[{"title":"Middle","quote":{"text":"Unmatched","timestamp":"[00:10-00:20]"}}]');
  const { topics } = await generateTopicsFromTranscript(source, { provider: 'grok' });
  expect(topics[0].segments[0]).toMatchObject({ start: 10, end: 20, text: 'Line 10 Line 15' });
});

test('a failed full pass does not repeat the same overlapping window', async () => {
  for (const key of ['XAI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, '');
  ask.mockReset().mockResolvedValue('[]');
  const source = Array.from({ length: 128 }, () => ({ start: 0, duration: 260, text: 'Line' }));
  await generateTopicsFromTranscript(source, { provider: 'gemini', theme: 'Weather' });
  expect(ask.mock.calls.filter(([prompt]) => prompt.includes('<transcriptChunk>'))).toHaveLength(1);
});

test('long cached themes limit simultaneous requests without dropping windows', async () => {
  for (const key of ['XAI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, '');
  let active = 0, peak = 0;
  ask.mockReset().mockImplementation(async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return '[]';
  });
  const source = Array.from({ length: 30 }, (_, i) => ({ start: i * 320, duration: 10, text: `Line ${i}` }));
  await generateTopicsFromTranscript(source, { provider: 'gemini', mode: 'fast', theme: 'Weather' });
  expect(peak).toBeLessThanOrEqual(4);
  expect(ask.mock.calls.filter(([prompt]) => prompt.includes('<transcriptChunk>'))).toHaveLength(30);
});

test('overlap cannot skip a new caption after a long one', async () => {
  ask.mockReset().mockResolvedValue('[]');
  const source = [[0, 10], [100, 500], [400, 10], [700, 10]]
    .map(([start, duration]) => ({ start, duration, text: `Line ${start}` }));
  await generateTopicsFromTranscript(source, { provider: 'gemini' });
  const prompts = ask.mock.calls.filter(([, options]) => options?.temperature === 0.6);
  for (const { text } of source) expect(prompts.some(([prompt]) => prompt.includes(text))).toBe(true);
});

test.each([
  ['finds nothing', ['[]'], false], ['answers nonsense', ['not JSON'], true], ['answers the wrong shape', ['{}'], true],
  ['is cut off', ['['], true],
  ['misses one part of the video', ['[]', '[]', new Error('timed out'), '[]'], true],
] as const)('tells a failed search from an empty one when the model %s', async (_, replies, failed) => {
  for (const key of ['XAI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(key, '');
  ask.mockReset();
  for (const reply of replies.slice(0, -1)) {
    if (reply instanceof Error) ask.mockRejectedValueOnce(reply); else ask.mockResolvedValueOnce(reply);
  }
  ask.mockResolvedValue(String(replies.at(-1)));
  expect(await generateTopicsFromTranscript(captions, { provider: 'gemini', theme: 'Weather' })).toMatchObject({ topics: [], failed });
});
