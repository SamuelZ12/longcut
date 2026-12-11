import {
  getProviderBehavior,
  normalizeProviderKey,
} from './provider-config';

export function shouldForceSmartModeOnClient(): boolean {
  const configuredClientProvider = normalizeProviderKey(
    process.env.NEXT_PUBLIC_AI_PROVIDER
  );

  if (!configuredClientProvider) {
    return false;
  }

  return getProviderBehavior(configuredClientProvider).forceSmartModeOnClient;
}
