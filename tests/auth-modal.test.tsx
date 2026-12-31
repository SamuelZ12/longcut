// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthModal } from '@/components/auth-modal';

const { signUp, signInWithPassword, signInWithOAuth } = vi.hoisted(() => ({
  signUp: vi.fn(), signInWithPassword: vi.fn(), signInWithOAuth: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { signUp, signInWithPassword, signInWithOAuth } }) }));
afterEach(() => { vi.useRealTimers(); cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('finishes an authenticated signup without logging signup details or session credentials', async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const email = 'viewer@example.invalid';
  const signedIn = vi.fn();
  signUp.mockResolvedValue({ data: { user: { email }, session: { access_token: 'session-marker' } }, error: null });
  render(<AuthModal open onOpenChange={vi.fn()} onSuccess={signedIn} />);
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Sign Up' }), { button: 0 });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Account' })); });
  expect(signedIn).toHaveBeenCalledOnce();
  expect(navigation.router.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByText('Check your email')).toBeNull();
  expect(JSON.stringify(log.mock.calls)).not.toMatch(/viewer@example.invalid|session-marker/);
});

it('can sign in when the browser refuses to store the pending video', async () => {
  vi.stubGlobal('sessionStorage', {
    setItem() { throw new DOMException('Storage blocked', 'SecurityError'); },
  });
  signInWithPassword.mockResolvedValue({ error: { message: 'Account not found' } });
  render(<AuthModal open currentVideoId="abcdefghijk" onOpenChange={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'viewer@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
  expect(await screen.findByText('Account not found')).toBeTruthy();
  expect(signInWithPassword).toHaveBeenCalledOnce();
});

it.each([
  ['Sign In', signInWithPassword],
  ['Create Account', signUp],
  ['Continue with Google', signInWithOAuth],
] as const)('lets the user retry %s after the auth request rejects', async (name, request) => {
  request.mockRejectedValueOnce(new Error('Connection interrupted'))
    .mockResolvedValueOnce({ error: { message: 'Try again' } });
  render(<AuthModal open onOpenChange={vi.fn()} />);
  if (name === 'Create Account') {
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Sign Up' }), { button: 0 });
  }
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'viewer@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  const button = screen.getByRole('button', { name });
  fireEvent.click(button);
  await screen.findByText('Connection interrupted');
  expect(button.hasAttribute('disabled')).toBe(false);
  fireEvent.click(button);
  await screen.findByText('Try again');
  expect(request).toHaveBeenCalledTimes(2);
});

it('opens a clean sign-in form after closing the confirmation message', async () => {
  const onOpenChange = vi.fn();
  signUp.mockResolvedValue({ data: { session: null }, error: null });
  const view = render(<AuthModal open onOpenChange={onOpenChange} />);
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Sign Up' }), { button: 0 });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'someone@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
  expect(await screen.findByText('Check your email')).toBeTruthy();
  fireEvent.click(screen.getByText('Got it'));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  view.rerender(<AuthModal open={false} onOpenChange={onOpenChange} />);
  view.rerender(<AuthModal open onOpenChange={onOpenChange} />);
  expect(screen.getByRole('button', { name: 'Sign In' })).toBeTruthy();
  expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
});

const navigation = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }, search: new URLSearchParams('auth=signup'),
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => navigation.search, useRouter: () => navigation.router }));
vi.mock('@/lib/hooks/use-mode-preference', () => ({ useModePreference: () => ({ mode: 'fast', setMode: vi.fn() }) }));
vi.mock('@/components/url-input', () => ({ UrlInput: () => null }));

it('opens account creation when a guest follows the pricing signup link', async () => {
  const { default: Home } = await import('@/app/page');
  render(<Home />);
  expect(await screen.findByRole('button', { name: 'Create Account' })).toBeTruthy();
  expect(navigation.router.replace).toHaveBeenCalledWith('/', { scroll: false });
  expect(screen.queryByText(/used your free preview/)).toBeNull();
});

it('ignores signup completion after closing and reopening the dialog', async () => {
  const pending = Promise.withResolvers<unknown>();
  signUp.mockReturnValueOnce(pending.promise);
  const onSuccess = vi.fn();
  const onOpenChange = vi.fn();
  const modal = (open: boolean) => <AuthModal open={open} onSuccess={onSuccess} onOpenChange={onOpenChange} />;
  const view = render(modal(true));
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Sign Up' }), { button: 0 });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Account' }));
  view.rerender(modal(false));
  view.rerender(modal(true));
  await act(async () => pending.resolve({ data: { session: {} }, error: null }));
  expect(onSuccess).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
});

async function signIn(button = 'Sign In') {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'viewer@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-only' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })); });
}

it('keeps the page and its unsaved video after an email sign-in', async () => {
  const done = vi.fn();
  signInWithPassword.mockResolvedValue({ data: { session: {} }, error: null });
  render(<AuthModal open currentVideoId="abcdefghijk" onOpenChange={done} />);
  await signIn();
  expect(done).toHaveBeenCalledWith(false);
  // A reload would lose the captions and chat.
  expect(navigation.router.refresh).toHaveBeenCalledOnce();
});

it('remembers the video for a sign-in that leaves the page, and forgets it for one from another page', async () => {
  signInWithOAuth.mockResolvedValue({ data: {}, error: null });
  const google = async (videoId?: string) => {
    render(<AuthModal open currentVideoId={videoId} onOpenChange={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' })); });
    cleanup();
    return document.cookie;
  };
  expect(await google('abcdefghijk')).toContain('return_video=abcdefghijk');
  expect(await google()).not.toContain('return_video=abcdefghijk');
  // The header's own Sign In button is not told which video is open.
  sessionStorage.setItem('pendingVideoId', 'abcdefghijk');
  window.history.replaceState(null, '', '/v/a-title-abcdefghijk');
  expect(await google()).toContain('return_video=abcdefghijk');
  window.history.replaceState(null, '', '/');
  expect(await google()).not.toContain('return_video=abcdefghijk');
});

it('opens the video of a guest who was sent home to sign in', async () => {
  sessionStorage.setItem('pendingVideoId', 'abcdefghijk');
  navigation.search = new URLSearchParams('auth=limit');
  signInWithPassword.mockResolvedValue({ data: { session: {} }, error: null });
  const { default: Home } = await import('@/app/page');
  render(<Home />);
  await screen.findByRole('button', { name: 'Sign In' });
  await signIn();
  expect(navigation.router.push).toHaveBeenCalledWith('/analyze/abcdefghijk');
});
