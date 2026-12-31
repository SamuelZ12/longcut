import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as checkout } from '@/app/api/stripe/create-checkout-session/route';
import { POST as portal } from '@/app/api/stripe/create-portal-session/route';

const service = vi.hoisted(() => ({
  plan: vi.fn(), customer: vi.fn(), create: vi.fn(), session: vi.fn(), transport: vi.fn<typeof fetch>(),
}));
let supabase: SupabaseClient;
vi.mock('@/lib/security-middleware', () => ({
  SECURITY_PRESETS: {},
  withUser: (handler: (req: Request, viewer: unknown) => Promise<Response>) => (req: Request) =>
    handler(req, { user: { id: 'viewer', email: 'viewer@example.invalid' }, supabase }),
}));
vi.mock('@/lib/stripe-client', async original => ({
  ...await original() as object,
  STRIPE_PRICE_IDS: { PRO_SUBSCRIPTION: 'price', TOPUP_CREDITS: 'topup' },
  getStripeClient: vi.fn(() => ({
    customers: { retrieve: service.customer, create: service.create },
    billingPortal: { sessions: { create: service.session } },
    checkout: { sessions: { create: service.session } },
    subscriptions: { retrieve: service.plan },
  })),
}));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => supabase }));
const profile = { id: 'viewer', stripe_customer_id: 'customer' };
const request = (headers: HeadersInit = {}) => new NextRequest('http://localhost/api/billing', {
  method: 'POST', headers, body: JSON.stringify({ priceType: 'subscription' }),
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('No network'))));
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.invalid');
  service.transport.mockImplementation(async () => Response.json(profile));
  supabase = createClient('http://127.0.0.1:39487', 'test', {
    global: { fetch: service.transport }, auth: { persistSession: false, autoRefreshToken: false },
  });
  service.customer.mockResolvedValue({ id: 'customer', metadata: { supabase_user_id: 'viewer' } });
  service.session.mockResolvedValue({ url: 'https://billing.example.invalid' });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([{ metadata: { supabase_user_id: 'someone-else' } }, { deleted: true }, { metadata: {} }])(
  'never opens a session for an unverified customer %j', async fields => {
    service.customer.mockResolvedValue({ id: 'customer', ...fields });
    for (const post of [portal, checkout]) expect((await post(request())).ok).toBe(false);
    expect(service.create).not.toHaveBeenCalled();
    expect(service.session).not.toHaveBeenCalled();
    expect(service.customer).toHaveBeenCalledTimes(2);
  },
);

it('uses the verified existing customer without creating a new one', async () => {
  for (const post of [portal, checkout]) expect((await post(request())).status).toBe(200);
  expect(service.create).not.toHaveBeenCalled();
  expect(service.customer.mock.calls.map(([id]) => id)).toEqual(['customer', 'customer']);
  expect(service.session.mock.calls.map(([body]) => body.customer)).toEqual(['customer', 'customer']);
});

it.each([['origin', 'https://outside.invalid'], ['referer', 'https://outside.invalid/pricing?x=1']])(
  'a billing return cannot be redirected by %s', async (name, value) => {
    for (const post of [portal, checkout]) expect((await post(request({ [name]: value }))).status).toBe(200);
    const [[manage], [buy]] = service.session.mock.calls;
    expect(manage.return_url).toBe('https://app.example.invalid/settings');
    expect(buy.success_url).toBe('https://app.example.invalid/settings?session_id={CHECKOUT_SESSION_ID}');
    expect(buy.cancel_url).toBe('https://app.example.invalid/settings?canceled=true');
  },
);

it('simultaneous first checkouts use one customer creation key and the persisted winner', async () => {
  let stored: string | null = null;
  service.create.mockResolvedValue({ id: 'created' });
  service.transport.mockImplementation(async (url, init) => {
    if (init?.method === 'PATCH') {
      const match = new URL(String(url)).searchParams.get('stripe_customer_id') === 'is.null';
      expect(match).toBe(true);
      const count = stored ? 0 : 1;
      stored = 'created';
      return Response.json([], { headers: { 'content-range': '*/' + count } });
    }
    return Response.json({ ...profile, stripe_customer_id: stored });
  });
  service.customer.mockResolvedValue({ id: 'created', metadata: { supabase_user_id: 'viewer' } });
  const responses = await Promise.all([checkout(request()), checkout(request())]);
  expect(responses.map(r => r.status)).toEqual([200, 200]);
  expect(service.create.mock.calls.map(([, options]) => options?.idempotencyKey)).toEqual(['customer/viewer', 'customer/viewer']);
  expect(service.session.mock.calls.map(([body]) => body.customer)).toEqual(['created', 'created']);
  const keys = service.session.mock.calls.map(([, options]) => options.idempotencyKey);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
});

