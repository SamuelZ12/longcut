import { stringValue } from '@/lib/fields';
import { useState, useCallback, useRef, useEffect } from 'react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import type { SubscriptionSummary } from '@/lib/subscription-manager';

const MINUTE = 60_000;

interface Account {
  signal: AbortSignal;
  status: SubscriptionSummary | null;
  expires: number;
  pending?: Promise<SubscriptionSummary | null>;
  lastToast: number;
}

export function fetchPlanResponse(signal?: AbortSignal) {
  return fetch('/api/subscription/status', { signal, cache: 'no-store', headers: { 'Content-Type': 'application/json' } });
}

async function requestStatus(signal: AbortSignal) {
  const response = await fetchPlanResponse(signal);
  if (response.status !== 401 || signal.aborted) return response;

  try {
    const { data } = await createClient().auth.getSession();
    if (data.session) return fetchPlanResponse(signal);
  } catch (error) {
    console.warn('Session refresh failed:', error);
  }
  return response;
}

type Lookup = { status: SubscriptionSummary | null; signIn?: boolean; message?: string };

async function readPlan(signal: AbortSignal): Promise<Lookup> {
  try {
    const response = await requestStatus(signal);
    if (response.status === 401) return { status: null, signIn: true };
    if (response.ok) return { status: await response.json() };
    const body = await response.json().catch(() => null);
    const message = stringValue(body?.error) ?? 'Failed to check subscription status. Please try again.';
    return { status: null, message };
  } catch (error) {
    if (!signal.aborted) console.error('Failed to fetch subscription status:', error);
    return { status: null, message: 'Unable to check your subscription right now.' };
  }
}

interface UseSubscriptionOptions {
  user: { id: string } | null;
  onAuthRequired?: () => void;
}

export function useSubscription({ user, onAuthRequired }: UseSubscriptionOptions) {
  const userId = user?.id;
  const [isCheckingSubscription, setChecking] = useState(false);
  const [subscriptionStatus, setStatus] = useState<SubscriptionSummary | null>(null);
  const account = useRef<Account | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const cache: Account = { signal: controller.signal, status: null, expires: 0, lastToast: 0 };
    account.current = cache;
    setStatus(null);
    setChecking(false);

    let hiddenAt = Date.now();
    function visibilityChanged() {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      if (cache.status && Date.now() - hiddenAt > MINUTE) cache.expires = 0;
    }
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [userId]);

  const fetchSubscriptionStatus = useCallback(async ({ force = false, retry = false } = {}) => {
    const cache = account.current;
    if (!userId || !cache || cache.signal.aborted) return null;
    if (!force && cache.pending) return cache.pending;
    if (!force && (cache.status || !retry) && Date.now() < cache.expires) return cache.status;

    setChecking(true);
    const pending = readPlan(cache.signal).then(({ status, signIn, message }) => {
      // A forced refresh supersedes any earlier response, even if the refresh failed.
      if (cache.signal.aborted || cache.pending !== pending) return null;
      cache.pending = undefined;
      cache.expires = Date.now() + MINUTE;
      cache.status = status;
      setStatus(status);
      setChecking(false);
      if (signIn) onAuthRequired?.();
      if (message !== undefined && (retry || Date.now() - cache.lastToast > MINUTE)) {
        toast.error(message);
        cache.lastToast = Date.now();
      }
      return status;
    });
    cache.pending = pending;
    return pending;
  }, [userId, onAuthRequired]);

  return { subscriptionStatus, isCheckingSubscription, fetchSubscriptionStatus };
}
