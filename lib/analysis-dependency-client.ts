import { SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/dependency-unavailable';

export type AnalysisFlow = { videoId: string; flowId: string };

export function postJson(body: unknown, signal?: AbortSignal, flow?: AnalysisFlow): RequestInit {
  return {
    method: 'POST', signal, body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json',
      ...(flow && { 'x-analysis-flow': flow.flowId, 'x-analysis-video': flow.videoId }),
    },
  };
}

// Cache/preflight failures must never be interpreted as permission to generate.
export async function fetchAnalysisDependency(input: RequestInfo | URL, init?: RequestInit,
  unavailable = SERVICE_UNAVAILABLE_MESSAGE) {
  const response = await fetch(input, init).catch(() => null);
  init?.signal?.throwIfAborted();
  if (!response?.ok) throw new Error(unavailable);
  return response;
}

export async function fetchSavedAnalysis(url: string, signal: AbortSignal,
  headers: Record<string, string> = {}, unavailable = SERVICE_UNAVAILABLE_MESSAGE) {
  const init = postJson({ url }, signal);
  const response = await fetchAnalysisDependency('/api/check-video-cache', {
    ...init, headers: { ...init.headers, ...headers },
  }, unavailable);
  const data = await response.json().catch(() => null);
  signal.throwIfAborted();
  const found = data?.status === 'found';
  if (data?.cached !== found || (!found && data.status !== 'absent')) throw new Error(unavailable);
  return found ? data : null;
}

// Submission and sharing only need to know how far a saved video got. A first note saves one without highlights.
export async function savedProgress(url: string, signal: AbortSignal) {
  const result = await fetchSavedAnalysis(url, signal, { Prefer: 'return=minimal' }, 'Unable to check this video. Please try again.');
  return result && (result.analyzed === false ? 'captions' : 'analyzed');
}
