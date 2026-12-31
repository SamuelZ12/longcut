// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { AuthProvider, useAuth } from '@/contexts/auth-context';

const notifyError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: notifyError } }));
const auth = vi.hoisted(() => ({
  getSession: vi.fn(), onAuthStateChange: vi.fn(), signOut: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth }) }));
const session = { user: { id: 'viewer' } };
const signedIn = { data: { session }, error: null };
const unsubscribe = vi.fn();
function notify(event: string, value: typeof session | null) {
  auth.onAuthStateChange.mock.calls[0][0](event, value);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  auth.getSession.mockResolvedValue(signedIn);
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe } } });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
});

function tab(state: string) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
  document.dispatchEvent(new Event('visibilitychange'));
}

it('finishes loading with the first session event even if a separate session lookup stalls', async () => {
  auth.getSession.mockReturnValue(new Promise(() => {}));
  const { result, unmount } = renderHook(useAuth, { wrapper: AuthProvider });
  expect(result.current.loading).toBe(true);
  await act(async () => notify('INITIAL_SESSION', session));
  expect(result.current.user).toEqual(session.user);
  expect(result.current.loading).toBe(false);
  unmount();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('does not restore a signed-out account if an old tab refresh resolves late', async () => {
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await act(async () => notify('INITIAL_SESSION', session));
  let finish!: () => void;
  auth.getSession.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(signedIn); }));
  tab('hidden');
  vi.advanceTimersByTime(30_001);
  tab('visible');
  await act(async () => notify('SIGNED_OUT', null));
  expect(result.current.user).toBeNull();
  await act(async () => finish());
  expect(result.current.user).toBeNull();
});

it('still clears the client session when the server sign-out request fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(fetch).mockRejectedValue(new Error('offline'));
  auth.signOut.mockResolvedValue({ error: null });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await act(async () => notify('INITIAL_SESSION', session));
  await act(async () => result.current.signOut());
  expect(fetch).toHaveBeenCalledWith('/api/auth/signout', { method: 'POST' });
  expect(auth.signOut).toHaveBeenCalledOnce();
  expect(result.current.user).toBeNull();
});

it('does not announce sign-out when neither cleanup succeeded', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(fetch).mockResolvedValue(Response.json({}, { status: 500 }));
  auth.signOut.mockResolvedValue({ error: new Error('offline') });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await act(async () => notify('INITIAL_SESSION', session));
  await act(async () => result.current.signOut());
  expect(auth.signOut).toHaveBeenCalledOnce();
  expect(result.current.user).toEqual(session.user);
  expect(notifyError).toHaveBeenCalledOnce();
});

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ auth }) }));
vi.mock('next/headers', () => ({ cookies: async () => ({
  getAll: () => [{ name: 'sb-session' }, { name: 'unrelated' }],
}) }));

it('leaves the browser session available for retry if server revocation fails', async () => {
  const { POST } = await import('@/app/api/auth/signout/route');
  auth.signOut.mockResolvedValueOnce({ error: new Error('offline') }).mockResolvedValueOnce({ error: null });
  const failed = await POST();
  expect(failed.status).toBe(500);
  expect(failed.headers.has('set-cookie')).toBe(false);
  const success = await POST();
  expect(success.status).toBe(200);
  expect(success.headers.get('set-cookie')).toContain('sb-session=');
  expect(success.headers.get('set-cookie')).not.toContain('unrelated');
});

it.each([
  ['ended', new Error('Invalid Refresh Token'), true],
  ['could not be checked offline', new AuthRetryableFetchError('Failed to fetch', 0), false],
])('signs out on return only when the login is really over (%s)', async (_, error, ended) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  auth.getSession.mockResolvedValue({ data: { session: null }, error });
  const { result } = renderHook(useAuth, { wrapper: AuthProvider });
  await act(async () => notify('INITIAL_SESSION', session));
  tab('hidden');
  vi.advanceTimersByTime(30_001);
  await act(async () => tab('visible'));
  expect(result.current.user === null).toBe(ended);
});
