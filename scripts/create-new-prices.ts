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
  async function product(recurring: boolean, explicit?: string, priceId?: string) {
    const price = !explicit && priceId ? await stripe.prices.retrieve(priceId) : null;
    if (price && (!price.active || !!price.recurring !== recurring || price.recurring?.usage_type === 'metered')) {
      throw new Error('Expected a licensed Pro price and one-time top-up price');
    }
    const ref = explicit || price?.product;
    if (!ref) throw new Error('Configure existing price IDs or set STRIPE_PRO_PRODUCT_ID and STRIPE_TOPUP_PRODUCT_ID');
    const item = await stripe.products.retrieve(typeof ref === 'string' ? ref : ref.id);
    if (!item.active) throw new Error('Inactive Stripe product');
    return item;
  }
  const [proProduct, topupProduct] = await Promise.all([
    product(true, process.env.STRIPE_PRO_PRODUCT_ID, process.env.STRIPE_PRO_PRICE_ID),
    product(false, process.env.STRIPE_TOPUP_PRODUCT_ID, process.env.STRIPE_TOPUP_PRICE_ID),
  ]);
  if (proProduct.id === topupProduct.id) throw new Error('Top-ups and subscriptions require different products');

  async function ensurePrice(product: string, unit_amount: number, interval?: 'month' | 'year') {
    const credits = interval ? undefined : '20';
    const key = `longcut/${product}/usd/${unit_amount}/${interval ?? credits}`;
    const existing = await stripe.prices.list({ lookup_keys: [key], limit: 1 });
    const price = existing.data[0] ?? await stripe.prices.create({
      product, unit_amount, currency: 'usd', lookup_key: key,
      ...(interval ? { recurring: { interval } } : { metadata: { credits: '20' } }),
    }, { idempotencyKey: key });
    const current = await stripe.prices.retrieve(price.id);
    if (!current.active || current.product !== product || current.currency !== 'usd' || current.unit_amount !== unit_amount ||
        current.recurring?.interval !== interval || current.recurring?.usage_type === 'metered' ||
        (interval ? current.recurring?.interval_count !== 1 : current.metadata.credits !== credits)) {
      throw new Error(`Check conflicting Stripe price ${current.id}`);
    }
    return current;
  }
  const monthlyPrice = await ensurePrice(proProduct.id, 999, 'month');
  const annualPrice = await ensurePrice(proProduct.id, 9999, 'year');
  const topupPrice = await ensurePrice(topupProduct.id, 299);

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
