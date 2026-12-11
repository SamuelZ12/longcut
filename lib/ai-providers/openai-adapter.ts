import { z } from 'zod';
import { initialAIAttempt } from '../initial-ai-context';
import {
  getConfiguredProviderKey,
  getOpenAIBaseUrl,
  getProviderDefaultModel,
  OPENAI_API_BASE_URL,
  OPENAI_NATIVE_DEFAULT_MODEL,
} from './provider-config';
import type { ProviderAdapter, ProviderGenerateParams, ProviderGenerateResult } from './types';

const PROVIDER_NAME = 'openai';
const SAMPLING_PARAMS = ['temperature', 'top_p'];
const UNSUPPORTED_CODES = ['unsupported_value', 'unsupported_parameter'];

// AI_DEFAULT_MODEL names an OpenAI model only when OpenAI is the chosen provider.
function resolveDefaultModel(defaultModel: string): string {
  const configured = process.env.AI_DEFAULT_MODEL?.trim();
  return configured && getConfiguredProviderKey() === PROVIDER_NAME ? configured : defaultModel;
}

type Payload = Record<string, unknown>;

// OpenAI's json_schema response format needs an object at the root, so array
// schemas travel inside { items } and are unwrapped from the reply.
function buildPayload(
  params: ProviderGenerateParams,
  defaultModel: string,
  nativeOpenAI: boolean
): { payload: Payload; wrapped: boolean } {
  const model = params.model ?? resolveDefaultModel(defaultModel);
  const payload: Payload = {
    model,
    messages: [{ role: 'user', content: params.prompt }],
  };

  // Terra accepts sampling controls only with reasoning disabled. This also
  // keeps its reasoning tokens out of the caller's output budget.
  if (nativeOpenAI && model === OPENAI_NATIVE_DEFAULT_MODEL) {
    payload.reasoning_effort = 'none';
  }

  if (typeof params.temperature === 'number') payload.temperature = params.temperature;
  if (typeof params.topP === 'number') payload.top_p = params.topP;
  if (typeof params.maxOutputTokens === 'number') {
    payload.max_completion_tokens = params.maxOutputTokens;
  }

  if (!params.zodSchema) return { payload, wrapped: false };

  const schema = z.toJSONSchema(params.zodSchema) as Record<string, unknown>;
  delete schema.$schema;
  const wrapped = schema.type !== 'object';
  payload.response_format = {
    type: 'json_schema',
    json_schema: {
      name: params.schemaName?.trim() || 'ResponseSchema',
      schema: wrapped
        ? { type: 'object', properties: { items: schema }, required: ['items'] }
        : schema,
    },
  };
  return { payload, wrapped };
}

function unwrap(content: string): string {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && 'items' in parsed) {
      return JSON.stringify(parsed.items);
    }
  } catch {
    // Leave unparseable content for the caller's own validation.
  }
  return content;
}

export function createOpenAIAdapter(): ProviderAdapter {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'OPENAI_API_KEY is required to use the OpenAI provider. Set the environment variable and try again.'
    );
  }

  const baseUrl = getOpenAIBaseUrl();
  const defaultModel = getProviderDefaultModel(PROVIDER_NAME);
  const nativeOpenAI = baseUrl === OPENAI_API_BASE_URL;

  // One upstream dispatch per attempt; the reply is parsed after the attempt settles.
  function send(payload: Payload, signal: AbortSignal | undefined): Promise<string> {
    return initialAIAttempt(async () => {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });
      const text = await response.text();
      if (response.ok) return text;

      let error: any;
      try {
        error = JSON.parse(text)?.error;
      } catch {
        // Keep the HTTP status for non-JSON errors.
      }
      const message = error?.message || response.statusText || 'Unknown error';
      throw Object.assign(new Error(`OpenAI API error (${response.status}): ${message}`), {
        status: response.status,
        param: error?.param,
        code: error?.code,
      });
    });
  }

  async function sendDroppingUnsupportedSampling(payload: Payload, signal: AbortSignal | undefined) {
    try {
      return await send(payload, signal);
    } catch (error: any) {
      // Reasoning models reject sampling parameters; resend without them.
      const unsupported =
        error?.status === 400 &&
        SAMPLING_PARAMS.includes(error.param) &&
        UNSUPPORTED_CODES.includes(error.code);
      if (!unsupported) throw error;
      const rest = { ...payload };
      delete rest.temperature;
      delete rest.top_p;
      return send(rest, signal);
    }
  }

  return {
    name: PROVIDER_NAME,
    defaultModel,
    async generate(params: ProviderGenerateParams): Promise<ProviderGenerateResult> {
      const startedAt = Date.now();
      const signal =
        params.timeoutMs && params.timeoutMs > 0 ? AbortSignal.timeout(params.timeoutMs) : undefined;
      const { payload, wrapped } = buildPayload(params, defaultModel, nativeOpenAI);

      try {
        const text = await sendDroppingUnsupportedSampling(payload, signal);
        let body: any;
        try {
          body = JSON.parse(text);
        } catch {
          throw new Error('OpenAI API returned a non-JSON response.');
        }

        const content = body?.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content) {
          throw new Error('OpenAI API returned an empty response.');
        }

        return {
          content: wrapped ? unwrap(content) : content,
          rawResponse: body,
          provider: PROVIDER_NAME,
          model: body.model ?? (payload.model as string),
          usage: {
            promptTokens: body.usage?.prompt_tokens,
            completionTokens: body.usage?.completion_tokens,
            totalTokens: body.usage?.total_tokens,
            latencyMs: Date.now() - startedAt,
          },
        };
      } catch (error) {
        if (error instanceof DOMException && error.name === 'TimeoutError') {
          throw new Error('OpenAI request timed out.');
        }
        throw error;
      }
    },
  };
}
