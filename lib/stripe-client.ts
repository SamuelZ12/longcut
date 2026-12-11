import Stripe from 'stripe';

/**
 * Lazily instantiated Stripe client for server-side operations
 * This avoids hard failures during build/deploy when secrets are missing
 * yet still surfaces a descriptive error the moment Stripe is actually used.
 */
let stripeClient: Stripe | null = null;

function createStripeClient(): Stripe {
  const secretKey = process.env.STRIPE_SECRET_KEY;

  if (!secretKey) {
    throw new Error(
      'STRIPE_SECRET_KEY is not set. Please add it to your .env.local file.\n' +
        'Get your test key from: https://dashboard.stripe.com/test/apikeys'
    );
  }

  return new Stripe(secretKey, {
    apiVersion: '2025-10-29.clover',
    typescript: true,
    // Cloudflare Workers hang on Stripe's default Node http client; fetch works everywhere.
    httpClient: Stripe.createFetchHttpClient(),
    appInfo: {
      name: 'LongCut',
      version: '1.0.0',
      url: 'https://github.com/SamuelZ12/longcut',
    },
  });
}

export function getStripeClient(): Stripe {
  if (!stripeClient) {
    stripeClient = createStripeClient();
  }

  return stripeClient;
}

/**
 * Stripe Price IDs from environment variables
 * These are configured in .env.local and created in the Stripe Dashboard
 */
export const STRIPE_PRICE_IDS = {
  /** Pro subscription: $9.99/month recurring */
  PRO_SUBSCRIPTION: process.env.STRIPE_PRO_PRICE_ID!,

  /** Pro subscription: discounted annual option ($99.99/year) */
  PRO_SUBSCRIPTION_ANNUAL: process.env.STRIPE_PRO_ANNUAL_PRICE_ID!,

  /** Top-Up credits: $2.99 one-time for +20 video credits (USD) */
  TOPUP_CREDITS: process.env.STRIPE_TOPUP_PRICE_ID!,

  /** Top-Up credits: ¥20 one-time for +20 video credits (CNY) - Optional for WeChat Pay */
  TOPUP_CREDITS_CNY: process.env.STRIPE_TOPUP_PRICE_ID_CNY,
} as const;
