// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { UsageIndicator } from '@/components/usage-indicator';
import Settings from '@/app/settings/settings-form';
import type { SubscriptionSummary } from '@/lib/subscription-manager';

const state = vi.hoisted(() => ({
  loading: false, save: vi.fn(), failure: vi.fn(), confirm: vi.fn(), success: vi.fn(), router: { refresh: vi.fn() },
  search: new URLSearchParams('session_id=example'),
}));
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ loading: state.loading, user: { id: 'viewer' } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => state.router, useSearchParams: () => state.search }));
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({
  from: () => ({ update: () => ({ eq: state.save }) }),
  auth: { updateUser: state.save },
}) }));
vi.mock('@/lib/csrf-client', () => ({ csrfFetch: { post: state.confirm }, getCSRFToken: async () => null }));
vi.mock('sonner', () => ({ toast: { success: state.success, loading: vi.fn(), dismiss: vi.fn(), error: state.failure } }));

const subscription: SubscriptionSummary = {
  tier: 'free', status: null, stripeCustomerId: null, cancelAtPeriodEnd: false, isPastDue: false,
  canPurchaseTopup: false, nextBillingDate: null, willConsumeTopup: false, period: { start: '', end: '' },
  usage: { counted: 0, cached: 0, baseLimit: 3, baseRemaining: 3, topupCredits: 0, topupRemaining: 0, totalRemaining: 3, resetAt: '' },
};
const form = <Settings initialName="Original" videoCount={0} subscription={subscription}
  user={{ id: 'viewer', email: 'test@example.invalid', created_at: '2026-01-01' }} />;

beforeEach(() => {
  state.loading = false;
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.spyOn(history, 'replaceState').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(subscription)));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('confirms only once across Strict Mode setup and announces activation once', async () => {
  state.confirm.mockImplementation(async () => Response.json({ type: 'subscription', updated: true, tier: 'pro' }));
  render(<StrictMode>{form}</StrictMode>);
  await act(async () => {});
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(state.success).toHaveBeenCalledExactlyOnceWith('Welcome to Pro! Your subscription is now active.');
  expect(state.router.refresh).toHaveBeenCalledOnce();
  expect(history.replaceState).toHaveBeenCalledExactlyOnceWith({}, '', '/settings');
});

it('does not start polling when a pending confirmation returns after leaving settings', async () => {
  let release!: (response: Response) => void;
  state.confirm.mockReturnValue(new Promise<Response>(resolve => { release = resolve; }));
  const view = render(form);
  await act(async () => {});
  expect(state.confirm).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => {
    release(Response.json({ updated: false }));
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('discards an old polling response instead of sending the viewer back to settings', async () => {
  let release!: (response: Response) => void;
  state.confirm.mockResolvedValueOnce(Response.json({ status: 'subscription_pending' }, { status: 404 }))
    .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }));
  const view = render(form);
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  expect(state.confirm).toHaveBeenCalledTimes(2);
  view.unmount();
  await act(async () => { release(Response.json({ type: 'subscription', updated: true, tier: 'pro' })); });
  expect(state.success).not.toHaveBeenCalled();
  expect(state.router.refresh).not.toHaveBeenCalled();
  expect(history.replaceState).not.toHaveBeenCalled();
});

it.each([[3, 0], [2, 33], [1, 67], [0, 100]])('exposes the usage bar with %i videos left', (baseRemaining, percent) => {
  const usage = { ...subscription.usage, baseRemaining, counted: 3 - baseRemaining };
  const view = render(<UsageIndicator usage={usage} pastDue={false} />);
  const progress = view.getByRole('progressbar', { name: 'Monthly usage' });
  expect(progress.getAttribute('aria-valuenow')).toBe(String(percent));
});

