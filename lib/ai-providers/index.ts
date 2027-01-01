import { errorMessage } from '../error-message';
import { createChatAdapter } from './chat-completions';
import { createGeminiAdapter } from './gemini-adapter';
import {
  availableProviders, getEffectiveProviderKey, getProviderFallbackOrder, providers, type ProviderKey,
} from './provider-config';
import { LocationRefusedError, type ProviderGenerateParams } from './types';

export { LocationRefusedError, type ProviderGenerateParams } from './types';
export {
  availableProviders, getEffectiveProviderKey, getProviderBehavior, getProviderModelDefaults, type ProviderKey,
} from './provider-config';

export function backupProvider(failed: ProviderKey, error: unknown, available?: ProviderKey[]) {
  return getProviderFallbackOrder(failed, available)
    .find(name => !(error instanceof LocationRefusedError && providers[name].refusesHongKong));
}

function adapter(key: ProviderKey) {
  if (!availableProviders().includes(key)) {
    throw new Error(`AI provider "${key}" is not configured. Please supply the required environment variables.`);
  }
  return key === 'gemini' ? createGeminiAdapter() : createChatAdapter(key);
}

/** One provider and no backup. Only highlight generation uses this: it picks its own backup, because that one needs other prompts. */
export async function generateWithProvider(provider: string, params: ProviderGenerateParams) {
  params.signal?.throwIfAborted();
  return adapter(getEffectiveProviderKey(provider)).generate(params);
}

export async function generateStructuredContent(params: ProviderGenerateParams) {
  params.signal?.throwIfAborted();
  const key = getEffectiveProviderKey();
  const primary = adapter(key);
  try {
    return await primary.generate(params);
  } catch (error) {
    params.signal?.throwIfAborted();
    const refused = error instanceof LocationRefusedError;
    const status = (error as { status?: number } | null)?.status;
    const retryable = status && status >= 400
      ? [408, 429, 500, 502, 503, 504].includes(status)
      : /rate limit|\b(?:408|429|50[0234])\b|service unavailable|time(?:d )?out|overload/i.test(errorMessage(error));
    const next = retryable || refused ? backupProvider(key, error, availableProviders()) : undefined;
    if (!next) throw error;
    try {
      return await adapter(next).generate({ ...params, model: undefined });
    } catch (backupError) {
      params.signal?.throwIfAborted();
      console.error(`Fallback provider ${next} failed`);
      // After a location refusal, only the backup read the request, so only its answer explains the failure.
      throw refused ? backupError : error;
    }
  }
}
