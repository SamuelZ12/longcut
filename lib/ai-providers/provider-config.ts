export const OPENAI_API_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_NATIVE_DEFAULT_MODEL = 'gpt-6.1-terra';
export const GEMINI_MODELS = ['gemini-2.5-flash-lite', 'gemini-4-hydrogen'] as const;

interface Provider {
  name: string;
  env: string;
  model: string;
  /** Cloudflare serves some visitors from Hong Kong. A provider that refuses it cannot be their backup. */
  refusesHongKong: boolean;
}

// In priority order, also used when a provider has to fall back.
export const providers = {
  grok: { name: 'Grok', env: 'XAI_API_KEY', model: 'grok-4-1-fast-non-reasoning', refusesHongKong: false },
  gemini: { name: 'Gemini', env: 'GEMINI_API_KEY', model: GEMINI_MODELS[0], refusesHongKong: true },
  minimax: { name: 'MiniMax', env: 'MINIMAX_API_KEY', model: 'MiniMax-M3', refusesHongKong: false },
  openai: { name: 'OpenAI', env: 'OPENAI_API_KEY', model: 'gpt-5-mini', refusesHongKong: true },
} satisfies Record<string, Provider>;
export type ProviderKey = keyof typeof providers;
const priority = Object.keys(providers) as ProviderKey[];

export function normalizeProviderKey(value?: string | null) {
  const name = value?.trim().toLowerCase();
  return priority.find(key => key === name);
}

export function providerApiKey(key: ProviderKey) {
  const { name, env } = providers[key];
  const token = process.env[env];
  if (!token) throw new Error(`${env} is required to use the ${name} provider. Set the environment variable and try again.`);
  return token;
}

export function availableProviders() {
  return priority.filter(key => process.env[providers[key].env]);
}

export function getEffectiveProviderKey(preferred?: string): ProviderKey {
  const name = preferred ?? process.env.AI_PROVIDER ?? process.env.NEXT_PUBLIC_AI_PROVIDER;
  return normalizeProviderKey(name) ?? availableProviders()[0] ?? 'grok';
}

export function getOpenAIBaseUrl() {
  return process.env.OPENAI_BASE_URL?.replace(/\/$/, '') ?? OPENAI_API_BASE_URL;
}

export function getProviderDefaultModel(key: ProviderKey) {
  if (key === 'openai' && getOpenAIBaseUrl() === OPENAI_API_BASE_URL) return OPENAI_NATIVE_DEFAULT_MODEL;
  return providers[key].model;
}

export function getProviderModelDefaults(preferred?: string) {
  const key = getEffectiveProviderKey(preferred);
  const overrides = key === getEffectiveProviderKey() ? process.env : undefined;
  const defaultModel = overrides?.AI_DEFAULT_MODEL?.trim() || getProviderDefaultModel(key);
  const fastModel = overrides?.AI_FAST_MODEL ?? defaultModel;
  const proModel = overrides?.AI_PRO_MODEL ?? (key === 'gemini' ? GEMINI_MODELS[1] : fastModel);
  return { defaultModel, fastModel, proModel };
}

export function getProviderBehavior(key: ProviderKey) {
  return { forceFullTranscriptTopicGeneration: key === 'grok', forceSmartModeOnClient: key !== 'gemini' };
}

export function getProviderFallbackOrder(current?: ProviderKey, available: ProviderKey[] = priority) {
  return priority.filter(key => key !== current && available.includes(key));
}

export function shouldForceSmartModeOnClient() {
  const key = normalizeProviderKey(process.env.NEXT_PUBLIC_AI_PROVIDER);
  return !!key && getProviderBehavior(key).forceSmartModeOnClient;
}
