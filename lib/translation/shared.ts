export const MAX_TRANSLATION_TEXTS = 10_000;

export type TranslationScenario = 'transcript' | 'chat' | 'topic' | 'general';

export interface TranslationContext {
  scenario?: TranslationScenario;
  videoTitle?: string;
  topicKeywords?: string[];
  preserveFormatting?: boolean;
}

export function chunks<T>(items: T[], size: number) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

// Keep both export requests and model workers bounded. Only the server staggers starts.
export async function mapTranslationBatches<T, R>(items: T[], run: (batch: T[]) => Promise<R>, stagger = false) {
  const batches = chunks(items, 100);
  const results: R[] = [];
  let next = 0;
  async function worker() {
    if (stagger) await new Promise(resolve => setTimeout(resolve, Math.random() * 100));
    while (next < batches.length) {
      const index = next++;
      results[index] = await run(batches[index]);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(6, batches.length) }, worker));
    return results;
  } finally {
    next = batches.length;
  }
}
