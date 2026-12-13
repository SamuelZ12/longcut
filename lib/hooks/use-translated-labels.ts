import { resolveWhileActive } from '../promise-utils';
import { useEffect, useState } from 'react';
import type { TranslationRequestHandler } from '@/lib/types';

// Commit related UI labels together so one failing translation cannot mix languages.
export function useTranslatedLabels<Key extends string>(
  defaults: Record<Key, string>,
  language: string | null | undefined,
  translate: TranslationRequestHandler | undefined,
  cacheKey: (key: Key, language: string) => string,
) {
  const [resolved, setResolved] = useState<{ language: string; labels: typeof defaults }>();
  useEffect(() => {
    if (!language || !translate) return setResolved(undefined);

    const result = { ...defaults };
    const requests = (Object.keys(defaults) as Key[]).map(async key => {
      result[key] = await translate(defaults[key], cacheKey(key, language));
    });
    return resolveWhileActive(Promise.all(requests).then(() => result), defaults, labels => setResolved({ language, labels }));
  }, [defaults, language, translate, cacheKey]);
  return resolved && resolved.language === language ? resolved.labels : defaults;
}

export function useTopicTranslation(
  text: string, key: string | null, translate?: TranslationRequestHandler, pending = 'Translating...',
) {
  const [label, setLabel] = useState(text);
  useEffect(() => {
    if (!key || !translate) return setLabel(text);
    setLabel(pending);
    return resolveWhileActive(translate(text, key, 'topic'), text, result => setLabel(result || text));
  }, [text, key, translate, pending]);
  return label;
}
