import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { NextRequest, NextResponse } from 'next/server';
import { settleAfterDeparture } from '@/lib/after-departure';
import { analysisRpc } from '@/lib/supabase/analysis-rpc';
import { dependencyUnavailable, requireAcknowledgement } from '@/lib/dependency-unavailable';
import { supadataNativeCacheIdentity } from '@/lib/supadata-transcript-provider';
import { retryDetails } from '@/lib/api-error';
import { extractVideoId } from '@/lib/utils';
import { withoutOverlaps } from '@/lib/transcript-sentence-merger';
import { awaitWithSignal, requestDeadline } from '@/lib/promise-utils';

const ownerContext = new AsyncLocalStorage<{ key: string; owner: string; signal: AbortSignal; possiblyDispatched: boolean }>();
const FOLLOWER_WAIT_MS = 25_000;
const LEADER_WORK_MS = 45_000; // Leaves 15s of the database lease for publication/transport.
type CachedTranscript = {
  transcript: { text: string; start: number; duration: number }[];
  transcriptDuration: number;
  isPartial: false;
  language?: string;
  availableLanguages?: string[];
  videoDuration?: number;
};
type State = { state: 'hit'; payload: CachedTranscript } |
  { state: 'leader'; owner: string } | { state: 'waiting'; retry_at: string } | { state: 'miss' };

const rpc = analysisRpc('transcript-cache');

function state(value: unknown): State {
  const result = value as State | null;
  if (result?.state === 'miss' || (result?.state === 'leader' && typeof result.owner === 'string' &&
    /^[0-9a-f-]{36}$/i.test(result.owner)) || (result?.state === 'waiting' &&
    typeof result.retry_at === 'string' && Number.isFinite(Date.parse(result.retry_at)))) return result;
  if (result?.state === 'hit' && result.payload && Array.isArray(result.payload.transcript) &&
    result.payload.transcript.length > 0 && result.payload.isPartial === false &&
    typeof result.payload.transcriptDuration === 'number' && Number.isFinite(result.payload.transcriptDuration) &&
    result.payload.transcriptDuration >= 0 && result.payload.transcript.every(segment => segment &&
      typeof segment.text === 'string' && segment.text.trim().length > 0 &&
      Number.isFinite(segment.start) && segment.start >= 0 && Number.isFinite(segment.duration) && segment.duration >= 0) &&
    (result.payload.language === undefined || typeof result.payload.language === 'string') &&
    (result.payload.availableLanguages === undefined || (Array.isArray(result.payload.availableLanguages) &&
      result.payload.availableLanguages.every(language => typeof language === 'string')))) return result;
  throw dependencyUnavailable('transcript-cache-response');
}

/** Fence a slow leader immediately before it can authorize paid dispatch. */
export async function assertTranscriptCacheOwner(possibleDispatch = false): Promise<void> {
  const owner = ownerContext.getStore();
  if (!owner) throw dependencyUnavailable('transcript-cache-lease');
  const valid = await rpc('transcript_cache_assert_owner', { p_key: owner.key, p_owner: owner.owner }, owner.signal);
  requireAcknowledgement('transcript-cache-lease', valid);
  owner.signal.throwIfAborted();
  if (possibleDispatch) owner.possiblyDispatched = true;
}

function hit(payload: CachedTranscript, expectedDuration?: number): NextResponse {
  // Do not replay another visitor's request correlation identifier.
  const requestId = crypto.randomUUID();
  const duration = payload.transcriptDuration;
  // Entries live for 30 days, so some still hold overlapping captions.
  return NextResponse.json({ ...payload, transcript: withoutOverlaps(payload.transcript), requestId, transcriptCache: 'hit',
    isPartial: expectedDuration ? duration < expectedDuration * 0.5 : false,
    coverageRatio: expectedDuration ? Math.round(duration / expectedDuration * 100) : undefined,
  }, {
    headers: { 'Cache-Control': 'no-store', 'x-request-id': requestId },
  });
}

/** Captions this server fetched for anyone in the last 30 days. Never starts a fetch. */
export async function recentCaptions(video: string, lang?: string) {
  const result = state(await rpc('transcript_cache_read', { p_key: supadataNativeCacheIdentity(video, lang?.toLowerCase()) }));
  return result.state === 'hit' ? { ...result.payload, transcript: withoutOverlaps(result.payload.transcript) } : null;
}

