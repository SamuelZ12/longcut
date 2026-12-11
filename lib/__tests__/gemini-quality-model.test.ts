import assert from 'node:assert/strict';
import test from 'node:test';

import { getProviderBackedTopicModel } from '../ai-processing';
import { generateStructuredContent, getProviderModelDefaults } from '../ai-providers';
import { createGeminiAdapter } from '../ai-providers/gemini-adapter';

const shortTranscript = [{ text: 'A useful insight.', start: 0, duration: 600 }];
const noModelOverrides = { AI_DEFAULT_MODEL: undefined, AI_FAST_MODEL: undefined, AI_PRO_MODEL: undefined };

test('Gemini keeps Flash-Lite for fast work and uses Hydrogen for quality work', async () => {
  await withEnv({ AI_PROVIDER: 'gemini', ...noModelOverrides }, async () => {
    assert.deepEqual(getProviderModelDefaults(), {
      defaultModel: 'gemini-2.5-flash-lite',
      fastModel: 'gemini-2.5-flash-lite',
      proModel: 'gemini-4-hydrogen',
    });
  });
});

test('smart highlights on a short video use the quality model', async () => {
  await withEnv({ AI_PROVIDER: 'gemini', ...noModelOverrides }, async () => {
    assert.equal(
      getProviderBackedTopicModel({ provider: 'gemini', mode: 'smart', transcript: shortTranscript }),
      'gemini-4-hydrogen'
    );
  });
});

test('Gemini 4 requests send low thinking and no temperature; Flash-Lite requests do not', async () => {
  await withEnv({ GEMINI_API_KEY: 'test-gemini-key' }, async () => {
    const sent: Array<{ url: string; generationConfig: Record<string, unknown> }> = [];
    await withMockFetch(async (input, init) => {
      sent.push({ url: String(input), generationConfig: JSON.parse(String(init?.body)).generationConfig });
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] });
    }, async () => {
      const adapter = createGeminiAdapter();
      await adapter.generate({ prompt: 'p', model: 'gemini-4-hydrogen', temperature: 0.6 });
      await adapter.generate({ prompt: 'p', model: 'gemini-2.5-flash-lite', temperature: 0.6 });
    });

    assert.match(sent[0].url, /models\/gemini-4-hydrogen:generateContent/);
    assert.deepEqual(sent[0].generationConfig.thinkingConfig, { thinkingLevel: 'low' });
    assert.equal(sent[0].generationConfig.temperature, undefined);
    assert.match(sent[1].url, /models\/gemini-2\.5-flash-lite:generateContent/);
    assert.equal(sent[1].generationConfig.thinkingConfig, undefined);
    assert.equal(sent[1].generationConfig.temperature, 0.6);
  });
});

test('a fallback provider never receives the failed provider\'s model name', async () => {
  await withEnv({
    AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-gemini-key', MINIMAX_API_KEY: 'test-minimax-key',
    XAI_API_KEY: undefined, OPENAI_API_KEY: undefined,
  }, async () => {
    const minimaxModels: string[] = [];
    await withMockFetch(async (input, init) => {
      if (String(input).includes('generativelanguage')) {
        return Response.json({ error: { code: 503, message: 'overloaded' } }, { status: 503 });
      }
      minimaxModels.push(JSON.parse(String(init?.body)).model);
      return Response.json({ choices: [{ message: { content: 'ok' } }] });
    }, async () => {
      const result = await generateStructuredContent({ prompt: 'p', model: 'gemini-4-hydrogen' });
      assert.equal(result.content, 'ok');
    });

    assert.deepEqual(minimaxModels, ['MiniMax-M3']);
  });
});

function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>) {
  const originalValues = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    originalValues.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return run().finally(() => {
    for (const [key, value] of originalValues.entries()) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function withMockFetch<T>(mockFetch: typeof fetch, run: () => Promise<T>) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  return run().finally(() => {
    globalThis.fetch = originalFetch;
  });
}
