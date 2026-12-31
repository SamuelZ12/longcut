// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ResetPasswordPage from '@/app/reset-password/page';

const auth = vi.hoisted(() => ({ setSession: vi.fn(), updateUser: vi.fn(), getSession: vi.fn(), resetPasswordForEmail: vi.fn() }));
const browser = vi.hoisted(() => ({ setSession: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: browser }), createRecoveryClient: () => ({ auth }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const link = '/reset-password#access_token=access&expires_in=3600&refresh_token=refresh&token_type=bearer&type=recovery';
function open(url: string) {
  window.history.replaceState(null, '', url);
  render(<StrictMode><ResetPasswordPage /></StrictMode>);
}
function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it('sets a new password from the emailed link and clears the session from the address', async () => {
  auth.setSession.mockResolvedValue({ data: { user: { email: 'reader@example.invalid' } }, error: null });
  auth.updateUser.mockResolvedValueOnce({ error: new Error('Choose a different password') }).mockResolvedValue({ error: null });
  const session = { access_token: 'new', refresh_token: 'new-refresh' };
  auth.getSession.mockResolvedValue({ data: { session } });
  open(link);
  expect(await screen.findByText('reader@example.invalid')).toBeTruthy();
  expect(auth.setSession).toHaveBeenCalledExactlyOnceWith({ access_token: 'access', refresh_token: 'refresh' });
  expect(window.location.href).toMatch(/\/reset-password$/);

  const save = screen.getByRole('button', { name: 'Save new password' });
  type('New password', 'first-try');
  type('Confirm new password', 'different');
  fireEvent.click(save);
  expect(await screen.findByText('Passwords do not match')).toBeTruthy();
  expect(auth.updateUser).not.toHaveBeenCalled();

  type('Confirm new password', 'first-try');
  fireEvent.click(save);
  expect(await screen.findByText('Choose a different password')).toBeTruthy();
  // Opening the link must not change who is signed in.
  expect(browser.setSession).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save new password' }));
  expect(await screen.findByText('Password changed')).toBeTruthy();
  expect(auth.updateUser).toHaveBeenLastCalledWith({ password: 'first-try' });
  expect(browser.setSession).toHaveBeenCalledExactlyOnceWith(session);
});

it.each([
  ['an expired link', '/reset-password?error=access_denied#error=access_denied&error_code=otp_expired'],
  ['a link whose session is gone', link],
])('offers a new email after %s', async (_name, url) => {
  auth.setSession.mockResolvedValue({ data: { user: null }, error: { message: 'Expired' } });
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  open(url);
  expect(await screen.findByText(/expired or was already used/)).toBeTruthy();
  type('Email', 'reader@example.invalid');
  fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }));
  expect(await screen.findByText(/If there’s a LongCut account/)).toBeTruthy();
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('reader@example.invalid', { redirectTo: 'http://localhost:3000/reset-password' });
});

it('opened directly, asks for an email without an error', async () => {
  open('/reset-password');
  expect(await screen.findByLabelText('Email')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(auth.setSession).not.toHaveBeenCalled();
});
