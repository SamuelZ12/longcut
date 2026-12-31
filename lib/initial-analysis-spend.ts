import { dateValue } from '@/lib/fields';
import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { apiError, retryDetails, unavailableResponse } from '@/lib/api-error';
import { checked } from './supabase/result';
import { analysisRpc } from '@/lib/supabase/analysis-rpc';
import { createClient } from '@/lib/supabase/server';
import { GUEST_LIMIT_MESSAGE } from '@/lib/limit-message';
import { transcriptEligibility } from '@/lib/transcript-spend';
import { setGuestCookies } from '@/lib/guest-usage';
import { DependencyUnavailableError, dependencyUnavailable, requireAcknowledgement } from '@/lib/dependency-unavailable';
import { settleAfterDeparture } from '@/lib/after-departure';
import { serverCaptions } from '@/lib/server-captions';
import { awaitWithSignal } from '@/lib/promise-utils';
import { isUuidV4 } from '@/lib/request-identity';
import { isFiller, sameCaptions } from '@/lib/topic-utils';
import { hasCaptions } from '@/lib/validation';
import { cachedAnalysis, findAnalysis } from '@/lib/video-cache';
import { extractVideoId } from '@/lib/utils';
import { assertInitialAIAdmission, initialAIContext, type AnalysisFlow } from '@/lib/initial-ai-context';

type Operation = 'transcript' | 'summary' | 'preview' | 'questions' | 'highlights' | 'themes';
const rpc = analysisRpc('initial-analysis-spend');

class IntentError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly resetAt?: string) { super(message); }
}

const signInRequired = () => new IntentError(401, 'ANALYSIS_ELIGIBILITY_REQUIRED', GUEST_LIMIT_MESSAGE);
const missingIntent = () => new IntentError(409, 'ANALYSIS_INTENT_REQUIRED', 'Choose Analyze video to start generation.');

export function initialAnalysisErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof DependencyUnavailableError) return unavailableResponse();
  if (!(error instanceof IntentError)) return null;
  const { headers, retryAfter } = retryDetails(error.resetAt);
  return NextResponse.json({
    error: error.message, code: error.code, resetAt: error.resetAt, retryAfter, requiresAuth: error.status === 401,
  }, { status: error.status, headers });
}

export function requestError(error: unknown) {
  if (error instanceof SyntaxError) return apiError(400, 'Invalid JSON');
  const response = initialAnalysisErrorResponse(error);
  if (response) return response;
  throw error;
}

async function eligible(videoId: string): Promise<AnalysisFlow['identity']> {
  const identity = await transcriptEligibility(videoId);
  if (identity.allowed) return identity;
  if (identity.requiresAuth) throw signInRequired();
  throw overAllowance(identity);
}

function overAllowance({ message, resetAt }: { message: string; resetAt?: string }) {
  return new IntentError(403, 'ANALYSIS_ELIGIBILITY_REQUIRED', message, resetAt);
}

// Past the limit, a paid video ID must not carry another video's captions.
async function hasOwnCaptions(videoId: string, transcript: unknown, videoInfo: unknown) {
  if (!hasCaptions(transcript)) return false;
  const row = await findAnalysis(await createClient(), videoId);
  return (!!row && sameCaptions(transcript, cachedAnalysis(row).transcript))
    || !!await serverCaptions(videoId, transcript, videoInfo ?? undefined);
}

export async function createInitialAnalysisFlow(videoId: unknown, signal?: AbortSignal): Promise<NextResponse> {
  if (typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId)) {
    throw new IntentError(400, 'INVALID_VIDEO', 'A valid video ID is required.');
  }
  const identity = await eligible(videoId);
  const flowId = await rpc('create_initial_analysis_flow', { p_video: videoId, p_tier: identity.tier, p_identifiers: identity.identifiers }, signal);
  if (flowId === null) throw signInRequired();
  if (!isUuidV4(flowId)) throw dependencyUnavailable('initial-analysis-response');
  const response = NextResponse.json({ flowId, videoId }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  setGuestCookies(response, identity.guest);
  return response;
}

