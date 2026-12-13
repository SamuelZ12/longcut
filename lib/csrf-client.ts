import { awaitWithSignal, requestDeadline } from './promise-utils';

let token: string | null = null;
let pending: Promise<string | null> | null = null;

async function loadToken() {
  // The cookie is HTTP-only. One hung token lookup must not strand future submissions.
  const { signal, close } = requestDeadline(10_000);
  try {
    const response = await awaitWithSignal(fetch('/api/csrf-token', { credentials: 'include', signal }), signal);
    if (response.ok) return response.headers.get('X-CSRF-Token');
  } catch (error) {
    console.error('Failed to fetch CSRF token:', error);
  } finally { close(); }
  return null;
}

export async function getCSRFToken() {
  if (token) return token;
  if (pending) return pending;
  const lookup = loadToken().then(value => {
    if (pending === lookup) {
      token = value || token;
      pending = null;
    }
    return token;
  });
  pending = lookup;
  return lookup;
}

export function clearCSRFToken() {
  token = null;
  pending = null;
}

async function request(url: string, method: string, options: RequestInit = {}) {
  const read = () => awaitWithSignal(getCSRFToken(), options.signal ?? undefined);
  let current = method === 'GET' ? null : await read();
  if (method !== 'GET' && !current) throw new Error('Invalid or missing CSRF token');
  for (let attempt = 0; ; attempt++) {
    const headers = new Headers(options.headers);
    if (current) headers.set('X-CSRF-Token', current);
    const response = await fetch(url, {
      ...options, method, headers, credentials: options.credentials || 'include',
    });
    token = response.headers.get('X-CSRF-Token') || token;
    if (response.status !== 403 || attempt > 0) return response;

    // Inspect a clone so the caller can still read the original error.
    const data = await response.clone().json().catch(() => null);
    if (typeof data?.error !== 'string' || !data.error.includes('CSRF')) return response;
    // Concurrent failures for the same token share one refresh.
    if (token === current) token = null;
    current = await read();
    if (!current) return response;
  }
}

export const csrfFetch = {
  get: (url: string, options?: RequestInit) => request(url, 'GET', options),
  delete: (url: string, options?: RequestInit) => request(url, 'DELETE', options),
  post(url: string, body?: unknown, options?: RequestInit) {
    const headers = new Headers(options?.headers);
    if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    return request(url, 'POST', {
      ...options, headers, body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  },
};