it('a failed customer save cannot start checkout', async () => {
  service.create.mockResolvedValue({ id: 'created' });
  service.transport.mockImplementation(async (_, init) => init?.method === 'PATCH'
    ? Response.json({ code: '57014' }, { status: 500 })
    : Response.json({ ...profile, stripe_customer_id: null }));
  const response = await checkout(request());
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ retryable: true });
  expect(service.session).not.toHaveBeenCalled();
});

it('rejects malformed checkout input before creating a customer or session', async () => {
  const result = await checkout(new NextRequest('http://localhost/api/billing', { method: 'POST', body: '{' }));
  expect(result.status).toBe(400);
  expect(service.customer).not.toHaveBeenCalled();
  expect(service.session).not.toHaveBeenCalled();
});

it('distinguishes a missing portal customer from a failed profile read', async () => {
  service.transport.mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ code: 'error', message: 'offline' }, { status: 400 }));
  const { getStripeClient } = await import('@/lib/stripe-client');
  vi.mocked(getStripeClient).mockImplementationOnce(() => { throw new Error('No key'); });
  expect((await portal(request())).status).toBe(404);
  expect(getStripeClient).not.toHaveBeenCalled();
  const response = await portal(request());
  expect(response.status).toBeGreaterThanOrEqual(500);
  expect(await response.text()).not.toContain('subscribe first');
  expect(service.session).not.toHaveBeenCalled();
});

it.each(['active', 'past_due', 'trialing'])('does not start a second %s plan from a stale pricing page', async status => {
  service.transport.mockImplementation(async () => Response.json({
    ...profile, stripe_subscription_id: 'renewing', subscription_status: status, cancel_at_period_end: false,
  }));
  expect((await checkout(request())).status).toBe(200);
  expect(service.session).toHaveBeenCalledExactlyOnceWith({ customer: 'customer', return_url: 'https://app.example.invalid/settings' });
  const topup = new NextRequest('http://localhost/api/billing', { method: 'POST', body: JSON.stringify({ priceType: 'topup' }) });
  expect((await checkout(topup)).status).toBe(200);
  expect(service.session.mock.calls[1][0].mode).toBe('payment');
});

it('uses the portal rather than selling two overlapping plans during a scheduled cancellation', async () => {
  service.transport.mockImplementation(async () => Response.json({
    ...profile, stripe_subscription_id: 'existing', subscription_status: 'active', cancel_at_period_end: true,
  }));
  expect((await checkout(request())).status).toBe(200);
  expect(service.session).toHaveBeenCalledExactlyOnceWith({ customer: 'customer', return_url: 'https://app.example.invalid/settings' });
});

it.each([
  ['canceled', 'subscription'], ['incomplete_expired', 'subscription'], ['active', undefined], ['past_due', undefined],
] as const)('asks Stripe about a plan it went quiet on: %s', async (status, mode) => {
  const plan = { id: 'quiet', status, customer: 'customer', metadata: { userId: 'viewer' }, cancel_at_period_end: false,
    current_period_start: 1_900_000_000, current_period_end: 1_930_000_000 };
  service.plan.mockResolvedValue(plan);
  const writes: Record<string, unknown>[] = [];
  service.transport.mockImplementation(async (_url, init) => {
    if (init?.method !== 'PATCH') return Response.json({
      ...profile, stripe_subscription_id: 'quiet', subscription_tier: 'pro', subscription_status: 'active',
      subscription_current_period_end: '2026-01-04T00:00:00Z',
    });
    writes.push(JSON.parse(String(init.body)));
    return Response.json([], { headers: { 'content-range': '*/1' } });
  });
  expect((await checkout(request())).status).toBe(200);
  // An ended plan can be bought again. A running one opens the portal, and an active one gets its dates back.
  expect(service.session.mock.calls[0][0].mode).toBe(mode);
  // An ended plan leaves the profile, or it would keep the new one from being saved.
  const tiers = { active: ['pro'], past_due: [], canceled: ['free'], incomplete_expired: ['free'] };
  expect(writes.map(write => write.subscription_tier)).toEqual(tiers[status]);
});
