import { awaitWithSignal } from './promise-utils';
import { MAX_TRANSLATION_TEXTS, type TranslationContext } from './translation/shared';
import { DependencyUnavailableError } from './dependency-unavailable';

interface TranslationRequest {
  text: string;
  cacheKey: string;
  targetLanguage: string;
  context?: TranslationContext;
  resolve: (translation: string) => void;
  reject: (error: Error) => void;
}

function wait(ms: number, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout>;
  const delay = new Promise<void>(resolve => { timer = setTimeout(resolve, ms); });
  return awaitWithSignal(delay, signal).finally(() => clearTimeout(timer));
}

const rateLimited = (error: unknown) => /429|rate limit/.test(String(error));

export async function fetchTranslations(
  paidFetch: typeof fetch, texts: string[], targetLanguage: string, context?: TranslationContext, retries = 0, signal?: AbortSignal,
): Promise<(string | null)[]> {
  const body = JSON.stringify({ texts, targetLanguage, context });
  for (let attempt = 0; ; attempt++) {
    try {
      signal?.throwIfAborted();
      const response = await awaitWithSignal(paidFetch('/api/translate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal,
      }), signal);
      if (response.status === 503) throw new DependencyUnavailableError('translation');
      if (response.ok) return (await awaitWithSignal(response.json(), signal)).translations;
      if (response.status !== 429) throw new Error(`Translation API error: ${response.status}`);
      if (attempt >= retries) throw new Error(`Translation API rate limit exceeded after ${retries} retries`);
      const seconds = parseInt(response.headers.get('Retry-After') ?? '', 10);
      await wait(seconds * 1000 || Math.min(1000 * 2 ** attempt, 10000), signal);
    } catch (error) {
      if (!rateLimited(error) || attempt >= retries) throw error;
    }
  }
}

export class TranslationBatcher {
  private readonly queue: TranslationRequest[] = [];
  private active?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private blocked?: DependencyUnavailableError;

  constructor(
    private readonly delay = 20,
    private readonly maxSize = 1000,
    private readonly cache: Map<string, string>,
    private readonly retries = 3,
    private readonly throttle = 200,
    private readonly onError?: (error: Error, isRateLimitError: boolean) => void,
    private readonly paidFetch: typeof fetch = fetch,
  ) {
    if (maxSize < 1 || maxSize > MAX_TRANSLATION_TEXTS) throw new Error(`maxBatchSize must be between 1 and ${MAX_TRANSLATION_TEXTS}`);
  }

  async translate(text: string, cacheKey: string, targetLanguage: string, context?: TranslationContext) {
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (this.blocked) throw this.blocked;

    return new Promise<string>((resolve, reject) => {
      this.queue.push({ text, cacheKey, targetLanguage, context, resolve, reject });
      if (this.active) return;
      if (this.queue.length >= this.maxSize) void this.drain();
      else this.timer ??= setTimeout(() => this.drain(), this.delay);
    });
  }

  clear() {
    this.active?.abort();
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const request of this.queue.splice(0)) request.resolve(request.text);
  }

  private async drain() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active = new AbortController();
    const { signal } = this.active;
    const groups = new Map<string, TranslationRequest[]>();
    for (const request of this.queue.splice(0, this.maxSize)) {
      const group = groups.get(request.targetLanguage) ?? [];
      group.push(request);
      groups.set(request.targetLanguage, group);
    }

    try {
      let first = true;
      for (const [language, requests] of groups) {
        if (this.blocked) {
          for (const request of requests) request.reject(this.blocked);
          continue;
        }
        if (!first && this.throttle > 0) await wait(this.throttle, signal).catch(() => {});
        first = false;
        await this.translateGroup(language, requests, signal);
      }
    } finally {
      this.active = undefined;
      if (this.queue.length) this.timer = setTimeout(() => this.drain(), 0);
    }
  }

  private async translateGroup(language: string, requests: TranslationRequest[], signal: AbortSignal) {
    const texts = [...new Set(requests.map(request => request.text))];
    try {
      const values = await fetchTranslations(this.paidFetch, texts, language, requests[0].context, this.retries, signal);
      signal.throwIfAborted();
      const byText = new Map(texts.map((text, i) => [text, values[i]]));
      const failed = new Error('Some texts were not translated');
      for (const request of requests) {
        const value = byText.get(request.text);
        if (typeof value === 'string') {
          this.cache.set(request.cacheKey, value);
          request.resolve(value);
        } else request.reject(failed);
      }
      if (values.some(value => typeof value !== 'string')) this.onError?.(failed, false);
    } catch (error) {
      // Once paid work is blocked, even groups already removed from the queue must stop.
      if (error instanceof DependencyUnavailableError) {
        this.blocked = error;
        for (const request of [...requests, ...this.queue.splice(0)]) request.reject(error);
      } else {
        // A language change is not a failure, so the texts it cancels stay as they are.
        for (const request of requests) {
          if (signal.aborted) request.resolve(request.text);
          else request.reject(error as Error);
        }
      }
      if (!signal.aborted) this.onError?.(error as Error, rateLimited(error));
    }
  }
}
