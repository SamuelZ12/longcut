import { errorMessage } from '../error-message';
import {
  GoogleGenerativeAI, GoogleGenerativeAIFetchError, SchemaType,
  type GenerationConfig, type GenerativeModel, type Schema,
} from '@google/generative-ai';
import { z } from 'zod';
import { awaitWithSignal, requestDeadline } from '../promise-utils';
import { initialAIAttempt } from '../initial-ai-context';
import { GEMINI_MODELS, providerApiKey } from './provider-config';
import type { ProviderAdapter, ProviderGenerateParams } from './types';

type JsonSchema = z.core.JSONSchema.JSONSchema;
const scalarTypes = new Map<JsonSchema['type'], Schema>([
  ['integer', { type: SchemaType.NUMBER }],
  ['number', { type: SchemaType.NUMBER }],
  ['boolean', { type: SchemaType.BOOLEAN }],
]);

function geminiSchema(json: JsonSchema | boolean | (JsonSchema | boolean)[] = {}): Schema {
  if (typeof json !== 'object' || Array.isArray(json)) return { type: SchemaType.STRING };
  const choices = (json.anyOf ?? json.oneOf)?.filter(item => item.type !== 'null');
  if (choices?.length) {
    const first = geminiSchema(choices[0]);
    return choices.length === 1 ? { ...first, nullable: true } : first;
  }
  if (json.type === 'object') {
    return {
      type: SchemaType.OBJECT,
      properties: Object.fromEntries(Object.entries(json.properties ?? {}).map(([k, v]) => [k, geminiSchema(v)])),
      required: json.required ?? [],
    };
  }
  if (json.type === 'array') {
    return { type: SchemaType.ARRAY, items: geminiSchema(json.items), minItems: json.minItems, maxItems: json.maxItems };
  }
  // The API accepts a pattern even though the SDK declaration omits it.
  return scalarTypes.get(json.type) ?? { type: SchemaType.STRING, pattern: json.pattern } as Schema;
}

function generationConfig(params: ProviderGenerateParams, model: string): GenerationConfig {
  const config: GenerationConfig & { thinkingConfig?: { thinkingLevel: 'low' } } = {};
  if (model === GEMINI_MODELS[1]) config.thinkingConfig = { thinkingLevel: 'low' };
  else config.temperature = params.temperature;
  config.topP = params.topP;
  config.maxOutputTokens = params.maxOutputTokens;
  if (params.zodSchema) {
    try {
      config.responseMimeType = 'application/json';
      config.responseSchema = geminiSchema(z.toJSONSchema(params.zodSchema));
    } catch (error) {
      throw new Error(`Failed to convert schema: ${errorMessage(error)}`);
    }
  }
  return config;
}

// Check in order. A message can describe an overload even on a 429 response.
const errors = [
  [503, /503/, 'overloaded'],
  [429, /rate limit/i, 'rate limited'],
  [401, /unauthorized/i, 'authentication failed'],
  [400, /400/, 'invalid request'],
  [408, /timeout/i, 'timeout'],
] as const;

function describe(error: unknown) {
  const details = error as { status?: number; code?: number; message?: string } | null;
  const status = details?.status ?? details?.code;
  const text = details?.message ?? String(error);
  const retryable = status === 503 || status === 429 || /503|429|overload|rate limit/i.test(details?.message ?? '');
  const reason = errors.find(([code, pattern]) => code === status || pattern.test(text))?.[2] ?? 'unknown error';
  return { retryable, reason, message: errorMessage(error, 'Unknown error') };
}

async function request(api: GenerativeModel, params: ProviderGenerateParams) {
  const deadline = params.timeoutMs ? requestDeadline(params.timeoutMs, params.signal, new Error('Request timeout')) : null;
  const signal = deadline?.signal ?? params.signal;
  try {
    signal?.throwIfAborted();
    return await awaitWithSignal(api.generateContent(params.prompt, { signal }), signal);
  } finally {
    deadline?.close();
  }
}

export class GeminiLocationError extends Error {}

export function createGeminiAdapter(): ProviderAdapter {
  const client = new GoogleGenerativeAI(providerApiKey('gemini'));

  return {
    defaultModel: GEMINI_MODELS[0],
    async generate(params) {
      const models = [...GEMINI_MODELS];
      if (params.model === models[1]) models.reverse();
      let last = describe(undefined);
      for (const model of models) {
        try {
          const api = client.getGenerativeModel({ model, generationConfig: generationConfig(params, model) });
          const start = Date.now();
          const { response } = await initialAIAttempt(() => request(api, params));
          const content = response.text();
          if (!content.trim()) continue;
          const meta = response.usageMetadata;
          return {
            content, model, provider: 'gemini',
            usage: {
              promptTokens: meta?.promptTokenCount,
              completionTokens: meta?.candidatesTokenCount,
              totalTokens: meta?.totalTokenCount,
              latencyMs: Date.now() - start,
            },
          };
        } catch (error) {
          params.signal?.throwIfAborted();
          if (error instanceof GoogleGenerativeAIFetchError && error.status === 400 &&
              error.message.includes('User location is not supported for the API use')) {
            throw new GeminiLocationError('Gemini does not serve this location');
          }
          last = describe(error);
          if (!last.retryable) throw new Error(`Gemini API error (${last.reason}): ${last.message}`);
        }
      }
      throw new Error(`All Gemini models failed. Last error type: ${last.reason}. ${last.message}`);
    },
  };
}
