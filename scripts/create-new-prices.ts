#!/usr/bin/env tsx
import { loadLocalEnv } from './lib/env';
import { dashboardClient, stripeDashboard } from './lib/stripe';

loadLocalEnv();

async function main() {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    console.error('❌ Error: STRIPE_SECRET_KEY is not set');
    console.error('   Please add it to your .env.local file');
    process.exit(1);
  }
  const stripe = dashboardClient(secretKey);
  const { mode } = stripeDashboard();
  console.log(`🚀 Creating new prices in ${mode} mode\n`);
  async function product(explicit?: string, priceId?: string) {
    const ref = explicit || (priceId && (await stripe.prices.retrieve(priceId)).product);
    if (!ref) throw new Error('Configure existing price IDs or set STRIPE_PRO_PRODUCT_ID and STRIPE_TOPUP_PRODUCT_ID');
    const item = await stripe.products.retrieve(typeof ref === 'string' ? ref : ref.id);
    if (!item.active) throw new Error('Inactive Stripe product');
    return item;
  }
  const proProduct = await product(process.env.STRIPE_PRO_PRODUCT_ID, process.env.STRIPE_PRO_PRICE_ID);
  const topupProduct = await product(process.env.STRIPE_TOPUP_PRODUCT_ID, process.env.STRIPE_TOPUP_PRICE_ID);
  if (proProduct.id === topupProduct.id) throw new Error('Top-ups and subscriptions require different products');

  console.log(`📦 Found Pro product: ${proProduct.name} (${proProduct.id})`);
  console.log('\nCreating monthly price: $9.99/month...');
  const monthlyPrice = await stripe.prices.create({
    product: proProduct.id, unit_amount: 999, currency: 'usd',
    recurring: { interval: 'month' }, nickname: 'Pro Monthly - $9.99',
  }, { idempotencyKey: `longcut/${proProduct.id}/monthly-999` });
  console.log(`✅ Created: ${monthlyPrice.id}`);
  console.log('Creating annual price: $99.99/year...');
  const annualPrice = await stripe.prices.create({
    product: proProduct.id, unit_amount: 9999, currency: 'usd',
    recurring: { interval: 'year' }, nickname: 'Pro Annual - $99.99',
  }, { idempotencyKey: `longcut/${proProduct.id}/annual-9999` });
  console.log(`✅ Created: ${annualPrice.id}`);

  console.log('Creating top-up price: $2.99...');
  const topupPrice = await stripe.prices.create({
    product: topupProduct.id, unit_amount: 299, currency: 'usd',
    nickname: 'Top-Up Credits - $2.99', metadata: { credits: '20' },
  }, { idempotencyKey: `longcut/${topupProduct.id}/topup-299` });
  console.log(`✅ Created: ${topupPrice.id}`);

  console.log('\n🎉 Success! New prices created:\n');
  console.log(`Monthly Price ID:  ${monthlyPrice.id}`);
  console.log(`Annual Price ID:   ${annualPrice.id}`);
  console.log(`Top-Up Price ID:   ${topupPrice.id}`);

  console.log('\n📝 Next steps:');
  console.log('1. Update your .env.local with these new price IDs:');
  console.log(`   STRIPE_PRO_PRICE_ID=${monthlyPrice.id}`);
  console.log(`   STRIPE_PRO_ANNUAL_PRICE_ID=${annualPrice.id}`);
  console.log(`   STRIPE_TOPUP_PRICE_ID=${topupPrice.id}`);

  if (mode === 'LIVE') {
    console.log('\n2. Update your Vercel environment variables:');
    console.log('   Go to: https://vercel.com/samuelz12s-projects/tldw/settings/environment-variables');
    console.log(`   Set STRIPE_PRO_PRICE_ID to: ${monthlyPrice.id}`);
    console.log(`   Set STRIPE_PRO_ANNUAL_PRICE_ID to: ${annualPrice.id}`);
    console.log(`   Set STRIPE_TOPUP_PRICE_ID to: ${topupPrice.id}`);
  }
}

main().catch(error => {
  console.error('💥 Error:', error);
  process.exit(1);
});
