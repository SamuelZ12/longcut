import { stringValue } from '../fields';
import { safeJsonParse } from '../json-utils';
import { chatResponseSchema, summaryTakeawaysSchema, topicGenerationSchema } from '../schemas';
import { awaitWithSignal, requestSignal } from '../promise-utils';
import { errorMessage } from '../error-message';
import { z } from 'zod';
import { initialAIAttempt } from '../initial-ai-context';
import {
  getProviderModelDefaults, getOpenAIBaseUrl, getProviderDefaultModel, OPENAI_API_BASE_URL,
  OPENAI_NATIVE_DEFAULT_MODEL, providerApiKey, providers, type ProviderKey,
} from './provider-config';
import { LocationRefusedError, type ProviderAdapter, type ProviderGenerateParams, type ProviderGenerateResult } from './types';

type ChatProvider = Exclude<ProviderKey, 'gemini'>;
type Payload = Record<string, unknown>;
type Part = string | { text?: string; output_text?: string; data?: string; content?: string };
type Message = { content?: string | Part[]; text?: string };
type Choice = { message?: Message; delta?: Message; text?: string };
type Reply = {
  choices?: Choice[];
  usage?: Record<string, number>;
  model?: string;
};
type ApiError = {
  code?: string;
  message?: string;
  error?: { message?: string; code?: string; param?: string };
  base_resp?: { status_msg?: string; status_code?: number };
};

const unsupported = new Set(['minLength', 'maxLength', 'minItems', 'maxItems', 'minContains', 'maxContains', '$schema']);

// Omit unsupported schema keywords during JSON serialization, including nested items.
function grokField(name: string, value: unknown) {
  return unsupported.has(name) ? undefined : value;
}

function buildRequest(key: ChatProvider, params: ProviderGenerateParams, model: string, native: boolean) {
  const messages = [{ role: 'user', content: params.prompt }];
  const payload: Payload = {
    model, messages,
    ...(key === 'minimax' && { reasoning_split: true }),
    // Native Terra and Luna only accept sampling parameters when reasoning is off.
    ...(native && (model === OPENAI_NATIVE_DEFAULT_MODEL || model === 'gpt-6-luna') && { reasoning_effort: 'none' }),
    temperature: params.temperature,
    top_p: params.topP,
    [formats[key].tokens]: params.maxOutputTokens,
  };
  if (key === 'minimax' && params.metadata) {
    payload.metadata = Object.fromEntries(Object.entries(params.metadata)
      .map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)]));
  }

  let wrapped = false;
  if (params.zodSchema) {
    const name = params.schemaName?.trim() || 'ResponseSchema';
    let schema;
    try {
      schema = z.toJSONSchema(params.zodSchema);
    } catch (error) {
      if (key === 'openai') throw error;
      throw new Error(`Failed to convert schema: ${errorMessage(error)}`);
    }
    if (key === 'minimax') {
      messages[0].content += `\n\nReturn strict JSON only that matches the ${name} schema below. Do not include markdown fences, explanations, or extra text.\nSchema: ${JSON.stringify(schema)}`;
    } else {
      delete schema.$schema;
      wrapped = key === 'openai' && schema.type !== 'object';
      const format = wrapped ? { type: 'object', properties: { items: schema }, required: ['items'] } : schema;
      payload.response_format = {
        type: 'json_schema',
        json_schema: { name, schema: format },
      };
    }
  }
  return { payload, wrapped };
}

function multipart(content: Message['content'], mini = false) {
  if (!Array.isArray(content)) return stringValue(content);
  const text = content.map(part => {
    if (typeof part === 'string') return part;
    return stringValue(part?.text ?? (mini ? part?.content : part?.output_text ?? part?.data));
  });
  return text.join('') || undefined;
}

function errorLabel(code?: number | string) {
  return code ? `error (${code})` : 'error';
}

