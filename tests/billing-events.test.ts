import { createClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as webhook } from '@/app/api/webhooks/stripe/route';
import { POST as confirm } from '@/app/api/stripe/confirm-checkout/route';

const mock = vi.hoisted(() => ({
  client: null as any, log: vi.fn(), verify: vi.fn(), retrieve: vi.fn(), subscription: vi.fn(),
}));
vi.mock('@/lib/supabase/admin', () => ({ createServiceRoleClient: () => mock.client }));
vi.mock('@/lib/security-middleware', () => ({
  withUser: (fn: (req: Request, viewer: unknown) => Promise<Response>) =>
    (request: Request) => fn(request, { user: { id: 'viewer' } }),
}));
vi.mock('@/lib/stripe-client', async original => ({
  ...await original() as object,
  getStripeClient: () => ({
    webhooks: { constructEventAsync: mock.verify },
    checkout: { sessions: { retrieve: mock.retrieve } },
    subscriptions: { retrieve: mock.subscription },
  }),
}));
vi.mock('@/lib/audit-logger', async original => ({ ...await original() as object, AuditLogger: { log: mock.log } }));

const session = {
  id: 'checkout', mode: 'subscription', subscription: 'plan', status: 'complete', payment_status: 'paid',
  metadata: { userId: 'viewer' }, customer: 'customer',
};
const subscription = {
  id: 'plan', status: 'active', customer: 'customer', metadata: { userId: 'viewer' },
  current_period_start: 1650000000, current_period_end: 1652600000,
};
const request = (signature = 'signature') => new NextRequest('http://localhost/api/mock', {
  method: 'POST', body: JSON.stringify({ sessionId: session.id }), headers: { 'stripe-signature': signature },
});
const records: string[] = [];
const writes: Record<string, unknown>[] = [];
let profileCount: number;
let conflict = false;
let currentPlan: string | null;
let scheduled = false;
let failure: boolean;
const recorded = new Set<string>();
let losses: string[];
let paidIntent: boolean;
const grants = vi.fn();
let lostReply = false;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', 'fixture');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('Live requests are not allowed'))));
  records.length = 0;
  writes.length = 0;
  profileCount = 1;
  scheduled = false;
  conflict = false;
  currentPlan = 'plan';
  failure = false;
  recorded.clear();
  losses = [];
  paidIntent = false;
  lostReply = false;
  mock.retrieve.mockResolvedValue(session);
  mock.subscription.mockResolvedValue(subscription);
  mock.verify.mockResolvedValue({ id: 'event', type: 'customer.subscription.updated', data: { object: subscription } });

  const transport: typeof fetch = async (input, options) => {
    const path = new URL(String(input)).pathname.split('/').pop();
    records.push(options?.method + ' ' + path);
    if (path === 'stripe_events') {
      const id = JSON.parse(String(options?.body ?? '{}')).event_id;
      const fault = losses.includes(options?.method + ' ' + path);
      if (fault && options?.method === 'DELETE') return Response.json({ code: '57P03' }, { status: 503 });
      if (recorded.has(id)) return Response.json({ code: '23505' }, { status: 409 });
      if (id) recorded.add(id);
      else recorded.clear();
      if (fault) return new Response('Bad gateway', { status: 502 });
    }
    if (path === 'apply_topup_purchase') {
      const applied = !paidIntent;
      if (applied) grants(JSON.parse(String(options?.body)));
      paidIntent = true;
      if (lostReply) throw Error('Lost acknowledgement');
      return Response.json({ applied, balance: 20 });
    }
    if (path === 'profiles' && failure) return Response.json({ code: '57014', message: 'offline' }, { status: 500 });
    if (path === 'profiles' && options?.method === 'PATCH') {
      const params = new URL(String(input)).searchParams;
      const plan = params.get('stripe_subscription_id');
      if (plan) expect(params.get('id')).toBe('eq.viewer');
      const eligible = params.get('or');
      if (eligible && currentPlan && !eligible.includes('stripe_subscription_id.eq.' + currentPlan)) {
        return Response.json([], { headers: { 'content-range': '*/0' } });
      }
      if (plan && plan !== (currentPlan ? 'eq.' + currentPlan : 'is.null')) return Response.json([], { headers: { 'content-range': '*/0' } });
      if (conflict) {
        conflict = false;
        currentPlan = 'plan';
        return Response.json([], { headers: { 'content-range': '*/0' } });
      }
      writes.push(JSON.parse(String(options.body)));
      const requested = new Headers(options.headers).get('prefer')?.includes('count=exact');
      return Response.json(profileCount ? [{ id: 'viewer' }] : [], {
        headers: { 'content-range': '*/' + (requested ? profileCount : '*') },
      });
    }
    if (path === 'profiles') {
      const row = { id: 'viewer', stripe_subscription_id: currentPlan, stripe_customer_id: 'customer',
        cancel_at_period_end: scheduled, subscription_current_period_end: new Date(1652600000000).toISOString() };
      if (new Headers(options?.headers).get('accept')?.includes('object')) {
        return profileCount ? Response.json(row) : Response.json({ code: 'PGRST116' }, { status: 406 });
      }
      return Response.json(profileCount ? [row] : []);
    }
    return Response.json({});
  };
  mock.client = createClient('http://127.0.0.1:39487', 'local-fixture', {
    global: { fetch: transport }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('verifies the signature before touching the database', async () => {
  expect((await webhook(request(''))).status).toBe(400);
  mock.verify.mockRejectedValueOnce(new Error('invalid signature'));
  expect((await webhook(request())).status).toBe(400);
  expect(records).toEqual([]);
});

it('records an event only after applying it, and a repeat changes nothing', async () => {
  expect((await webhook(request())).status).toBe(200);
  expect(records).toEqual(['PATCH profiles', 'POST stripe_events']);
  expect(mock.log).toHaveBeenCalledOnce();
  expect((await webhook(request())).status).toBe(200);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});

const ended = { id: 'ended', type: 'customer.subscription.deleted', data: { object: { ...subscription, status: 'canceled' } } };

it('applies a cancellation on retry after an outage that failed everything', async () => {
  mock.verify.mockResolvedValue(ended);
  failure = true;
  losses = ['DELETE stripe_events'];
  expect((await webhook(request())).status).toBe(500);
  failure = false;
  losses = [];
  expect((await webhook(request())).status).toBe(200);
  expect(writes[0]).toMatchObject({ subscription_tier: 'free', stripe_subscription_id: null });
});

it('never drops a cancellation because the reply to one database write was lost', async () => {
  mock.verify.mockResolvedValue(ended);
  losses = ['POST stripe_events'];
  const first = await webhook(request());
  losses = [];
  if (!first.ok) expect((await webhook(request())).status).toBe(200);
  expect(writes[0]).toMatchObject({ subscription_tier: 'free', stripe_subscription_id: null });
});

it('applies a cancellation that an earlier version only marked as seen', async () => {
  mock.verify.mockResolvedValue(ended);
  recorded.add('ended');
  expect((await webhook(request())).status).toBe(200);
  expect(writes[0]).toMatchObject({ subscription_tier: 'free' });
});

it('a cancellation that arrives again cannot touch the plan bought since', async () => {
  currentPlan = 'replacement';
  mock.verify.mockResolvedValue(ended);
  for (let i = 0; i < 2; i++) expect((await webhook(request())).status).toBe(200);
  expect(writes).toEqual([]);
});

it('allows a webhook retry when the profile does not exist yet', async () => {
  profileCount = 0;
  expect((await webhook(request())).status).toBe(500);
  expect(records).toEqual(['PATCH profiles', 'GET profiles']);
  expect(mock.log).not.toHaveBeenCalled();
});

it('does not claim a successful checkout update when no profile matched', async () => {
  profileCount = 0;
  const response = await confirm(request());
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Profile not found', status: 'subscription_pending' });
});

it('rejects a checkout owned by another viewer before any writes', async () => {
  mock.retrieve.mockResolvedValueOnce({ ...session, metadata: { userId: 'other' } });
  expect((await confirm(request())).status).toBe(403);
  expect(records).toEqual([]);
});

it('stores a customer ID when a checkout includes an expanded customer', async () => {
  mock.verify.mockResolvedValueOnce({
    id: 'checkout-event', type: 'checkout.session.completed',
    data: { object: { ...session, customer: { id: 'customer' } } },
  });
  expect((await webhook(request())).status).toBe(200);
  expect(writes[0].stripe_customer_id).toBe('customer');
});

it('uses the period of the only subscription item if there are no subscription-level dates', async () => {
  mock.subscription.mockResolvedValue({
    id: 'plan', status: 'active', customer: 'customer', items: { data: [{ current_period_start: 1650000000, current_period_end: 1652600000 }] },
  });
  const response = await confirm(request());
  expect(await response.json()).toMatchObject({
    currentPeriodStart: new Date(1650000000000).toISOString(),
    currentPeriodEnd: new Date(1652600000000).toISOString(),
  });
  expect(writes[0].subscription_current_period_end).toBe(new Date(1652600000000).toISOString());
});

it('can find a subscription through an invoice parent without a customer reference', async () => {
  mock.verify.mockResolvedValueOnce({
    id: 'failed', type: 'invoice.payment_failed',
    data: { object: { id: 'invoice', parent: { type: 'subscription_details', subscription_details: { subscription: 'plan' } } } },
  });
  expect((await webhook(request())).status).toBe(200);
  expect(writes[0]).toMatchObject({ subscription_status: 'active' });
  expect(mock.log.mock.calls[0][0].details).toEqual({ subscriptionId: 'plan' });
});

const topup = {
  id: 'topup', status: 'complete', payment_intent: 'payment', mode: 'payment', payment_status: 'paid',
  metadata: { userId: 'viewer', priceType: 'topup' },
  line_items: { data: [{ price: { metadata: { credits: '20' }, unit_amount: 299 } }] },
};

it('leaves a pending top-up uncredited on client confirmation', async () => {
  mock.retrieve.mockResolvedValueOnce({ ...topup, payment_status: 'unpaid' });
  const response = await confirm(request());
  expect(records).toEqual([]);
  expect(await response.json()).toMatchObject({ type: 'topup', updated: false, creditsAdded: 0 });
});

it('credits a delayed top-up only after payment and only once across both delivery paths', async () => {
  mock.verify.mockResolvedValueOnce({
    type: 'checkout.session.completed', id: 'completed',
    data: { object: { ...topup, payment_status: 'unpaid' } },
  });
  mock.retrieve.mockResolvedValueOnce({ ...topup, payment_status: 'unpaid' });
  expect((await webhook(request())).status).toBe(200);
  expect(records).toEqual(['POST stripe_events']);
  expect(mock.log).not.toHaveBeenCalled();

  mock.verify.mockResolvedValueOnce({
    type: 'checkout.session.async_payment_succeeded', id: 'settled', data: { object: topup },
  });
  expect((await webhook(request())).status).toBe(200);
  expect(mock.log.mock.calls[0][0]).toMatchObject({ action: 'TOPUP_PURCHASED', details: { credits: 20 } });
  mock.retrieve.mockResolvedValueOnce(topup);
  expect(await (await confirm(request())).json()).toMatchObject({ updated: false, alreadyApplied: true });
  expect(grants).toHaveBeenCalledOnce();
});

it('credits a top-up that settled before its unpaid completion event was handled', async () => {
  const { line_items: _omitted, ...unpaid } = { ...topup, payment_status: 'unpaid', payment_intent: null };
  const completed = { type: 'checkout.session.completed', id: 'completed', data: { object: unpaid } };
  const settled = { type: 'checkout.session.async_payment_succeeded', id: 'settled', data: { object: { ...topup, line_items: undefined } } };
  mock.retrieve.mockResolvedValue(topup);
  for (const event of [completed, settled, completed]) {
    mock.verify.mockResolvedValueOnce(event);
    expect((await webhook(request())).status).toBe(200);
    expect(grants).toHaveBeenCalledOnce();
  }
  expect(grants.mock.calls[0][0]).toMatchObject({ p_user_id: 'viewer', p_payment_intent_id: 'payment', p_credits: 20 });
});

it('ignores delayed success for a different checkout mode', async () => {
  mock.verify.mockResolvedValueOnce({
    type: 'checkout.session.async_payment_succeeded', id: 'other',
    data: { object: { ...topup, mode: 'subscription' } },
  });
  expect((await webhook(request())).status).toBe(200);
  expect(records).toEqual(['POST stripe_events']);
  expect(mock.log).not.toHaveBeenCalled();
});

it.each(['customer.subscription.deleted', 'invoice.payment_failed', 'invoice.payment_succeeded'])(
  'ignores a late %s event for a previous subscription', async type => {
    currentPlan = 'replacement';
    const object = type.startsWith('invoice') ? { id: 'invoice', customer: 'customer', subscription: 'plan' } : subscription;
    mock.verify.mockResolvedValueOnce({ id: 'late', type, data: { object } });
    expect((await webhook(request())).status).toBe(200);
    expect(writes).toEqual([]);
    expect(mock.log).not.toHaveBeenCalled();
  },
);

it('a standalone invoice cannot change a plan for the same customer', async () => {
  mock.verify.mockResolvedValueOnce({ id: 'one-off', type: 'invoice.payment_failed', data: { object: { customer: 'customer' } } });
  expect((await webhook(request())).status).toBe(200);
  expect(writes).toEqual([]);
  expect(mock.log).not.toHaveBeenCalled();
});

it('asks Stripe to retry an invoice event if the database rejects it', async () => {
  failure = true;
  mock.verify.mockResolvedValueOnce({ id: 'invoice', type: 'invoice.payment_failed', data: { object: { subscription: 'plan' } } });
  expect((await webhook(request())).status).toBe(500);
  expect(recorded.size).toBe(0);
  expect(mock.log).not.toHaveBeenCalled();
});

it.each([null, 'replacement'])('an old subscription update cannot resurrect or replace plan %s', async current => {
  currentPlan = current;
  expect((await webhook(request())).status).toBe(200);
  expect(writes).toEqual([]);
  expect(mock.log).not.toHaveBeenCalled();
});

it('reconciles a delayed creation against the current subscription', async () => {
  currentPlan = null;
  mock.verify.mockResolvedValueOnce({ id: 'late', type: 'customer.subscription.created', data: { object: subscription } });
  mock.subscription.mockResolvedValueOnce({ ...subscription, status: 'canceled' });
  expect((await webhook(request())).status).toBe(200);
  expect(mock.subscription).toHaveBeenCalledWith('plan');
  expect(writes).toEqual([{ stripe_subscription_id: null }]);
  expect(mock.log).not.toHaveBeenCalled();
});

it.each([
  { ...session, status: 'open' },
  { ...session, payment_status: 'unpaid' },
  { ...session, subscription: { ...subscription, status: 'canceled' } },
  { ...session, subscription: { ...subscription, status: 'incomplete' } },
])('cannot activate a stale or unsettled checkout', async result => {
  mock.retrieve.mockResolvedValueOnce(result);
  const response = await confirm(request());
  expect((await response.json()).updated).not.toBe(true);
  expect(writes).toEqual([]);
});

it('an old checkout cannot replace an unrelated current subscription', async () => {
  currentPlan = 'replacement';
  const response = await confirm(request());
  expect((await response.json()).updated).not.toBe(true);
  expect(writes).toEqual([]);
});

it('permits the specific replacement initiated at checkout', async () => {
  currentPlan = 'outgoing';
  scheduled = true;
  mock.subscription.mockImplementation(async id => ({ ...subscription, id, cancel_at_period_end: id === 'outgoing', metadata: { userId: 'viewer', replaces: 'outgoing' } }));
  const response = await confirm(request());
  expect((await response.json()).updated).toBe(true);
  expect(writes[0].stripe_subscription_id).toBe('plan');
});

it('audits the winning grant once when confirmation arrives before the webhook', async () => {
  mock.retrieve.mockResolvedValueOnce(topup);
  expect((await confirm(request())).status).toBe(200);
  mock.verify.mockResolvedValueOnce({ type: 'checkout.session.completed', id: 'paid', data: { object: topup } });
  expect((await webhook(request())).status).toBe(200);
  expect(grants).toHaveBeenCalledOnce();
  expect(mock.log).toHaveBeenCalledOnce();
  expect(mock.log.mock.calls[0][0]).toMatchObject({ action: 'TOPUP_PURCHASED', userId: 'viewer', resourceId: 'payment' });
});

it('records the settled amount and currency with the configured credit quantity', async () => {
  mock.retrieve.mockResolvedValueOnce({ ...topup, currency: 'usd', amount_total: 149 });
  const response = await confirm(request());
  expect(response.status).toBe(200);
  expect(grants).toHaveBeenCalledWith({
    p_user_id: 'viewer', p_payment_intent_id: 'payment', p_credits: 20, p_amount_paid: 149, p_currency: 'usd',
  });
  expect(records).toEqual(['POST apply_topup_purchase']);
});

it('does not invent a purchase if the price lookup failed', async () => {
  mock.retrieve.mockResolvedValueOnce({ ...topup, line_items: null }).mockRejectedValueOnce(Error('offline'));
  expect((await confirm(request())).status).toBe(500);
  expect(records).toEqual([]);
});

it('a lost purchase response never triggers a balance rewrite or duplicate grant', async () => {
  mock.retrieve.mockResolvedValue(topup);
  lostReply = true;
  expect((await confirm(request())).status).toBe(500);
  lostReply = false;
  expect(await (await confirm(request())).json()).toMatchObject({ updated: false, alreadyApplied: true });
  expect(grants).toHaveBeenCalledOnce();
  expect(records).toEqual(['POST apply_topup_purchase', 'POST apply_topup_purchase']);
});

it('delivers a settled top-up that was already marked as seen', async () => {
  recorded.add('interrupted');
  mock.verify.mockResolvedValue({ id: 'interrupted', type: 'checkout.session.async_payment_succeeded', data: { object: topup } });
  for (let attempt = 0; attempt < 2; attempt++) expect((await webhook(request())).status).toBe(200);
  expect(grants).toHaveBeenCalledOnce();
  expect(mock.log).toHaveBeenCalledOnce();
});

it('distinguishes bad checkout input, unknown sessions and invalid grant data', async () => {
  expect((await confirm(new NextRequest('http://localhost/api/billing', { method: 'POST', body: '{' }))).status).toBe(400);
  expect(mock.retrieve).not.toHaveBeenCalled();
  mock.retrieve.mockRejectedValueOnce({ type: 'StripeInvalidRequestError', code: 'resource_missing' });
  expect((await confirm(request())).status).toBe(404);
  mock.retrieve.mockResolvedValueOnce({ ...topup, line_items: { data: [{ price: { metadata: { credits: 'bad' } } }] } });
  expect((await confirm(request())).status).toBe(500);
  expect(grants).not.toHaveBeenCalled();
});

it.each(['open', 'expired'])('does not confirm an %s top-up', async status => {
  mock.retrieve.mockResolvedValueOnce({ ...topup, status });
  expect((await confirm(request())).status).toBe(400);
  expect(grants).not.toHaveBeenCalled();
});

it('distinguishes a completed but unsettled checkout before a payment ID arrives', async () => {
  mock.retrieve.mockResolvedValueOnce({ ...topup, payment_status: 'unpaid', payment_intent: null });
  expect(await (await confirm(request())).json()).toMatchObject({ updated: false, type: 'topup', pending: true });
  expect(grants).not.toHaveBeenCalled();
});

it('activates an incomplete subscription once Stripe confirms its transition', async () => {
  currentPlan = null;
  mock.verify.mockResolvedValueOnce({ id: 'activated', type: 'customer.subscription.updated',
    data: { object: subscription, previous_attributes: { status: 'incomplete' } } });
  expect((await webhook(request())).status).toBe(200);
  expect(writes[0]).toMatchObject({ stripe_subscription_id: 'plan', subscription_status: 'active' });
});

it.each(['customer.subscription.updated', 'invoice.payment_succeeded', 'invoice.payment_failed'])(
  'cannot re-enable an unpaid subscription via a delayed %s', async type => {
    mock.subscription.mockResolvedValueOnce({ ...subscription, status: 'unpaid' });
    const object = type.startsWith('invoice') ? { id: 'invoice', subscription: 'plan' } : subscription;
    mock.verify.mockResolvedValueOnce({ id: 'late', type, data: { object } });
    expect((await webhook(request())).status).toBe(200);
    expect(writes[0]).toMatchObject({ subscription_status: 'incomplete' });
    expect(mock.subscription).toHaveBeenCalledExactlyOnceWith('plan');
  },
);

it('asks Stripe to retry if it cannot read current plan status', async () => {
  mock.subscription.mockRejectedValueOnce(new Error('unavailable'));
  expect((await webhook(request())).status).toBe(500);
  expect(writes).toEqual([]);
  expect(recorded.size).toBe(0);
});

it.each([true, false])('honors a legacy replacement only while the matched cancellation remains scheduled (%s)', async canceling => {
  currentPlan = 'outgoing';
  scheduled = canceling;
  mock.subscription.mockImplementation(async id => ({ ...subscription, id, cancel_at_period_end: canceling, status: 'trialing', trial_end: 1652600000 }));
  expect((await (await confirm(request())).json()).updated).toBe(canceling);
  expect(writes).toHaveLength(canceling ? 1 : 0);
});

it('does not revive a subscription canceled during checkout confirmation', async () => {
  currentPlan = null;
  mock.subscription.mockResolvedValueOnce(subscription).mockResolvedValueOnce({ ...subscription, status: 'canceled' });
  expect((await (await confirm(request())).json()).updated).toBe(false);
  expect(writes).toEqual([]);
});

it('reconciles after a concurrent activation wins the first profile write', async () => {
  currentPlan = null;
  conflict = true;
  expect((await (await confirm(request())).json()).updated).toBe(true);
  expect(writes).toHaveLength(1);
  expect(records.filter(r => r === 'PATCH profiles')).toHaveLength(2);
});

it('can move on from a verified terminal plan still linked on a legacy profile', async () => {
  currentPlan = 'outgoing';
  mock.subscription.mockImplementation(async id => ({ ...subscription, id, status: id === 'outgoing' ? 'canceled' : 'active' }));
  expect((await (await confirm(request())).json()).updated).toBe(true);
  expect(writes[0].stripe_subscription_id).toBe('plan');
});
