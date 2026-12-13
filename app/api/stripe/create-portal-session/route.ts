import { NextRequest, NextResponse } from 'next/server';
import { apiError, unavailableResponse } from '@/lib/api-error';
import { withUser, type Viewer, SECURITY_PRESETS } from '@/lib/security-middleware';
import { getStripeClient, isStripeError, portalUrl } from '@/lib/stripe-client';

async function handler(_req: NextRequest, { user, supabase }: Viewer) {
  try {
    const { data, error } = await supabase.from('profiles').select('stripe_customer_id').eq('id', user.id).maybeSingle();
    if (error) return unavailableResponse();
    const customer = data?.stripe_customer_id;
    const url = customer && await portalUrl(getStripeClient(), customer, user.id);
    if (!url) {
      return NextResponse.json({
        error: 'No subscription found',
        message: 'You need to subscribe first before accessing the billing portal',
      }, { status: 404 });
    }
    return NextResponse.json({ url });
  } catch (error) {
    console.error('Error creating portal session:', error);
    if (!isStripeError(error)) {
      return apiError(500, 'Failed to create billing portal session');
    }
    if (error.type === 'StripeInvalidRequestError' && error.message?.includes('No configuration')) {
      const path = process.env.STRIPE_SECRET_KEY?.includes('_test_') ? 'test/' : '';
      return NextResponse.json({
        error: 'Customer Portal not configured',
        message: 'The Stripe Customer Portal needs to be set up before you can manage your billing. ' +
          'Please contact support or run the setup script: npm run stripe:setup-portal',
        setupUrl: `https://dashboard.stripe.com/${path}settings/billing/portal`,
        isConfigError: true,
      }, { status: 500 });
    }
    return NextResponse.json({
      error: 'Unable to access billing portal',
      message: 'There was an error accessing the billing portal. Please try again.',
    }, { status: 500 });
  }
}

export const POST = withUser(handler, SECURITY_PRESETS.BILLING);