it.each(['Save changes', 'Update password'])('allows retry after %s rejects', async label => {
  state.confirm.mockResolvedValue(Response.json({ updated: false }));
  state.save.mockRejectedValueOnce(new Error('Network failure')).mockResolvedValueOnce({ error: null });
  const view = render(form);
  await act(async () => {});
  for (const name of ['Full name', 'New password', 'Confirm new password']) {
    fireEvent.change(view.getByLabelText(name), { target: { value: 'sample-value' } });
  }
  const button = view.getByRole('button', { name: label });
  await act(async () => { fireEvent.click(button); });
  expect(state.failure).toHaveBeenCalledWith('Network failure');
  expect(button.hasAttribute('disabled')).toBe(false);
  await act(async () => { fireEvent.click(button); });
  expect(state.save).toHaveBeenCalledTimes(2);
  expect(state.success).toHaveBeenCalledOnce();
});

const pro: SubscriptionSummary = { ...subscription, tier: 'pro', status: 'active', canPurchaseTopup: true };
const account = (plan: SubscriptionSummary) => <Settings {...form.props} subscription={plan} />;

it.each([
  [403, { error: 'owner' }], [500, { error: 'grant failed' }],
  [200, { type: 'subscription', tier: 'pro', updated: true, status: 'incomplete' }],
  [200, { type: 'unknown', updated: false }],
] as const)('retains an unconfirmed session on an existing Pro plan (%i %j)', async (status, body) => {
  state.confirm.mockResolvedValue(Response.json(body, { status }));
  render(account(pro));
  await act(async () => {});
  expect(state.success).not.toHaveBeenCalled();
  expect(state.failure).toHaveBeenCalledOnce();
  expect(history.replaceState).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([subscription, pro])('refreshes the $tier top-up balance before navigation, then accepts new server data', async plan => {
  let release!: (response: Response) => void;
  state.confirm.mockResolvedValue(Response.json({ type: 'topup', updated: true, creditsAdded: 5 }));
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }));
  const view = render(account(plan));
  await act(async () => {});
  expect(history.replaceState).not.toHaveBeenCalled();
  const credits = (topupRemaining: number) => ({ ...plan, usage: { ...plan.usage, topupRemaining } });
  await act(async () => { release(Response.json(credits(5))); });
  expect(state.success).toHaveBeenCalledOnce();
  expect(view.getByText('+5 credits')).toBeTruthy();
  expect(history.replaceState).toHaveBeenCalledOnce();
  view.rerender(account(credits(4)));
  expect(view.getByText('+4 credits')).toBeTruthy();
  expect(state.confirm).toHaveBeenCalledOnce();
});

it.each(['confirm', 'poll'])('bounds the entire checkout including a stalled %s request', async step => {
  if (step === 'poll') state.confirm.mockResolvedValueOnce(Response.json({ status: 'subscription_pending' }, { status: 404 }));
  state.confirm.mockReturnValueOnce(new Promise<Response>(() => {}));
  const view = render(form);
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
  expect(state.confirm).toHaveBeenCalledTimes(step === 'confirm' ? 1 : 2);
  expect(view.getByRole('button', { name: 'Upgrade to Pro' }).hasAttribute('disabled')).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(23000); });
  expect(state.failure).toHaveBeenCalledOnce();
  expect(state.success).not.toHaveBeenCalled();
  expect(state.confirm.mock.calls.at(-1)!.at(-1).signal.aborted).toBe(true);
  expect(history.replaceState).not.toHaveBeenCalled();
});

it('waits for an active subscription, including while an incomplete plan is visible', async () => {
  state.confirm.mockResolvedValueOnce(Response.json({ status: 'subscription_pending' }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ type: 'subscription', updated: true, tier: 'pro' }));
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...pro, status: 'incomplete' }));
  render(form);
  await act(async () => {});
  expect(state.success).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  expect(state.success).toHaveBeenCalledOnce();
  expect(state.confirm).toHaveBeenCalledTimes(2);
});

