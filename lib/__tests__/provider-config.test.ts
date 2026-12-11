import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getEffectiveProviderKey,
  getProviderModelDefaults,
  getProviderBehavior,
  getProviderDefaultModel,
  getProviderFallbackOrder,
  normalizeProviderKey,
} from '../ai-providers/provider-config';

function withEnv<T>(values: Record<string, string | undefined>, run: () => T) {
  const originalValues = new Map<string, string | undefined>();

  for (const [key, value] of Object.entries(values)) {
    originalValues.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return run();
  } finally {
    for (const [key, value] of originalValues.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

test('provider-key normalization accepts MiniMax and OpenAI', () => {
  assert.equal(normalizeProviderKey('MiniMax'), 'minimax');
  assert.equal(normalizeProviderKey(' OpenAI '), 'openai');
  assert.equal(normalizeProviderKey('azure'), undefined);
});

test('provider behavior forceFullTranscriptTopicGeneration is enabled only for Grok', () => {
  assert.equal(
    getProviderBehavior('grok').forceFullTranscriptTopicGeneration,
    true
  );
  assert.equal(
    getProviderBehavior('gemini').forceFullTranscriptTopicGeneration,
    false
  );
  assert.equal(
    getProviderBehavior('minimax').forceFullTranscriptTopicGeneration,
    false
  );
});

test('provider behavior forceSmartModeOnClient is enabled for Grok and MiniMax only', () => {
  assert.equal(getProviderBehavior('grok').forceSmartModeOnClient, true);
  assert.equal(getProviderBehavior('minimax').forceSmartModeOnClient, true);
  assert.equal(getProviderBehavior('gemini').forceSmartModeOnClient, false);
});

test('deterministic fallback order is Grok, Gemini, MiniMax, then OpenAI', () => {
  assert.deepEqual(getProviderFallbackOrder('minimax'), ['grok', 'gemini', 'openai']);
  assert.deepEqual(getProviderFallbackOrder('gemini'), ['grok', 'minimax', 'openai']);
  assert.deepEqual(getProviderFallbackOrder('grok'), ['gemini', 'minimax', 'openai']);
  assert.deepEqual(getProviderFallbackOrder('minimax', ['minimax', 'grok']), ['grok']);
});

test('provider default model returns MiniMax-M3 for MiniMax', () => {
  assert.equal(getProviderDefaultModel('minimax'), 'MiniMax-M3');
});

test('provider model defaults derive fast and pro topic models from configured MiniMax provider', () => {
  withEnv(
    {
      AI_PROVIDER: 'minimax',
      NEXT_PUBLIC_AI_PROVIDER: undefined,
      AI_DEFAULT_MODEL: undefined,
      AI_FAST_MODEL: undefined,
      AI_PRO_MODEL: undefined,
    },
    () => {
      assert.deepEqual(getProviderModelDefaults(), {
        defaultModel: 'MiniMax-M3',
        fastModel: 'MiniMax-M3',
        proModel: 'MiniMax-M3',
      });
    }
  );
});

test('effective provider resolves to MiniMax when only MINIMAX_API_KEY is present', () => {
  withEnv(
    {
      AI_PROVIDER: undefined,
      NEXT_PUBLIC_AI_PROVIDER: undefined,
      XAI_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      MINIMAX_API_KEY: 'test-minimax-key',
      AI_DEFAULT_MODEL: undefined,
      AI_FAST_MODEL: undefined,
      AI_PRO_MODEL: undefined,
    },
    () => {
      assert.equal(getEffectiveProviderKey(), 'minimax');
      assert.deepEqual(getProviderModelDefaults(), {
        defaultModel: 'MiniMax-M3',
        fastModel: 'MiniMax-M3',
        proModel: 'MiniMax-M3',
      });
    }
  );
});

test('native OpenAI uses Terra unless model overrides are configured', () => {
  withEnv(
    {
      AI_PROVIDER: 'openai',
      OPENAI_BASE_URL: undefined,
      AI_DEFAULT_MODEL: undefined,
      AI_FAST_MODEL: undefined,
      AI_PRO_MODEL: undefined,
    },
    () => {
      assert.deepEqual(getProviderModelDefaults(), {
        defaultModel: 'gpt-6.1-terra',
        fastModel: 'gpt-6.1-terra',
        proModel: 'gpt-6.1-terra',
      });
      process.env.AI_DEFAULT_MODEL = 'gpt-6-luna';
      process.env.AI_PRO_MODEL = 'gpt-6.2-sol';
      assert.deepEqual(getProviderModelDefaults(), {
        defaultModel: 'gpt-6-luna',
        fastModel: 'gpt-6-luna',
        proModel: 'gpt-6.2-sol',
      });
    }
  );
});

test('OpenAI-compatible endpoints retain their prior implicit model', () => {
  withEnv({ OPENAI_BASE_URL: 'https://llm.example/v1/' }, () => {
    assert.equal(getProviderDefaultModel('openai'), 'gpt-5-mini');
  });
});