function requireValidFlow(valid: unknown) {
  if (valid === false) throw new IntentError(409, 'ANALYSIS_INTENT_REQUIRED', 'This analysis request expired or was already used. Start a new analysis.');
  requireAcknowledgement('initial-analysis-response', valid);
}

function operation<T>(flow: AnalysisFlow, name: Operation, work: () => Promise<T>): Promise<T> {
  const running = runOperation(flow, name, work);
  settleAfterDeparture(running);
  return running;
}

async function runOperation<T>(flow: AnalysisFlow, name: Operation, work: () => Promise<T>): Promise<T> {
  requireValidFlow(await rpc('claim_initial_analysis_operation', { p_flow: flow.id, p_video: flow.videoId,
    p_identifiers: flow.identity.identifiers, p_operation: name, p_tier: flow.identity.tier }, flow.signal));
  let admissionFailure: unknown;
  function assertHealthy() {
    if (admissionFailure) throw admissionFailure;
  }

  async function finish(id: string, uncertain: boolean) {
    const done = await rpc('finish_initial_ai_attempt', { p_id: id, p_uncertain: uncertain });
    requireAcknowledgement('initial-analysis-transition', done);
  }

  async function reserve() {
    assertHealthy();
    flow.signal.throwIfAborted();
    // The database can record this attempt after the visitor leaves, so the call has only its own deadline.
    const reply = rpc('reserve_initial_ai_attempt', { p_flow: flow.id, p_operation: name });
    const result = await awaitWithSignal(reply, flow.signal).catch(error => {
      if (!flow.signal.aborted) throw error;
      // Nothing was sent to a provider. Release the attempt instead of holding the video.
      settleAfterDeparture(reply.then(late => {
        const id = (late as Record<string, unknown> | null)?.reservation_id;
        return isUuidV4(id) ? finish(id, false) : undefined;
      }));
      throw dependencyUnavailable('initial-analysis-spend', error);
    }) as Record<string, unknown> | null;
    if (result?.allowed === false) {
      if (!['flow', 'operation', 'budget', 'concurrency', 'cooldown'].includes(String(result.reason))) {
        throw dependencyUnavailable('initial-analysis-response');
      }
      const resetAt = dateValue(result.retry_at);
      throw new IntentError(429, 'ANALYSIS_SPEND_THROTTLED', 'Analysis generation is paused. Please try again later.', resetAt);
    }
    if (result?.allowed !== true || !isUuidV4(result.reservation_id)) {
      throw dependencyUnavailable('initial-analysis-response');
    }
    return result.reservation_id;
  }

  // Queue just the reservations. Dispatches can overlap, but a failed reservation
  // must block every later one, even when a provider catches the error to retry.
  let queue = Promise.resolve();
  async function attempt<R>(dispatch: () => Promise<R>) {
    const pending = queue.then(reserve);
    queue = pending.then(() => {}, error => { admissionFailure ??= error; });
    const reservation = await pending;
    let started = false;
    let uncertain = false;
    try {
      // A different chunk can fail finalization while this reservation is in flight.
      assertHealthy();
      flow.signal.throwIfAborted();
      started = true;
      return await dispatch();
    } catch (error) {
      const status = (error as { status?: unknown } | null)?.status;
      // After a refusal, a 500 or a 503, a backup model may run: Google does not bill those, and elsewhere the risk is one
      // duplicate request. After a timeout or a lost connection, the work was probably done and billed.
      // When the visitor left, a reload may repeat the request: it still counts against the daily limits.
      uncertain = started && (typeof status === 'number'
        ? status < 400 || status === 408 || (status > 500 && status !== 503)
        : !flow.signal.aborted);
      if (started) console.error('AI attempt failed', {
        operation: name, status: typeof status === 'number' ? status : null, uncertain, error: (error as Error | null)?.name,
      });
      throw error;
    } finally {
      // Finalization has its own deadline, even after the caller has left.
      try {
        await finish(reservation, uncertain);
      } catch (error) {
        admissionFailure = error;
        throw error;
      }
    }
  }

  try {
    flow.signal.throwIfAborted();
    const result = await initialAIContext.run({ flow, attempt, assertHealthy }, work);
    assertHealthy();
    return result;
  } finally {
    const done = await rpc('finish_initial_analysis_operation', { p_flow: flow.id, p_operation: name });
    requireAcknowledgement('initial-analysis-transition', done);
  }
}

