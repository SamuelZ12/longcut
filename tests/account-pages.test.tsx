// @vitest-environment jsdom
import { afterEach, beforeEach, it, vi, expect } from 'vitest';
import { act, render, cleanup, screen } from '@testing-library/react';
import { UserMenu } from '@/components/user-menu';
import { AuthProvider } from '@/contexts/auth-context';
import SettingsPage from '@/app/settings/page';
import MyVideosPage from '@/app/my-videos/page';

const { router, auth, server } = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  auth: { onAuthStateChange: vi.fn() },
  server: { id: 'first' },
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth }) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { ...server } } }) },
    from: () => ({ select: () => ({ eq: async () => ({ count: 1 }) }) }),
  }),
}));
vi.mock('@/lib/subscription-manager', () => ({
  getSubscriptionSummary: async (userId: string) => ({ fullName: userId + ' settings' }),
}));
vi.mock('@/app/settings/settings-form', () => ({
  default: ({ initialName }: { initialName: string }) => <div>{initialName}</div>,
}));
vi.mock('@/lib/video-cache', () => ({
  libraryVideos: async (_client: unknown, userId: string) => [{
    title: userId + ' videos', id: 'one', href: '/', accessedAt: '2025-01-01', duration: 12,
  }],
}));

beforeEach(() => {
  server.id = 'first';
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe() {} } } });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

function session(id: string | null) {
  const notify = auth.onAuthStateChange.mock.calls[0][0];
  act(() => notify(id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null));
}

for (const [label, page] of [['videos', MyVideosPage], ['settings', SettingsPage]] as const) {
  it('hides old ' + label + ' until the server returns the current account', async () => {
    const element = async () => <AuthProvider>{await page()}</AuthProvider>;
    const view = render(await element());
    expect(screen.getByText('first ' + label)).toBeTruthy();
    session('first');
    expect(router.refresh).not.toHaveBeenCalled();
    session('second');
    expect(screen.queryByText('first ' + label)).toBeNull();
    expect(router.refresh).toHaveBeenCalledOnce();
    server.id = 'second';
    view.rerender(await element());
    expect(screen.getByText('second ' + label)).toBeTruthy();
    session(null);
    expect(screen.queryByText('second ' + label)).toBeNull();
    expect(router.replace).toHaveBeenCalledWith('/');
  });
}

it('bypasses the browser cache for the account menu after switching users', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ tier: 'free' }));
  render(<AuthProvider><UserMenu /></AuthProvider>);
  await act(async () => session('first'));
  await act(async () => session('second'));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenLastCalledWith('/api/subscription/status', expect.objectContaining({ cache: 'no-store' }));
});

it('uses fresh server favorites after a change in another tab', async () => {
  vi.mocked(fetch).mockImplementation(async url => url === '/api/csrf-token'
    ? Response.json({}, { headers: { 'X-CSRF-Token': 'local' } })
    : Response.json({ isFavorite: true }));
  const grid = async () => <AuthProvider>{await MyVideosPage()}</AuthProvider>;
  const view = render(await grid());
  session('first');
  await act(async () => { screen.getByLabelText('Add to favorites').click(); });
  expect(screen.getByLabelText('Remove from favorites')).toBeTruthy();
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.body))).toMatchObject({ expectedUserId: 'first' });
  expect(new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).get('X-CSRF-Token')).toBe('local');
  view.rerender(await grid());
  expect(screen.getByLabelText('Add to favorites')).toBeTruthy();
});

it('applies a completed favorite to the current copy of a refreshed video', async () => {
  const request = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockImplementation(url => url === '/api/csrf-token'
    ? Promise.resolve(Response.json({}, { headers: { 'X-CSRF-Token': 'local' } })) : request.promise);
  const grid = async () => <AuthProvider>{await MyVideosPage()}</AuthProvider>;
  const view = render(await grid());
  session('first');
  await act(async () => { screen.getByLabelText('Add to favorites').click(); });
  view.rerender(await grid());
  await act(async () => { request.resolve(Response.json({ isFavorite: true })); });
  expect(screen.getByLabelText('Remove from favorites')).toBeTruthy();
});

it('cancels a favorite waiting for a token during an account change', async () => {
  const { clearCSRFToken } = await import('@/lib/csrf-client');
  clearCSRFToken();
  const token = Promise.withResolvers<Response>();
  vi.mocked(fetch).mockReturnValueOnce(token.promise).mockResolvedValue(Response.json({ isFavorite: true }));
  render(<AuthProvider>{await MyVideosPage()}</AuthProvider>);
  session('first');
  act(() => { screen.getByLabelText('Add to favorites').click(); });
  session('second');
  await act(async () => { token.resolve(Response.json({}, { headers: { 'X-CSRF-Token': 'local' } })); });
  expect(fetch).toHaveBeenCalledTimes(1);
});
