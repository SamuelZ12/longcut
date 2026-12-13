import Stripe from 'stripe';
import { loadLocalEnv } from './env';

export function loadStripeEnv() {
  loadLocalEnv('   Make sure environment variables are set via system or .env.local\n');
}

export function stripeDashboard() {
  return process.env.STRIPE_SECRET_KEY?.includes('_test_')
    ? { mode: 'TEST', url: 'https://dashboard.stripe.com/test' }
    : { mode: 'LIVE', url: 'https://dashboard.stripe.com' };
}

// The setup commands use the older dashboard API independently of the app's checkout API.
export function dashboardClient(secret: string, includeAppInfo = false) {
  return new Stripe(secret, {
    apiVersion: '2024-10-28.acacia' as Stripe.LatestApiVersion,
    typescript: true,
    ...(includeAppInfo && { appInfo: { name: 'LongCut', version: '1.0.0' } }),
  });
}

export function initializeStripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    console.error('❌ Error: STRIPE_SECRET_KEY is not set');
    console.error('   Please add it to your .env.local file');
    console.error('   Get your key from: https://dashboard.stripe.com/test/apikeys\n');
    process.exit(1);
  }
  if (!key.startsWith('sk_')) {
    console.error('❌ Error: STRIPE_SECRET_KEY must start with "sk_"');
    console.error('   Current value does not appear to be a valid Stripe secret key\n');
    process.exit(1);
  }
  return dashboardClient(key, true);
}
