import { generateStructuredContent, type ProviderGenerateParams } from './ai-providers';

type Options = Omit<ProviderGenerateParams, 'prompt'> & { provider?: string };

export async function generateAIResponse(prompt: string, options: Options = {}) {
  const result = await generateStructuredContent({ prompt, ...options });
  return result.content;
}