// Match in priority order. MiniMax reports some failures inside a successful HTTP response.
const miniMaxErrors: [string, (status: number, code: number | undefined, message: string) => boolean][] = [
  ['authentication failed', status => status === 401 || status === 403],
  ['rate limit', (status, code, message) => status === 429 || code === 1002 || /rate limit/i.test(message)],
  ['timeout', (status, _, message) => status === 408 || /timeout/i.test(message)],
  ['service unavailable', status => status >= 500],
];

// The three providers share a transport. Keep their request fields and response formats together.
type Format = {
  url: () => string;
  tokens: string;
  replacer?: typeof grokField;
  content: (choice?: Choice, schema?: z.ZodType) => string;
  usage: (usage: Reply['usage'], latency: number) => ProviderGenerateResult['usage'];
  failure: (response: Response, body: ApiError) => Error;
  timeout: string;
};

const formats: Record<ChatProvider, Format> = {
  openai: {
    url: getOpenAIBaseUrl,
    tokens: 'max_completion_tokens', timeout: 'OpenAI request timed out.',
    usage: (data, latencyMs) => ({
      promptTokens: data?.prompt_tokens, completionTokens: data?.completion_tokens,
      totalTokens: data?.total_tokens, latencyMs,
    }),
    content(choice) {
      return stringValue(choice?.message?.content) ?? '';
    },
    failure({ status, statusText }, { error }) {
      const message = error?.message || statusText || 'Unknown error';
      return Object.assign(new Error(`OpenAI API error (${status}): ${message}`), {
        status, param: error?.param, code: error?.code,
      });
    },
  },
  grok: {
    url: () => process.env.XAI_API_BASE_URL?.replace(/\/$/, '') ?? 'https://api.x.ai/v1',
    tokens: 'max_completion_tokens', timeout: 'Grok request timed out.',
    replacer: grokField, usage: tokenUsage,
    content(choice) {
      const message = choice?.message ?? choice?.delta;
      return multipart(message?.content) ?? message?.text ?? '';
    },
    failure({ status, statusText }, body) {
      const message = body.error?.message || body.message || statusText || 'Unknown error';
      const code = body.error?.code || body.code;
      return Object.assign(new Error(`Grok API ${errorLabel(code)}: ${message}`), { status });
    },
  },
  minimax: {
    url: () => process.env.MINIMAX_API_BASE_URL?.trim().replace(/\/$/, '') || 'https://api.minimax.io/v1',
    tokens: 'max_tokens', timeout: 'MiniMax API timeout: request timed out.',
    usage: tokenUsage,
    content(choice, schema) {
      const message = choice?.message ?? choice?.delta;
      const raw = multipart(message?.content ?? choice?.text ?? message?.text, true) ?? '';
      const text = raw.replace(/^(?:\s*<(think|thinking)\b[^>]*>[\s\S]*?(?:<\/\1>|$))+/i, '').trim();
      // These callers validate each recovered row; rejecting the array here loses valid siblings.
      if (!schema || schema === topicGenerationSchema || schema === summaryTakeawaysSchema) return text;
      try {
        // Chat can recover the completed answer before validating optional suggestions.
        if (schema === chatResponseSchema) {
          const reply = safeJsonParse<{ answer?: unknown }>(text);
          const parsed = chatResponseSchema.safeParse(reply);
          if (parsed.success) return JSON.stringify(parsed.data);
          // Preserve completed fields from repaired JSON for route-level clock normalization.
          if (typeof reply?.answer === 'string') return JSON.stringify(reply);
          throw parsed.error;
        }
        // MiniMax can wrap its JSON in a code fence or a sentence, although the prompt forbids it.
        return JSON.stringify(schema.parse(safeJsonParse(text)));
      } catch (error) {
        if (schema === chatResponseSchema && error instanceof SyntaxError) return text;
        throw new Error(`MiniMax structured output validation failed: ${errorMessage(error)}`);
      }
    },
    failure({ status, statusText }, body) {
      const message = body.base_resp?.status_msg ?? body.error?.message ?? body.message ?? statusText;
      const code = body.base_resp?.status_code;
      const kind = miniMaxErrors.find(([, matches]) => matches(status, code, message))?.[0] ?? errorLabel(code);
      return Object.assign(new Error(`MiniMax API ${kind}: ${message}`), { status });
    },
  },
};

