import { initialAIContext } from './initial-ai-context';
import { generateStructuredContent, generateWithProvider, type ProviderGenerateParams, type ProviderKey } from './ai-providers';

type Options = Omit<ProviderGenerateParams, 'prompt'>;

const withFlowSignal = (prompt: string, options: Options) =>
  ({ prompt, ...options, signal: options.signal ?? initialAIContext.getStore()?.flow.signal });

/** The way to ask a model for text. Another provider answers if the first is down or refuses the visitor's location. */
export async function generateAIResponse(prompt: string, options: Options = {}) {
  return (await generateStructuredContent(withFlowSignal(prompt, options))).content;
}

/** Without a backup. The lint rules allow it only where the caller picks one. */
export async function askOneProvider(provider: ProviderKey, prompt: string, options: Options = {}) {
  return (await generateWithProvider(provider, withFlowSignal(prompt, options))).content;
}