it('does not report success when the viewer has no profile to update', async () => {
  state.confirm.mockResolvedValue(Response.json({ updated: false }));
  state.save.mockResolvedValue({ error: null, count: 0 });
  const view = render(form);
  fireEvent.change(view.getByLabelText('Full name'), { target: { value: 'New name' } });
  await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Save changes' })); });
  expect(state.failure).toHaveBeenCalledWith('User profile not found');
  expect(state.success).not.toHaveBeenCalled();
  expect(state.router.refresh).not.toHaveBeenCalled();
});

it('prevents a top-up from racing the upgrade redirect', async () => {
  const { default: Pricing } = await import('@/app/pricing/pricing-content');
  const pending = Promise.withResolvers<Response>();
  state.confirm.mockReturnValue(pending.promise);
  const view = render(<Pricing ownerId="viewer" tier="free" status={null} />);
  const buy = view.getByRole('button', { name: 'Buy Credits' });
  fireEvent.click(view.getByRole('button', { name: 'Upgrade' }));
  expect(buy.hasAttribute('disabled')).toBe(true);
  fireEvent.click(buy);
  expect(state.confirm).toHaveBeenCalledOnce();
  await act(async () => { pending.resolve(Response.json({ error: 'Offline' }, { status: 503 })); });
  expect(buy.hasAttribute('disabled')).toBe(false);
});

it('preserves newer input when a previous password update completes', async () => {
  const pending = Promise.withResolvers<{ error: null }>();
  state.confirm.mockResolvedValue(Response.json({ updated: false }));
  state.save.mockReturnValueOnce(pending.promise);
  const view = render(form);
  const inputs = ['New password', 'Confirm new password'].map(name => view.getByLabelText(name) as HTMLInputElement);
  for (const input of inputs) fireEvent.change(input, { target: { value: 'first-value' } });
  fireEvent.click(view.getByRole('button', { name: 'Update password' }));
  for (const input of inputs) fireEvent.change(input, { target: { value: 'next-value' } });
  await act(async () => { pending.resolve({ error: null }); });
  expect(inputs.map(input => input.value)).toEqual(['next-value', 'next-value']);
});

it('never claims success for a different active subscription on the profile', async () => {
  state.confirm.mockImplementation(async () => Response.json({ status: 'subscription_pending' }, { status: 404 }));
  vi.mocked(fetch).mockImplementation(async () => Response.json(pro));
  const view = render(account(pro));
  await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  expect(state.success).not.toHaveBeenCalled();
  expect(state.confirm).toHaveBeenCalledTimes(2);
  view.unmount();
});

it('keeps the confirmed payment if the optional plan refresh stalls', async () => {
  state.confirm.mockResolvedValue(Response.json({ type: 'topup', updated: true, creditsAdded: 5 }));
  vi.mocked(fetch).mockReturnValue(new Promise(() => {}));
  const view = render(form);
  await act(async () => {});
  view.rerender(account({ ...subscription }));
  await act(async () => { await vi.advanceTimersByTimeAsync(31000); });
  expect.soft(state.confirm).toHaveBeenCalledOnce();
  expect(state.success).toHaveBeenCalledOnce();
  expect(state.failure).not.toHaveBeenCalled();
});

it('keeps a pending top-up guarded until the same session settles', async () => {
  state.confirm.mockResolvedValueOnce(Response.json({ type: 'topup', pending: true }))
    .mockResolvedValueOnce(Response.json({ type: 'topup', alreadyApplied: true }));
  const view = render(account(pro));
  await act(async () => {});
  expect(state.failure).not.toHaveBeenCalled();
  await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
  expect(state.confirm.mock.calls.map(call => call[1])).toEqual([{ sessionId: 'example' }, { sessionId: 'example' }]);
  expect(state.success).toHaveBeenCalledOnce();
  view.unmount();
});

