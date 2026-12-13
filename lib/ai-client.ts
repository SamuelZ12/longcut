import { initialAIContext } from './initial-ai-context';
import { generateStructuredContent, type ProviderGenerateParams } from './ai-providers';

type Options = Omit<ProviderGenerateParams, 'prompt'> & { provider?: string };

export async function generateAIResponse(prompt: string, options: Options = {}) {
  const signal = options.signal ?? initialAIContext.getStore()?.flow.signal;
  const result = await generateStructuredContent({ prompt, ...options, signal });
  return result.content;
}
