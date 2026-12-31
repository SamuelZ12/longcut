import { expect, it, vi } from 'vitest';
import { canGenerateImage, canGenerateVideo, getSubscriptionSummary, mapStripeSubscriptionToProfileUpdate } from '@/lib/subscription-manager';
import type { createClient } from '@/lib/supabase/server';

type Client = Awaited<ReturnType<typeof createClient>>;
const now = new Date('2026-04-05T00:00:00Z');

function account(profile: Record<string, unknown> | null, used: number) {
  const rpc = vi.fn(async () => ({ data: [{ counted: used, cached: 8 }], error: null as Error | null }));
  const reads = vi.fn();
  const client = {
    rpc,
    from(table: string) {
      reads(table);
      return {
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
          return { data: table === 'profiles' ? profile : null };
        },
      };
    },
  } as unknown as Client;
  return { client, now, rpc, reads };
}

it('uses the same signup cycle for both allowances and reserves top-ups for videos', async () => {
  const options = account({ id: 'a', created_at: '2026-02-01', topup_credits: 2 }, 3);
  expect(await canGenerateVideo('a', options)).toMatchObject({
    allowed: true, willConsumeTopup: true, stats: { baseRemaining: 0, cached: 8, totalRemaining: 2 },
  });
  expect(await canGenerateImage('a', options)).toMatchObject({ allowed: false, reason: 'LIMIT_REACHED' });
  for (const fn of ['get_usage_breakdown', 'get_image_usage_breakdown']) {
    expect(options.rpc).toHaveBeenCalledWith(fn, {
      p_user_id: 'a', p_start: '2026-04-02T00:00:00.000Z', p_end: '2026-05-02T00:00:00.000Z',
    });
  }
});

it('keeps a missing profile on a free, rolling allowance', async () => {
  const options = account(null, 0);
  const stats = { tier: 'free', periodStart: new Date('2026-03-06'), periodEnd: now };
  expect((await canGenerateImage('a', options)).stats).toMatchObject({ ...stats, baseLimit: 1 });
  expect((await canGenerateVideo('a', options)).stats).toMatchObject({ ...stats, baseLimit: 3 });
});

it.each(['active', 'trialing', 'past_due', 'canceled', 'incomplete'] as const)(
  'checks the provider billing period and access for %s accounts', async status => {
    const options = account({
      id: 'a', subscription_tier: 'pro', subscription_status: status,
      subscription_current_period_start: '2026-04-01', subscription_current_period_end: '2026-05-01',
    }, 4);
    const allowed = ['active', 'trialing', 'past_due'].includes(status);
    const stats = { baseRemaining: 96, periodStart: new Date('2026-04-01'), periodEnd: new Date('2026-05-01') };
    const video = await canGenerateVideo('a', options);
    expect(video).toMatchObject({ allowed, stats });
    expect(video.warning).toBe(status === 'past_due' ? 'PAST_DUE' : undefined);
    expect(await canGenerateImage('a', options)).toMatchObject({ allowed, stats });
  },
);

it('uses one profile read per decision or settings summary', async () => {
  const options = account({ id: 'a', topup_credits: 2, full_name: 'Alex', stripe_customer_id: 'cus_a' }, 3);
  const { summary, fullName } = await getSubscriptionSummary('a', options);
  expect(summary).toMatchObject({
    tier: 'free', stripeCustomerId: 'cus_a', willConsumeTopup: true,
    period: { start: new Date('2026-03-06').toISOString(), end: now.toISOString() },
    usage: { counted: 3, baseRemaining: 0, topupRemaining: 2, totalRemaining: 2, resetAt: now.toISOString() },
  });
  expect(fullName).toBe('Alex');
  expect(summary).not.toHaveProperty('fullName');
  expect(options.reads).toHaveBeenCalledTimes(1);
  await canGenerateVideo('a', options);
  await canGenerateImage('a', options);
  expect(options.reads).toHaveBeenCalledTimes(3);
});

it.each([
  ['2024-02-29T11:59:59Z', '2024-01-31', '2024-02-29'],
  ['2024-02-29T12:00:00Z', '2024-02-29', '2024-03-31'],
  ['2024-04-30T23:00:00Z', '2024-04-30', '2024-05-31'],
  ['2025-01-18T00:00:00Z', '2024-12-31', '2025-01-31'],
  ['2025-01-31T12:00:00Z', '2024-12-31', '2025-01-31'],
])('keeps the annual renewal and monthly usage dates separate on %s', async (at, start, end) => {
  const renewal = '2025-01-31T12:00:00.000Z';
  const profile = mapStripeSubscriptionToProfileUpdate({
    id: 'annual', status: 'active', cancel_at_period_end: false,
    current_period_start: Date.parse('2024-01-31T12:00:00Z') / 1000,
    current_period_end: Date.parse(renewal) / 1000,
  });
  const options = { ...account(profile, 14), now: new Date(at) };
  const { summary } = await getSubscriptionSummary('a', options);
  expect(summary.nextBillingDate).toBe(renewal);
  const period = { start: start + 'T12:00:00.000Z', end: end + 'T12:00:00.000Z' };
  expect(summary.period).toEqual(period);
  expect(summary.usage.resetAt).toBe(period.end);
  const image = await canGenerateImage('a', options);
  expect(image.stats.periodStart.toISOString()).toBe(period.start);
  expect(image.stats.resetAt).toBe(period.end);
});

