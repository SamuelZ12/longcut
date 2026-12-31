import { errorMessage } from '../error-message';
import { createChatAdapter } from './chat-completions';
import { createGeminiAdapter, GeminiLocationError } from './gemini-adapter';
import {
  availableProviders, getEffectiveProviderKey, getProviderFallbackOrder, type ProviderKey,
} from './provider-config';
import type { ProviderGenerateParams } from './types';

export type { ProviderGenerateParams } from './types';
export {
  availableProviders, getEffectiveProviderKey, getProviderBehavior, getProviderModelDefaults, type ProviderKey,
} from './provider-config';

export function refusesLocation(error: unknown) {
  return error instanceof GeminiLocationError
    || (error as { code?: string } | null)?.code === 'unsupported_country_region_territory';
}

// Cloudflare serves some visitors from Hong Kong, which OpenAI and Gemini both refuse.
export function backupProvider(failed: ProviderKey, error: unknown, available?: ProviderKey[]) {
  return getProviderFallbackOrder(failed, available)
    .find(name => !refusesLocation(error) || !['openai', 'gemini'].includes(name));
}

function adapter(key: ProviderKey) {
  if (!availableProviders().includes(key)) {
    throw new Error(`AI provider "${key}" is not configured. Please supply the required environment variables.`);
  }
  return key === 'gemini' ? createGeminiAdapter() : createChatAdapter(key);
}

export async function generateStructuredContent({
  provider, ...params
}: ProviderGenerateParams & { provider?: string }) {
  params.signal?.throwIfAborted();
  const key = getEffectiveProviderKey(provider);
  const primary = adapter(key);
  try {
    return await primary.generate(params);
  } catch (error) {
    params.signal?.throwIfAborted();
    // Explicit provider choices manage their own retries, including highlight generation.
    const status = (error as { status?: number } | null)?.status;
    const retryable = status && status >= 400
      ? [408, 429, 500, 502, 503, 504].includes(status)
      : /rate limit|\b(?:408|429|50[0234])\b|service unavailable|time(?:d )?out|overload/i.test(errorMessage(error));
    if (provider || !(retryable || refusesLocation(error))) throw error;
    const next = backupProvider(key, error, availableProviders());
    if (!next) throw error;
    try {
      return await adapter(next).generate({ ...params, model: undefined });
    } catch (backupError) {
      params.signal?.throwIfAborted();
      console.error(`Fallback provider ${next} failed`);
      // After a location refusal, only the backup read the request, so only its answer explains the failure.
      throw refusesLocation(error) ? backupError : error;
    }
  }
}
