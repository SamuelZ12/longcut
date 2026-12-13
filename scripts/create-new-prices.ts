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
  const { data, has_more } = await stripe.products.list({ active: true, limit: 100 });
  const [proProduct, otherPlan] = data.filter(p => /^((LongCut|TLDW) Pro( Subscription)?|Pro Subscription)$/.test(p.name));
  const [credits, otherCredits] = data.filter(p => /^((LongCut|TLDW) )?(Top[- ]Up( Credits)?( \(20\))?|Credits)$/.test(p.name));
  if (has_more || otherPlan || otherCredits) throw new Error('Cannot identify a unique product from the active catalog');
  let topupProduct = credits;
  if (!proProduct) {
    console.error('❌ Could not find LongCut Pro product');
    console.error('   Please create the product first in your Stripe dashboard');
    process.exit(1);
  }

  console.log(`📦 Found Pro product: ${proProduct.name} (${proProduct.id})`);
  console.log('\nCreating monthly price: $9.99/month...');
  const monthlyPrice = await stripe.prices.create({
    product: proProduct.id, unit_amount: 999, currency: 'usd',
    recurring: { interval: 'month' }, nickname: 'Pro Monthly - $9.99',
  });
  console.log(`✅ Created: ${monthlyPrice.id}`);
  console.log('Creating annual price: $99.99/year...');
  const annualPrice = await stripe.prices.create({
    product: proProduct.id, unit_amount: 9999, currency: 'usd',
    recurring: { interval: 'year' }, nickname: 'Pro Annual - $99.99',
  });
  console.log(`✅ Created: ${annualPrice.id}`);

  if (topupProduct) {
    console.log(`\n📦 Found Top-Up product: ${topupProduct.name} (${topupProduct.id})`);
  } else {
    console.log('\n⚠️  Could not find Top-Up product');
    console.log('   Creating new Top-Up product...');
    topupProduct = await stripe.products.create({
      name: 'LongCut Top-Up Credits', description: '20 additional video credits for LongCut',
    });
    console.log(`✅ Created product: ${topupProduct.id}`);
  }
  console.log('Creating top-up price: $2.99...');
  const topupPrice = await stripe.prices.create({
    product: topupProduct.id, unit_amount: 299, currency: 'usd',
    nickname: 'Top-Up Credits - $2.99', metadata: { credits: '20' },
  });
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
