import type { ZodTypeAny } from 'zod';
import type { ProviderKey } from './provider-config';

export interface ProviderGenerateParams {
  prompt: string;
  model?: string;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  zodSchema?: ZodTypeAny;
  schemaName?: string;
  metadata?: Record<string, unknown>;
}

export interface ProviderGenerateResult {
  content: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    latencyMs?: number;
  };
  provider: ProviderKey;
  model: string;
}

/** Every adapter throws this when its provider refuses the visitor's location, so one rule can pick the backup. */
export class LocationRefusedError extends Error {}

export interface ProviderAdapter {
  readonly defaultModel: string;
  generate(params: ProviderGenerateParams): Promise<ProviderGenerateResult>;
}
