import type { SupabaseClient } from '@supabase/supabase-js';
import type Stripe from 'stripe';
import { z } from 'zod';
import { checked } from './supabase/result';
import { AuditLogger } from './audit-logger';
import { getStripeClient, stripeId } from '@/lib/stripe-client';

type Checkout = Stripe.Checkout.Session;

const grant = z.object({ applied: z.boolean(), balance: z.number().int().nonnegative() });

export async function processTopupCheckout(session: Checkout, client: SupabaseClient) {
  const userId = session.metadata?.userId;
  const paymentIntentId = stripeId(session.payment_intent);
  if (session.mode !== 'payment' || session.status !== 'complete' || !userId || session.metadata?.priceType !== 'topup') return null;

  // A completed checkout can still be waiting for settlement.
  if (session.payment_status === 'unpaid') return { pending: true, creditsAdded: 0, totalCredits: null, alreadyApplied: false };
  if (session.payment_status !== 'paid' || !paymentIntentId) return null;

  const price = session.line_items?.data[0]?.price ?? (await getStripeClient().checkout.sessions.retrieve(
    session.id, { expand: ['line_items', 'line_items.data.price'] },
  )).line_items?.data[0]?.price;
  if (!price) throw new Error('Missing top-up price');
  const credits = z.coerce.number().int().positive().parse(price.metadata?.credits ?? 20);

  // Both delivery paths use this single transaction. A lost reply is safe to retry.
  const { data } = checked(await client.rpc('apply_topup_purchase', {
    p_user_id: userId, p_payment_intent_id: paymentIntentId, p_credits: credits,
    p_amount_paid: session.amount_total ?? price.unit_amount,
    p_currency: session.currency ?? price.currency ?? null,
  }));
  const { applied, balance } = grant.parse(data);
  if (applied) await AuditLogger.log({
    userId, action: 'TOPUP_PURCHASED', resourceType: 'topup', resourceId: paymentIntentId,
    details: { credits, totalCredits: balance },
  }, client);
  return { creditsAdded: applied ? credits : 0, totalCredits: balance, alreadyApplied: !applied };
}
