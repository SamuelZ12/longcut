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

export interface ProviderAdapter {
  readonly defaultModel: string;
  generate(params: ProviderGenerateParams): Promise<ProviderGenerateResult>;
}