function readContent(key: ChatProvider, reply: Reply, wrapped: boolean, schema?: z.ZodType) {
  const text = formats[key].content(reply.choices?.[0], schema);
  if (!text) throw new Error(`${providers[key].name} API returned an empty response.`);
  if (wrapped) {
    // OpenAI object roots carry array responses in an items field.
    try {
      const data = JSON.parse(text);
      if (data && typeof data === 'object' && 'items' in data) return JSON.stringify(data.items);
    } catch { /* Let the caller handle malformed output. */ }
  }
  return text;
}

function tokenUsage(usage: Reply['usage'], latencyMs: number) {
  if (!usage) return latencyMs ? { latencyMs } : undefined;
  const promptTokens = usage.prompt_tokens ?? usage.promptTokens ?? usage.input_tokens ?? usage.inputTokens;
  const completionTokens = usage.completion_tokens ?? usage.completionTokens ?? usage.output_tokens ?? usage.outputTokens;
  let totalTokens = usage.total_tokens ?? usage.totalTokens;
  if (totalTokens == null && typeof promptTokens === 'number' && typeof completionTokens === 'number') {
    totalTokens = promptTokens + completionTokens;
  }
  return { promptTokens, completionTokens, totalTokens, latencyMs };
}

export function createChatAdapter(key: ChatProvider): ProviderAdapter {
  const { name } = providers[key];
  const apiKey = providerApiKey(key);
  const { url, replacer, usage, failure, timeout } = formats[key];
  const base = url();
  const defaultModel = getProviderDefaultModel(key);
  const native = key === 'openai' && base === OPENAI_API_BASE_URL;

  // Every upstream dispatch needs its own admission, even a retry. Parse successful replies after settlement.
  function send(payload: Payload, signal?: AbortSignal) {
    return initialAIAttempt(async () => {
      signal?.throwIfAborted();
      const response = await awaitWithSignal(fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload, replacer),
        signal,
      }), signal);
      const text = await awaitWithSignal(response.text(), signal);
      signal?.throwIfAborted();
      if (response.ok) return { response, text };
      let error: ApiError = {};
      try { error = JSON.parse(text) ?? {}; } catch { /* Non-JSON errors still have a status. */ }
      const failed = failure(response, error);
      throw error.error?.code === 'unsupported_country_region_territory'
        ? Object.assign(new LocationRefusedError(failed.message), failed) : failed;
    });
  }

  return {
    defaultModel,
    async generate(params) {
      const started = Date.now();
      const model = params.model ?? getProviderModelDefaults(key).defaultModel;
      const { payload, wrapped } = buildRequest(key, params, model, native);
      const signal = requestSignal(params);
      try {
        const { response, text } = await send(payload, signal).catch((error: { status?: number; param?: string; code?: string }) => {
          // Some OpenAI reasoning models only accept the default sampling settings.
          if (key !== 'openai' || error?.status !== 400 ||
            !['temperature', 'top_p'].includes(error.param ?? '') ||
            !['unsupported_value', 'unsupported_parameter'].includes(error.code ?? '')) throw error;
          const retry = { ...payload };
          delete retry.temperature;
          delete retry.top_p;
          return send(retry, signal);
        });
        let reply: Reply & ApiError;
        try {
          reply = (text || key === 'openai') ? JSON.parse(text) ?? {} : {};
        } catch {
          throw new Error(`${name} API returned a non-JSON response.`);
        }
        if (key === 'minimax' && reply.base_resp?.status_code) throw failure(response, reply);
        return {
          content: readContent(key, reply, wrapped, params.zodSchema),
          provider: key, model: reply.model ?? model,
          usage: usage(reply.usage, Date.now() - started),
        };
      } catch (error) {
        if (error instanceof DOMException && (error.name === 'TimeoutError' || (key !== 'openai' && error.name === 'AbortError'))) {
          throw new Error(timeout);
        }
        throw error;
      }
    },
  };
}