it.each(['unpaid', 'paused'] as const)('keeps %s plans inactive within the stored status constraint', async status => {
  const profile = mapStripeSubscriptionToProfileUpdate({ status, id: 'sub_1', cancel_at_period_end: false });
  expect(profile).toMatchObject({ subscription_status: 'incomplete', stripe_subscription_id: 'sub_1' });
  const options = account(profile, 0);
  expect((await canGenerateVideo('a', options)).allowed).toBe(false);
  expect((await canGenerateImage('a', options)).allowed).toBe(false);
});

it.each([
  ['at the end of this period', 0, true],
  ['after the next renewal', 86400, false],
  ['never', null, false],
] as const)('reads a cancellation dated %s from the billing portal', (_when, offset, scheduled) => {
  const end = Date.parse('2027-01-25T13:43:00Z') / 1000;
  const items = { data: [{ current_period_start: end - 365 * 86400, current_period_end: end }] } as any;
  expect(mapStripeSubscriptionToProfileUpdate({
    status: 'active', id: 'sub_1', cancel_at_period_end: false, items, cancel_at: offset === null ? null : end + offset,
  })).toMatchObject({ cancel_at_period_end: scheduled, subscription_current_period_end: '2027-01-25T13:43:00.000Z' });
});

it.each(['canceled', 'incomplete_expired'] as const)('clears a terminal %s plan just like deletion', status => {
  expect(mapStripeSubscriptionToProfileUpdate({ status, id: 'sub_1', cancel_at_period_end: true })).toMatchObject({
    subscription_status: null, subscription_tier: 'free', stripe_subscription_id: null, cancel_at_period_end: false,
    subscription_current_period_start: null, subscription_current_period_end: null,
  });
});

it.each(['rejected', 'resolved'])('marks a %s usage error as a dependency failure', async kind => {
  const options = account({ id: 'viewer' }, 0);
  const error = new Error('connection interrupted');
  if (kind === 'rejected') options.rpc.mockRejectedValueOnce(error);
  else options.rpc.mockResolvedValueOnce({ data: [], error });
  await expect(canGenerateVideo('viewer', options)).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE', dependency: 'usage' });
});

it.each(['active', 'trialing', 'past_due'])(
  'keeps %s access during a delayed renewal', async status => {
    const options = account({
      subscription_tier: 'pro', subscription_status: status,
      subscription_current_period_start: '2026-03-04', subscription_current_period_end: '2026-04-04',
    }, 0);
    for (const check of [canGenerateImage, canGenerateVideo]) {
      expect((await check('a', options)).allowed).toBe(true);
    }
  },
);

it('keeps monthly allowances for legacy replacements on a long trial', async () => {
  const options = account({ subscription_tier: 'pro', subscription_status: 'trialing',
    subscription_current_period_start: '2026-01-04', subscription_current_period_end: '2026-07-23' }, 0);
  const { summary } = await getSubscriptionSummary('a', options);
  expect(summary.period).toEqual({ start: '2026-04-04T00:00:00.000Z', end: '2026-05-04T00:00:00.000Z' });
});

const ended = (fields: Record<string, unknown> = {}) => ({
  subscription_tier: 'pro', subscription_status: 'active', stripe_subscription_id: 'plan', created_at: '2026-01-01',
  subscription_current_period_start: '2025-03-20', subscription_current_period_end: '2026-03-20', ...fields,
});

it.each(['active', 'trialing', 'past_due'])('ends a Stripe plan left %s a week after its period, if no renewal arrived', async status => {
  const options = account(ended({ subscription_status: status }), 3);
  for (const check of [canGenerateImage, canGenerateVideo]) {
    expect(await check('a', options)).toMatchObject({ allowed: false, reason: 'LIMIT_REACHED', stats: { tier: 'free' } });
  }
  expect((await getSubscriptionSummary('a', options)).summary).toMatchObject({
    tier: 'free', status: null, nextBillingDate: null, canPurchaseTopup: false, usage: { baseLimit: 3 },
  });
  // Bought credits are still theirs.
  expect((await canGenerateVideo('a', account(ended({ topup_credits: 2 }), 3))).allowed).toBe(true);
});

it('keeps Pro through all three days of Stripe retries, and longer', async () => {
  const options = account(ended({ subscription_current_period_end: '2026-04-01' }), 0);
  for (const day of ['04', '05', '08']) {
    const decision = await canGenerateVideo('a', { ...options, now: new Date(`2026-04-${day}T00:00:00Z`) });
    expect(decision).toMatchObject({ allowed: true, stats: { tier: 'pro' } });
  }
  expect((await canGenerateVideo('a', { ...options, now: new Date('2026-04-08T00:00:01Z') })).stats.tier).toBe('free');
});

it('leaves manual grants and plans without a known end alone', async () => {
  for (const fields of [{ stripe_subscription_id: null }, { subscription_current_period_end: null }]) {
    expect((await canGenerateVideo('a', account(ended(fields), 0))).stats.tier).toBe('pro');
  }
});