/** Fetches captions for everyone waiting on this key, and shares them before answering. */
async function lead(key: string, owner: string, visitor: AbortSignal, fresh: (signal?: AbortSignal) => Promise<NextResponse>) {
  // Before the paid request, a visitor who leaves stops the work. After it, the captions are being paid for either way:
  // finishing puts them in the cache, where stopping would lose them and hold them back from everyone.
  const departure = new AbortController();
  const { signal, close } = requestDeadline(LEADER_WORK_MS, departure.signal);
  const context = { key, owner, signal, possiblyDispatched: false };
  const leave = () => { if (!context.possiblyDispatched) departure.abort(visitor.reason); };
  visitor.addEventListener('abort', leave, { once: true });
  if (visitor.aborted) leave();
  let response: NextResponse;
  try {
    signal.throwIfAborted();
    response = await awaitWithSignal(ownerContext.run(context, () => fresh(signal)), signal);
  } catch (error) {
    // A lost response/transition may follow vendor acceptance. Never release into an immediate retry.
    await rpc('transcript_cache_finish', { p_key: key, p_owner: owner, p_payload: null, p_uncertain: context.possiblyDispatched });
    throw dependencyUnavailable('transcript-acquisition', error);
  } finally {
    visitor.removeEventListener('abort', leave);
    close();
  }
  const payload = await awaitWithSignal(response.clone().json(), AbortSignal.timeout(5000));
  const reusable = response.ok && payload.outcome === 'success' && payload.isPartial === false;
  const uncertain = payload.outcome === 'unknown_upstream_acceptance' || (response.status >= 500 && context.possiblyDispatched);
  // Correlation/coverage belong to the request, not the shared caption record.
  const stored = { ...payload };
  delete stored.requestId;
  delete stored.coverageRatio;
  if (reusable) state({ state: 'hit', payload: stored });
  // Persist before responding, independently of subsequent highlights or customer-credit writes.
  const published = await rpc('transcript_cache_finish', {
    p_key: key, p_owner: owner, p_payload: reusable ? stored : null, p_uncertain: uncertain,
  });
  requireAcknowledgement('transcript-cache-publication', published);
  return response;
}

/** Called after server eligibility, before claiming a fresh initial operation. */
export async function reuseTranscript(request: NextRequest, fresh: (signal?: AbortSignal) => Promise<NextResponse>): Promise<NextResponse> {
  const { url, lang, refresh, expectedDuration } = await request.clone().json();
  const video = extractVideoId(url);
  if (!video || (lang !== undefined && (typeof lang !== 'string' ||
    !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(lang))) ||
    (refresh !== undefined && typeof refresh !== 'boolean') || (expectedDuration !== undefined &&
      (typeof expectedDuration !== 'number' || !Number.isFinite(expectedDuration) || expectedDuration <= 0))) {
    return NextResponse.json({ error: 'Invalid transcript request' }, { status: 400 });
  }
  request.signal.throwIfAborted();
  const key = supadataNativeCacheIdentity(video, lang?.toLowerCase());
  let result = state(await rpc('transcript_cache_acquire', { p_key: key, p_refresh: refresh === true }, request.signal));
  if (result.state === 'hit') return hit(result.payload, expectedDuration);
  if (result.state === 'leader') {
    const leading = lead(key, result.owner, request.signal, fresh);
    settleAfterDeparture(leading);
    return leading;
  }
  const deadline = Date.now() + FOLLOWER_WAIT_MS;
  const { signal, close } = requestDeadline(FOLLOWER_WAIT_MS, request.signal);
  // Followers never elect or dispatch, even if the leader disappears while they wait.
  try {
    while (result.state === 'waiting' && Date.now() < deadline) {
      await delay(Math.min(250, deadline - Date.now()), undefined, { signal });
      result = state(await rpc('transcript_cache_read', { p_key: key }, signal));
      if (result.state === 'hit') return hit(result.payload, expectedDuration);
    }
  } catch (error) {
    if (!signal.aborted || request.signal.aborted) throw dependencyUnavailable('transcript-cache-wait', error);
  } finally { close(); }
  const resetAt = result.state === 'waiting' ? result.retry_at : new Date(Date.now() + 1000).toISOString();
  const { headers, retryAfter } = retryDetails(resetAt);
  return NextResponse.json({ code: 'TRANSCRIPT_SPEND_THROTTLED', reason: 'cooldown',
    error: 'A shared transcript request is pending. Please wait before explicitly retrying.', resetAt, retryAfter,
  }, { status: 429, headers });
}
