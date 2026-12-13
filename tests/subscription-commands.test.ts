import { afterEach, expect, it, vi } from 'vitest';

const { stripe, database } = vi.hoisted(() => ({ stripe: vi.fn(), database: vi.fn() }));
vi.mock('@/lib/stripe-client', () => ({ getStripeClient: stripe }));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: database }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([
  ['revert-test-cancellation', () => import('../scripts/revert-test-cancellation')],
  ['test-cancellation-webhook', () => import('../scripts/test-cancellation-webhook')],
  ['sync-subscription-from-stripe', () => import('../scripts/sync-subscription-from-stripe')],
] as const)('requires an explicit ID for %s and keeps customer data out of usage help', async (name, run) => {
  const messages = vi.spyOn(console, 'error').mockImplementation(() => {});
  const exit = new Error('exit');
  const stop = vi.fn(() => { throw exit; });
  vi.stubGlobal('process', { ...process, argv: ['node', name], exit: stop });
  const result = await run().catch(error => error);
  expect(stripe).not.toHaveBeenCalled();
  expect(database).not.toHaveBeenCalled();
  expect(result).toBe(exit);
  expect(stop).toHaveBeenCalledWith(1);
  const help = messages.mock.calls.flat().join('\n');
  expect(help).toContain(name + '.ts <subscription_id>');
  expect(help.includes('@')).toBe(false);
});

it('refuses to sync another owner or clear a period on an ambiguous plan', async () => {
  const { syncValues } = await import('../scripts/lib/subscription');
  const plan = { id: 'existing', status: 'active', metadata: { userId: 'first' }, cancel_at_period_end: false } as const;
  expect(() => syncValues('other', plan)).toThrow('owner mismatch');
  expect(() => syncValues('first', plan)).toThrow('unambiguous');
  expect(syncValues('first', { ...plan, status: 'canceled' })).toMatchObject({ stripe_subscription_id: null });
});
