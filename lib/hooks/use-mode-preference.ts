'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import type { TopicGenerationMode } from '@/lib/types';
import { createClient } from '@/lib/supabase/client';
import { checked } from '@/lib/supabase/result';
import { useAuth } from '@/contexts/auth-context';
import { shouldForceSmartModeOnClient } from '@/lib/ai-providers/provider-config';

const STORAGE_KEY = 'tldw-mode-preference';

function localMode() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    console.error('Failed to load mode preference from localStorage:', error);
  }
}

async function profileMode(id: string) {
  try {
    const { data } = checked(await createClient().from('profiles').select('topic_generation_mode').eq('id', id).single());
    return data?.topic_generation_mode;
  } catch (error) {
    console.error('Failed to load mode preference from database:', error);
    return localMode();
  }
}

function useSavedMode() {
  const userId = useAuth().user?.id;
  const [mode, setMode] = useState<TopicGenerationMode>('fast');
  const [isLoading, setIsLoading] = useState(true);
  const pendingRead = useRef<AbortController | null>(null);
  const writes = useRef(Promise.resolve());

  useEffect(() => {
    const read = new AbortController();
    pendingRead.current = read;
    function apply(value: unknown) {
      if (read.signal.aborted) return;
      if (value === 'smart' || value === 'fast') setMode(value);
      setIsLoading(false);
    }
    if (userId) void profileMode(userId).then(apply);
    else apply(localMode());
    return () => read.abort();
  }, [userId]);

  const update = useCallback(async (choice: TopicGenerationMode) => {
    pendingRead.current?.abort();
    setMode(choice);
    setIsLoading(false);
    try {
      localStorage.setItem(STORAGE_KEY, choice);
    } catch (error) {
      console.error('Failed to save mode preference to localStorage:', error);
    }

    if (!userId) return;
    // Keep writes in click order so the last choice also wins on the next visit.
    writes.current = writes.current.then(async () => {
      checked(await createClient().from('profiles').update({
        topic_generation_mode: choice, updated_at: new Date().toISOString(),
      }).eq('id', userId));
    }).catch(error => console.error('Failed to save mode preference to database:', error));
    return writes.current;
  }, [userId]);

  return { mode, setMode: update, isLoading };
}

// This provider setting is fixed for the whole build. A locked selector has
// no local preference or profile to load, subscribe to, or update.
const smartOnly: ReturnType<typeof useSavedMode> = {
  mode: 'smart', isLoading: false, setMode: async () => {},
};
export const useModePreference = shouldForceSmartModeOnClient() ? () => smartOnly : useSavedMode;
