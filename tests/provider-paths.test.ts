import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { generateTopicsFromTranscript } from '@/lib/ai-processing';
import { generateStructuredContent, generateWithProvider } from '@/lib/ai-providers';

const send = vi.fn<typeof fetch>();
const reply = (content: unknown) => Response.json({ choices: [{ message: { content } }] });
const payloads = () => send.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

beforeEach(() => {
  vi.stubGlobal('fetch', send.mockReset());
  vi.stubEnv('AI_PROVIDER', 'minimax');
  vi.stubEnv('AI_DEFAULT_MODEL', 'preferred');
  vi.stubEnv('MINIMAX_API_KEY', 'mock');
  vi.stubEnv('XAI_API_KEY', 'mock');
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'AI_FAST_MODEL', 'AI_PRO_MODEL']) vi.stubEnv(key, undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('only the primary provider gets the configured model', async () => {
  send.mockImplementation(async () => reply('Hello'));
  await generateStructuredContent({ prompt: 'Question' });
  await generateWithProvider('grok', { prompt: 'Question' });
  expect(payloads().map(body => body.model)).toEqual(['preferred', 'grok-4-1-fast-non-reasoning']);
});

test.each([undefined, 'custom'])('a highlight retry sends the alternate model with override %s', async proModel => {
  send.mockImplementation(async url => String(url).includes('minimax')
    ? reply('[]') : reply('[{"title":"Hello","quote":{"text":"Hello","timestamp":"[00:00-00:02]"}}]'));
  const result = await generateTopicsFromTranscript([{ start: 0, duration: 2, text: 'Hello' }], { proModel });
  expect(payloads()[0].model).toBe(proModel ?? 'preferred');
  expect(payloads().at(-1).model).toBe('grok-4-1-fast-non-reasoning');
  expect(result.modelUsed).toBe('grok-4-1-fast-non-reasoning');
});

test('Grok chat requests use the completion token limit', async () => {
  send.mockResolvedValueOnce(reply('Hello'));
  await generateWithProvider('grok', { prompt: 'Question', maxOutputTokens: 177 });
  expect(payloads()[0].max_completion_tokens).toBe(177);
  expect(payloads()[0]).not.toHaveProperty('max_output_tokens');
});

test.each(['grok', 'minimax'] as const)('%s assembles the entire reply before parsing', async provider => {
  send.mockResolvedValueOnce(reply([{ text: '' }, { text: '["one"' }, { text: ',"two"]' }]));
  const result = await generateWithProvider(provider, { prompt: 'Question' });
  expect(JSON.parse(result.content)).toEqual(['one', 'two']);
});

test('a MiniMax throttle in an HTTP 200 body activates implicit fallback', async () => {
  send.mockResolvedValueOnce(Response.json({ base_resp: { status_code: 1002, status_msg: 'Limited' } }))
    .mockResolvedValueOnce(reply('Second provider'));
  const result = await generateStructuredContent({ prompt: 'Question' });
  expect(result.content).toBe('Second provider');
  expect(result.provider).toBe('grok');
  expect(send).toHaveBeenCalledTimes(2);
});

test.each(['think', 'thinking'])('unclosed <%s> text is never returned as the answer', async tag => {
  send.mockResolvedValueOnce(reply('<' + tag + '>unfinished response'));
  await expect(generateWithProvider('minimax', { prompt: 'Question' })).rejects.toThrow('empty response');
});

test.each(['throttle', 'timeout'])('an implicit Grok %s permits one alternate attempt', async failure => {
  vi.stubEnv('AI_PROVIDER', 'grok');
  if (failure === 'throttle') send.mockResolvedValueOnce(new Response(null, { status: 429, statusText: 'Too Many Requests' }));
  else send.mockRejectedValueOnce(new DOMException('expired', 'TimeoutError'));
  send.mockResolvedValueOnce(reply('Recovered'));
  const result = await generateStructuredContent({ prompt: 'Question' });
  expect(result.provider).toBe('minimax');
  expect(send).toHaveBeenCalledTimes(2);
});

test('a Gemini location rejection goes to a backup for every task', async () => {
  vi.stubEnv('AI_PROVIDER', 'gemini');
  vi.stubEnv('GEMINI_API_KEY', 'mock');
  vi.stubEnv('OPENAI_API_KEY', 'mock');
  vi.stubEnv('XAI_API_KEY', undefined);
  send.mockResolvedValueOnce(Response.json({ error: { message: 'User location is not supported for the API use.' } }, { status: 400 }))
    .mockResolvedValueOnce(reply('Answer'));
  await expect(generateStructuredContent({ prompt: 'Question' })).resolves.toMatchObject({ content: 'Answer', provider: 'minimax' });
  expect(send).toHaveBeenCalledTimes(2);
});

test('an explicit provider still controls its own retries', async () => {
  send.mockResolvedValueOnce(new Response(null, { status: 429, statusText: 'Too Many Requests' }));
  await expect(generateWithProvider('grok', { prompt: 'Question' })).rejects.toThrow('Too Many Requests');
  expect(send).toHaveBeenCalledTimes(1);
});

test('a canceled request cannot start another provider attempt after a late throttle', async () => {
  const controller = new AbortController();
  send.mockImplementation(async () => {
    controller.abort(new Error('stopped by viewer'));
    return new Response('rate limit', { status: 429 });
  });
  await expect(generateStructuredContent({
    prompt: 'Example', signal: controller.signal, timeoutMs: 10000,
  })).rejects.toThrow('stopped by viewer');
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test.each(['primary', 'fallback'])('a late success on the %s provider cannot outlive a cancellation', async path => {
  const controller = new AbortController();
  if (path === 'fallback') send.mockResolvedValueOnce(new Response(null, { status: 429 }));
  send.mockImplementationOnce(async () => {
    controller.abort(new Error('caller left'));
    return reply('stale success');
  });
  await expect(generateStructuredContent({ prompt: 'Question', signal: controller.signal })).rejects.toThrow('caller left');
});

test('keeps cancellation as the failure when the second provider rejects late', async () => {
  const controller = new AbortController();
  send.mockResolvedValueOnce(new Response(null, { status: 429 }));
  send.mockImplementationOnce(async () => {
    controller.abort(new Error('caller left'));
    throw new Error('alternate failed');
  });
  await expect(generateStructuredContent({ prompt: 'Question', signal: controller.signal })).rejects.toThrow('caller left');
});

test('keeps a literal opening tag inside an answer after a reasoning prefix', async () => {
  const answer = JSON.stringify({ answer: 'An example starts with <think>.', timestamps: [] });
  send.mockResolvedValueOnce(reply('<think>hidden</think>\n' + answer));
  expect((await generateWithProvider('minimax', { prompt: 'Question' })).content).toBe(answer);
});

test.each([[408, 'deadline exceeded', 2], [400, 'maximum 5000 tokens', 1]] as const)(
  'uses the actual provider status %i before matching message text', async (status, message, count) => {
    vi.stubEnv('AI_PROVIDER', 'grok');
    send.mockResolvedValueOnce(Response.json({ error: { message } }, { status })).mockResolvedValueOnce(reply('Alternate'));
    const response = generateStructuredContent({ prompt: 'Question' });
    if (count === 1) await expect(response).rejects.toThrow(message);
    else await expect(response).resolves.toMatchObject({ content: 'Alternate' });
    expect(send).toHaveBeenCalledTimes(count);
  },
);

test.each([['XAI_API_KEY', 2], ['OPENAI_API_KEY', 1]] as const)('a location refusal goes only to a provider that serves the location (%s)', async (key, calls) => {
  vi.stubEnv('AI_PROVIDER', 'gemini');
  for (const name of ['XAI_API_KEY', 'MINIMAX_API_KEY', 'OPENAI_API_KEY']) vi.stubEnv(name, name === key ? 'mock' : undefined);
  vi.stubEnv('GEMINI_API_KEY', 'mock');
  send.mockResolvedValueOnce(Response.json({ error: { message: 'User location is not supported for the API use.' } }, { status: 400 }))
    .mockResolvedValueOnce(reply('Answer'));
  const asked = generateStructuredContent({ prompt: 'Question' });
  if (calls === 2) expect(await asked).toMatchObject({ content: 'Answer', provider: 'grok' });
  else await expect(asked).rejects.toThrow('does not serve this location');
  expect(send).toHaveBeenCalledTimes(calls);
});
