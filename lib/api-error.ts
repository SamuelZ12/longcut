import { NextResponse } from 'next/server';
import { DEPENDENCY_UNAVAILABLE, SERVICE_UNAVAILABLE_MESSAGE } from './dependency-unavailable';

// Let each endpoint's existing required-field checks handle invalid JSON.
export async function requestFields(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

export function apiError(status: number, error: string, details?: unknown) {
  return NextResponse.json({ error, details }, { status });
}

export function unavailableResponse() {
  return NextResponse.json({
    error: SERVICE_UNAVAILABLE_MESSAGE, code: DEPENDENCY_UNAVAILABLE, retryable: true,
  }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}

// Keep the retry delay in the response body and the HTTP header identical.
export function retryDetails(resetAt?: string) {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  if (!resetAt) return { headers };
  const retryAfter = Math.max(1, Math.ceil((Date.parse(resetAt) - Date.now()) / 1000));
  headers.set('Retry-After', String(retryAfter));
  return { headers, retryAfter };
}
