#!/usr/bin/env tsx
import type Stripe from 'stripe';
import { initializeStripe, loadStripeEnv, stripeDashboard } from './lib/stripe';

loadStripeEnv();

async function planUpdates(stripe: Stripe) {
  const monthly = process.env.STRIPE_PRO_PRICE_ID;
  const annual = process.env.STRIPE_PRO_ANNUAL_PRICE_ID;
  if (!monthly || !annual) {
    console.log('⚠️  Price IDs not configured, subscription updates will be disabled\n');
    return;
  }

  console.log('🔍 Fetching product information for subscription updates...\n');
  const [month, year] = await Promise.all([stripe.prices.retrieve(monthly), stripe.prices.retrieve(annual)]);
  const product = ({ product }: Stripe.Price) => typeof product === 'string' ? product : product.id;
  const id = product(month);
  if (!id || id !== product(year) || !month.active || !year.active || month.currency !== year.currency ||
      month.recurring?.interval !== 'month' || year.recurring?.interval !== 'year' ||
      month.recurring.interval_count !== 1 || year.recurring.interval_count !== 1) {
    throw new Error('Expected active monthly and annual prices for the same product and currency');
  }
  console.log(`✅ Product found: ${id}`);
  console.log(`   Monthly price: ${monthly}`);
  console.log(`   Annual price: ${annual}\n`);
  return {
    enabled: true,
    default_allowed_updates: ['price'],
    proration_behavior: 'always_invoice',
    products: [{ product: id, prices: [monthly, annual] }],
  } satisfies Stripe.BillingPortal.ConfigurationCreateParams.Features.SubscriptionUpdate;
}

async function configure(stripe: Stripe, existing?: Stripe.BillingPortal.Configuration) {
  const origin = new URL(process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000');
  if (stripeDashboard().mode === 'LIVE' && origin.protocol !== 'https:') throw new Error('Set NEXT_PUBLIC_APP_URL to an HTTPS origin');
  const appUrl = origin.origin;
  if (existing) {
    console.log('ℹ️  Found existing portal configuration');
    console.log(`   ID: ${existing.id}`);
    console.log(`   Created: ${new Date(existing.created * 1000).toLocaleDateString()}\n`);
    console.log('📋 Updating existing Customer Portal configuration...');
    console.log(`   Configuration ID: ${existing.id}\n`);
  } else {
    console.log('ℹ️  No existing portal configuration found\n');
    console.log('📋 Creating Customer Portal configuration...');
    console.log(`   Mode: ${stripeDashboard().mode}`);
    console.log(`   Return URL: ${appUrl}/settings\n`);
  }

  const updates = await planUpdates(stripe);
  const options = {
    business_profile: {
      headline: 'Manage your LongCut subscription',
      privacy_policy_url: `${appUrl}/privacy`,
      terms_of_service_url: `${appUrl}/terms`,
    },
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'address'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: {
        enabled: true, mode: 'at_period_end',
        ...(!existing && {
          cancellation_reason: {
            enabled: true,
            options: [
              'too_expensive', 'missing_features', 'switched_service', 'unused',
              'customer_service', 'too_complex', 'low_quality', 'other',
            ],
          },
        }),
      },
      ...(updates && { subscription_update: updates }),
    },
  } satisfies Stripe.BillingPortal.ConfigurationCreateParams;

  const portal = stripe.billingPortal.configurations;
  const operation = existing
    ? { run: () => portal.update(existing.id, options), action: 'updating', result: 'updated' }
    : { run: () => portal.create({ ...options, default_return_url: `${appUrl}/settings` }), action: 'creating', result: 'created' };
  try {
    const config = await operation.run();
    if (!config.active || !config.is_default) throw new Error('The default portal is not active');
    console.log(`✅ Customer Portal configuration ${operation.result} successfully!`);
    console.log(`   Configuration ID: ${config.id}`);
    if (!existing) console.log(`   Application: ${config.application || 'default'}`);
    console.log('   Active: Yes (default)\n');
    console.log('📝 Enabled features:');
    console.log('   • Update email and address');
    console.log('   • View invoice history');
    console.log('   • Update payment methods');
    console.log('   • Cancel subscriptions (at period end)');
    if (updates) console.log('   • Switch between monthly and annual plans');
    console.log('');
  } catch (error) {
    if (error instanceof Error) {
      console.error(`❌ Error ${operation.action} portal configuration:`, error.message);
      if (!existing && 'type' in error && error.type === 'StripeInvalidRequestError') {
        console.error('\n💡 Troubleshooting tips:');
        console.error('   • Make sure your Stripe account is fully activated');
        console.error('   • Verify you have the correct API key');
        console.error('   • Check that privacy_policy_url and terms_of_service_url are valid URLs');
      }
    } else {
      console.error('❌ Unexpected error:', error);
    }
    process.exit(1);
  }
}

async function main() {
  console.log('🚀 Stripe Customer Portal Setup\n');
  console.log('This script will configure the Stripe Customer Portal for your application.\n');
  const stripe = initializeStripe();
  const portal = await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 });
  if (portal.data[0]?.active === false) throw new Error('The default portal is not active');
  await configure(stripe, portal.data[0]);

  console.log('🎉 Setup complete!\n');
  console.log('📚 Next steps:');
  console.log('   1. Test the portal by clicking "Manage billing" in your app settings');
  console.log('   2. Customize the portal further in the Stripe Dashboard:');

  console.log(`      ${stripeDashboard().url}/settings/billing/portal\n`);
  console.log('✨ Done!\n');
}

main().catch((error) => {
  console.error('💥 Unexpected error during setup:', error);
  process.exit(1);
});