it.each(['portal', 'topup'] as const)('does not follow the previous viewer’s late %s URL', async action => {
  const { useBillingAction } = await import('@/lib/hooks/use-billing-action');
  function Checkout() {
    const { run } = useBillingAction('Checkout failed', 'Portal failed', 'viewer');
    return <button onClick={() => run(action)}>Go</button>;
  }
  const pending = Promise.withResolvers<Response>();
  state.confirm.mockReturnValue(pending.promise);
  const view = render(<Checkout />);
  fireEvent.click(view.getByText('Go'));
  view.unmount();
  const original = window.location.href;
  await act(async () => { pending.resolve(Response.json({ url: '#stale-session' })); });
  expect(window.location.href).toBe(original);
  expect(state.confirm.mock.calls[0][2].signal.aborted).toBe(true);
  expect(state.failure).not.toHaveBeenCalled();
});

it('bounds a stalled portal request without leaving the action locked', async () => {
  const { useBillingAction } = await import('@/lib/hooks/use-billing-action');
  function Checkout() {
    const { pending, run } = useBillingAction('Checkout failed', 'Portal failed', 'viewer');
    return <button disabled={!!pending} onClick={() => run('portal')}>Go</button>;
  }
  state.confirm.mockReturnValue(new Promise(() => {}));
  const view = render(<Checkout />);
  const button = view.getByText('Go');
  fireEvent.click(button);
  expect(button.hasAttribute('disabled')).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(30001); });
  expect(state.confirm.mock.calls[0][2].signal.aborted).toBe(true);
  expect(state.failure).toHaveBeenCalledWith('Portal failed');
  expect(button.hasAttribute('disabled')).toBe(false);
});

it('waits for the browser session and refreshes a signed-out page on sign-in', async () => {
  const { useBillingAction } = await import('@/lib/hooks/use-billing-action');
  function Checkout({ owner }: { owner: string | null }) {
    const { blocked, run } = useBillingAction('Checkout failed', 'Portal failed', owner);
    return <button onClick={() => run('portal')}>{blocked ? 'Waiting' : 'Ready'}</button>;
  }
  state.loading = true;
  const view = render(<Checkout owner="viewer" />);
  fireEvent.click(view.getByText('Waiting'));
  expect(state.router.refresh).not.toHaveBeenCalled();
  state.loading = false;
  view.rerender(<Checkout owner={null} />);
  fireEvent.click(view.getByText('Waiting'));
  expect(state.router.refresh).toHaveBeenCalledOnce();
  expect(state.confirm).not.toHaveBeenCalled();
  view.rerender(<Checkout owner="viewer" />);
  expect(view.getByText('Ready')).toBeTruthy();
});

it('checks once more after a top-up settles at 24 seconds', async () => {
  const start = Date.now();
  state.confirm.mockImplementation(async () => Response.json(Date.now() - start < 24000
    ? { type: 'topup', pending: true } : { type: 'topup', alreadyApplied: true }));
  render(account(pro));
  await act(async () => { await vi.advanceTimersByTimeAsync(30001); });
  expect(state.confirm).toHaveBeenCalledTimes(6);
  expect(state.success).toHaveBeenCalledOnce();
});

const saved = vi.hoisted(() => ({ profile: {} as Record<string, unknown> }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: saved.profile, error: null }) };
  return { auth: { getUser: async () => ({ data: { user: { id: 'viewer' } } }) }, from: () => query };
} }));

it.each([['active', 'Manage billing'], ['past_due', 'Update payment method']])(
  'shows a Pro customer (%s) with a scheduled cancellation "%s", not an upgrade', async (status, label) => {
    saved.profile = {
      subscription_tier: 'pro', subscription_status: status, stripe_subscription_id: 'plan', cancel_at_period_end: true,
      subscription_current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const { default: PricingPage } = await import('@/app/pricing/page');
    const view = render(await PricingPage());
    expect(view.queryByRole('button', { name: 'Upgrade' })).toBeNull();
    state.confirm.mockResolvedValue(Response.json({ url: '#portal' }));
    await act(async () => { fireEvent.click(view.getByRole('button', { name: label })); });
    expect(state.confirm.mock.calls[0][0]).toBe('/api/stripe/create-portal-session');
  },
);