/** Theme discovery belongs to the already admitted highlight journey, after its existing credit write. */
export function initialThemeDiscovery<T>(work: () => Promise<T>): Promise<T> {
  assertInitialAIAdmission();
  const flow = initialAIContext.getStore()?.flow;
  return flow ? operation(flow, 'themes', work) : work();
}

export function hasSavedHighlights(topics: unknown) {
  return Array.isArray(topics) && topics.some(topic => topic && typeof topic === 'object' && !Array.isArray(topic));
}

// The saved row can change between admission and generation.
export function requireInitialAnalysisContext(topics: unknown): void {
  if (!initialAIContext.getStore() && !hasSavedHighlights(topics)) throw missingIntent();
}

/** Protect the complete route invocation, so local error fallbacks cannot hide a failed admission. */
export function withInitialAnalysis(name: Exclude<Operation, 'themes'>,
  handler: (request: NextRequest) => Promise<NextResponse>, options: {
    allowCachedAnalysis?: boolean;
    reuse?: (request: NextRequest, fresh: (signal?: AbortSignal) => Promise<NextResponse>) => Promise<NextResponse>;
  } = {}) {
  return async (request: NextRequest): Promise<NextResponse> => {
    try {
      const body = await request.clone().json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new IntentError(400, 'INVALID_REQUEST', 'A JSON object is required.');
      }
      const flowId = request.headers.get('x-analysis-flow');
      const videoId = request.headers.get('x-analysis-video') ?? body.videoId ?? extractVideoId(body.url);
      // Only server-proven existing analyses may use the pre-existing explicit cached/theme path.
      if (options.allowCachedAnalysis && !flowId && typeof body.videoId === 'string' && !body.forceRegenerate) {
        const client = await createClient();
        const { data } = checked(await client.from('video_analyses').select('topics,created_at').eq('youtube_id', body.videoId).maybeSingle(), 'video-cache');
        if (hasSavedHighlights(data?.topics) && !isFiller(data?.topics, data?.created_at)) return await handler(request);
      }
      if (!isUuidV4(flowId) || typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId)
        || (body.videoId && body.videoId !== videoId) || (body.url && extractVideoId(body.url) !== videoId)) {
        throw missingIntent();
      }
      const identity = await eligible(videoId);
      if (identity.overLimit && name !== 'transcript' && !await hasOwnCaptions(videoId, body.transcript, body.videoInfo)) {
        const { message, resetAt } = identity.overLimit;
        throw overAllowance({ message: `We couldn't confirm that these captions belong to this video, so it counts as a new one. ${message}`, resetAt });
      }
      // Reuse avoids a fresh operation claim, but must still prove capability ownership
      // before touching shared coordination (a forged flow must not strand a lease).
      if (options.reuse) {
        requireValidFlow(await rpc('validate_initial_analysis_flow', {
          p_flow: flowId, p_video: videoId, p_identifiers: identity.identifiers,
        }, request.signal));
      }
      // Rebuild from parts: Cloudflare's Request constructor rejects Next's request object as input.
      const withSignal = (signal: AbortSignal) => new NextRequest(request.url,
        { method: request.method, headers: request.headers, body: request.body, signal });
      const fresh = (signal?: AbortSignal) => operation({ id: flowId, videoId, identity, signal: signal ?? request.signal }, name,
        () => handler(signal ? withSignal(signal) : request));
      return options.reuse ? await options.reuse(request, fresh) : await fresh();
    } catch (error) {
      return requestError(error);
    }
  };
}
